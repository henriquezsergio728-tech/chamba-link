// DOM helpers. Text goes in with textContent only, so nothing the API returns is parsed as markup. Attributes are
// set with setAttribute, and every href built from API data is checked first (isUuid, httpsUrl).

import { STATUS_LABELS, label } from "./labels.js";

export const $ = (selector, root = document) => {
  const node = root.querySelector(selector);
  if (!node) throw new Error(`missing element ${selector}`);
  return node;
};

export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

export function el(tag, { className, text, attrs } = {}, children = []) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (value === false || value === null || value === undefined) continue;
    node.setAttribute(name, value === true ? "" : String(value));
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

// Shows exactly one of the elements that carry attribute=value pairs inside root, e.g. data-mfa-state.
export function showOnly(root, attribute, value) {
  for (const node of $$(`[${attribute}]`, root)) node.hidden = node.getAttribute(attribute) !== value;
}

const errorRegion = () => $('[data-region="error"]');
const statusRegion = () => $('[data-region="status"]');

// Both regions stay in the page and only their text changes, so assistive technology announces each message.
export function showError(text) {
  statusRegion().textContent = "";
  errorRegion().textContent = text;
}

export function showStatus(text) {
  errorRegion().textContent = "";
  statusRegion().textContent = text;
}

export function clearMessages() {
  errorRegion().textContent = "";
  statusRegion().textContent = "";
}

// Disables a form's controls while its request runs, so a second press does not send it twice. Also takes a single
// button, for actions outside a form.
export async function busy(target, fn) {
  const controls = target.matches("button") ? [target] : $$("button, input, select, textarea", target);
  const previous = controls.map((c) => c.disabled);
  controls.forEach((c) => (c.disabled = true));
  target.setAttribute("aria-busy", "true");
  try {
    return await fn();
  } finally {
    controls.forEach((c, i) => (c.disabled = previous[i]));
    target.removeAttribute("aria-busy");
  }
}

// Copies text with the asynchronous Clipboard API, which needs a secure context (HTTPS or localhost).
export async function copyText(text) {
  if (!navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// Builders for the views

export const heading = (text) => el("h1", { text, attrs: { tabindex: "-1" } });

export const button = (text, className = "button-quiet", attrs = {}) => el("button", { className: `button ${className}`, text, attrs: { type: "button", ...attrs } });

// A labelled control with an optional hint, linked by aria-describedby.
export function field(id, labelText, control, hintText) {
  control.id = id;
  const hint = hintText === undefined ? null : el("p", { className: "hint", text: hintText, attrs: { id: `${id}-hint` } });
  if (hint) control.setAttribute("aria-describedby", hint.id);
  return el("div", { className: "field" }, [el("label", { text: labelText, attrs: { for: id } }), control, hint]);
}

// A <select> with [value, label] options; "" as a value is the "any" choice.
export function select(name, options, selected, attrs = {}) {
  const node = el("select", { attrs: { name, ...attrs } }, options.map(([value, text]) => el("option", { text, attrs: { value } })));
  node.value = selected ?? "";
  return node;
}

// The loading, empty and error states of a list or a detail, as one paragraph.
export const stateText = (text, state) => el("p", { className: `state state-${state}`, text, attrs: { "data-state": state } });

export const statusBadge = (status) => el("span", { className: `status-badge status-${Object.hasOwn(STATUS_LABELS, status) ? status : "unknown"}`, text: label(STATUS_LABELS, status) });

// A definition list from [term, text] pairs; empty texts are left out.
export const facts = (pairs) =>
  el(
    "dl",
    { className: "facts" },
    pairs.filter(([, text]) => text !== "" && text !== null && text !== undefined).map(([term, text]) => el("div", {}, [el("dt", { text: term }), el("dd", { text })])),
  );

// An in-page confirmation in place of window.confirm: a question with a confirm and a cancel button. The confirm
// button gets focus; cancel removes the box and gives focus back to returnFocus.
export function confirmBox({ question, confirmText, cancelText = "No, volver", onConfirm, returnFocus }) {
  const yes = button(confirmText, "button-danger");
  const no = button(cancelText, "button-quiet");
  const box = el("div", { className: "confirm", attrs: { role: "group", "aria-label": question } }, [el("p", { text: question }), el("div", { className: "row" }, [yes, no])]);
  no.addEventListener("click", () => {
    box.remove();
    returnFocus?.focus();
  });
  yes.addEventListener("click", () => busy(box, () => onConfirm(box)));
  queueMicrotask(() => yes.focus());
  return box;
}
