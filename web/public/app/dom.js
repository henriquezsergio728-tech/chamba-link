// DOM helpers. Text goes in with textContent only, so nothing the API returns is parsed as markup.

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
  for (const [name, value] of Object.entries(attrs ?? {})) node.setAttribute(name, value);
  node.append(...children);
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

// Disables a form's controls while its request runs, so a second press does not send it twice.
export async function busy(form, fn) {
  const controls = $$("button, input", form);
  const previous = controls.map((c) => c.disabled);
  controls.forEach((c) => (c.disabled = true));
  form.setAttribute("aria-busy", "true");
  try {
    return await fn();
  } finally {
    controls.forEach((c, i) => (c.disabled = previous[i]));
    form.removeAttribute("aria-busy");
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
