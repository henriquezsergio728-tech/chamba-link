// The two-step verification panel of the signed-in screen.
//
// The API has no read-only status route: POST /v1/auth/mfa/enroll starts an enrollment, and enroll/verify and
// disable count against a rate limit. So the panel starts in "unknown" unless this page already knows the answer,
// and learns the state from what the API says when the user acts.

import { api } from "./api.js";
import { $, busy, clearMessages, copyText, el, showError, showOnly, showStatus } from "./dom.js";
import { CODE_MESSAGES, messageFor } from "./messages.js";

export function createSecurityPanel({ onSessionEnded }) {
  const root = $("[data-security]");
  const secretNode = $("[data-secret]", root);
  const otpauthLink = $("[data-otpauth]", root);
  const codesList = $("[data-recovery-codes]", root);
  const enrollForm = $('[data-form="enroll-verify"]', root);
  const recoveryForm = $('[data-form="recovery-done"]', root);
  const disableForm = $('[data-form="disable"]', root);

  // Held only while the enrollment or the confirmation step is on screen.
  let secret = null;
  let recoveryCodes = null;
  let pendingDisable = null;

  function setState(state, focus) {
    showOnly(root, "data-mfa-state", state);
    if (focus) focus.focus();
  }

  // Removes the secret, the provisioning link and the recovery codes from the page and from memory.
  function clearSecrets() {
    secret = null;
    recoveryCodes = null;
    pendingDisable = null;
    secretNode.textContent = "";
    otpauthLink.setAttribute("href", "#");
    codesList.replaceChildren();
    enrollForm.reset();
    recoveryForm.reset();
    disableForm.reset();
  }

  // Handles errors every route of the panel can return. Returns true when it did.
  function commonError(error, context) {
    if (error?.name === "ApiError" && error.code === "UNAUTHENTICATED") {
      clearSecrets();
      onSessionEnded();
      return true;
    }
    if (error?.name === "ApiError" && error.code === "MFA_ALREADY_ENABLED") {
      clearSecrets();
      setState("active", $('[data-action="disable-start"]', root));
      showStatus(CODE_MESSAGES.MFA_ALREADY_ENABLED);
      return true;
    }
    showError(messageFor(error, context));
    return false;
  }

  $('[data-action="enroll"]', root).addEventListener("click", async (event) => {
    clearMessages();
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const result = await api.enroll();
      secret = result.secret;
      // Groups of four, as authenticator apps accept the key with or without spaces.
      secretNode.textContent = secret.match(/.{1,4}/g).join(" ");
      otpauthLink.setAttribute("href", result.otpauthUri);
      setState("enrolling", $("#enroll-code", root));
    } catch (error) {
      commonError(error, "enroll");
    } finally {
      button.disabled = false;
    }
  });

  $('[data-action="copy-secret"]', root).addEventListener("click", async () => {
    if (secret && (await copyText(secret))) showStatus("Clave copiada.");
    else showError("No se pudo copiar. Seleccioná la clave y copiala a mano.");
  });

  enrollForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearMessages();
    const code = String(new FormData(enrollForm).get("code") ?? "").trim();
    try {
      const result = await busy(enrollForm, () => api.enrollVerify(code));
      secret = null;
      secretNode.textContent = "";
      otpauthLink.setAttribute("href", "#");
      enrollForm.reset();
      recoveryCodes = result.recoveryCodes;
      codesList.replaceChildren(...recoveryCodes.map((c) => el("li", { text: c })));
      setState("recovery", $("h2", root));
      showStatus("Verificación en dos pasos activada. Guardá tus códigos de recuperación.");
    } catch (error) {
      if (error?.name === "ApiError" && error.code === "MFA_ENROLLMENT_REQUIRED") {
        clearSecrets();
        setState("unknown", $('[data-action="enroll"]', root));
        showError(CODE_MESSAGES.MFA_ENROLLMENT_REQUIRED);
        return;
      }
      if (!commonError(error, "enroll")) $("#enroll-code", root).select();
    }
  });

  // The pending factor stays on the server until it is replaced or verified; login ignores it.
  $('[data-action="enroll-cancel"]', root).addEventListener("click", () => {
    clearMessages();
    clearSecrets();
    setState("unknown", $('[data-action="enroll"]', root));
  });

  $('[data-action="copy-codes"]', root).addEventListener("click", async () => {
    if (recoveryCodes && (await copyText(recoveryCodes.join("\n")))) showStatus("Códigos copiados.");
    else showError("No se pudieron copiar. Seleccioná los códigos y copialos a mano.");
  });

  // The checkbox is required, so the browser keeps the panel open until it is ticked.
  recoveryForm.addEventListener("submit", (event) => {
    event.preventDefault();
    clearMessages();
    clearSecrets();
    setState("active", $('[data-action="disable-start"]', root));
  });

  $('[data-action="disable-start"]', root).addEventListener("click", () => {
    clearMessages();
    disableForm.reset();
    setState("disabling", $("#disable-password", root));
  });

  disableForm.addEventListener("submit", (event) => {
    event.preventDefault();
    clearMessages();
    const data = new FormData(disableForm);
    pendingDisable = { password: String(data.get("password") ?? ""), code: String(data.get("code") ?? "").trim() };
    disableForm.reset();
    setState("disable-confirm", $('[data-action="disable-confirm"]', root));
  });

  $('[data-action="disable-confirm"]', root).addEventListener("click", async (event) => {
    if (!pendingDisable) return;
    clearMessages();
    const { password, code } = pendingDisable;
    pendingDisable = null;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await api.disableMfa(password, code);
      setState("unknown", $('[data-action="enroll"]', root));
      showStatus("Verificación en dos pasos desactivada.");
    } catch (error) {
      if (error?.name === "ApiError" && error.code === "MFA_NOT_ENABLED") {
        setState("unknown", $('[data-action="enroll"]', root));
        showStatus(CODE_MESSAGES.MFA_NOT_ENABLED);
        return;
      }
      if (!commonError(error, "disable")) setState("disabling", $("#disable-password", root));
    } finally {
      button.disabled = false;
    }
  });

  for (const button of root.querySelectorAll('[data-action="disable-cancel"]')) {
    button.addEventListener("click", () => {
      clearMessages();
      pendingDisable = null;
      disableForm.reset();
      setState("active", $('[data-action="disable-start"]', root));
    });
  }

  return {
    // knownActive is true when this page just signed in through the second factor, so the factor is active.
    reset(knownActive) {
      clearSecrets();
      setState(knownActive ? "active" : "unknown");
    },
    clearSecrets,
  };
}
