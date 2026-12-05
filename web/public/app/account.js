// #/signin and #/account: sign in, create an account, the second step of a login, and the account's own data with
// the two-step verification panel. Their markup is in index.html; this module wires it up.

import { api } from "./api.js";
import { $, $$, busy, clearMessages, showError } from "./dom.js";
import { ROLE_LABELS, label } from "./labels.js";
import { messageFor } from "./messages.js";
import { createSecurityPanel } from "./security.js";

// onSignedIn(account, { mfa, created }) runs after any successful sign-in or registration.
export function createAccountScreens({ onSignedIn, onSessionEnded }) {
  // The token of the login waiting for its second factor. Kept only in this variable: never stored or logged.
  let mfaToken = null;

  const security = createSecurityPanel({ onSessionEnded });

  // Tabs

  const tabs = $$('[role="tab"]');

  function selectTab(tab, focus = true) {
    for (const t of tabs) {
      const selected = t === tab;
      t.setAttribute("aria-selected", String(selected));
      t.tabIndex = selected ? 0 : -1;
      $(`#${t.getAttribute("aria-controls")}`).hidden = !selected;
    }
    if (focus) tab.focus();
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      clearMessages();
      selectTab(tab);
    });
    // Arrow keys, Home and End move between tabs, as in the WAI-ARIA tabs pattern.
    tab.addEventListener("keydown", (event) => {
      const i = tabs.indexOf(tab);
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      selectTab(tabs[(next + tabs.length) % tabs.length]);
    });
  }

  // Sign in and create an account

  const loginForm = $('[data-form="login"]');
  const registerForm = $('[data-form="register"]');

  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearMessages();
    const data = new FormData(loginForm);
    try {
      const result = await busy(loginForm, () => api.login(String(data.get("email") ?? "").trim(), String(data.get("password") ?? "")));
      $("#login-password").value = "";
      if (result?.mfaRequired === true && typeof result.mfaToken === "string") {
        mfaToken = result.mfaToken;
        resetMfaForm();
        showSignInStep();
        return;
      }
      loginForm.reset();
      onSignedIn(result.account, { mfa: false, created: false });
    } catch (error) {
      showError(messageFor(error, "login"));
      $("#login-password").select();
    }
  });

  registerForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearMessages();
    const data = new FormData(registerForm);
    const fields = {
      email: String(data.get("email") ?? "").trim(),
      password: String(data.get("password") ?? ""),
      displayName: String(data.get("displayName") ?? "").trim(),
      role: String(data.get("role") ?? ""),
    };
    try {
      const result = await busy(registerForm, () => api.register(fields));
      registerForm.reset();
      onSignedIn(result.account, { mfa: false, created: true });
    } catch (error) {
      showError(messageFor(error, "register"));
    }
  });

  // Second factor

  const mfaForm = $('[data-form="mfa"]');
  const mfaToggle = $('[data-action="mfa-toggle"]');
  const codeInput = $("#mfa-code");
  const recoveryInput = $("#mfa-recovery");

  // The hidden field is disabled, so it is neither required nor submitted.
  function useRecovery(on) {
    mfaToggle.setAttribute("aria-pressed", String(on));
    mfaToggle.textContent = on ? "Usar el código de la app" : "Usar un código de recuperación";
    $('[data-mfa-field="code"]').hidden = on;
    $('[data-mfa-field="recovery"]').hidden = !on;
    codeInput.disabled = on;
    codeInput.required = !on;
    recoveryInput.disabled = !on;
    recoveryInput.required = on;
  }

  function resetMfaForm() {
    mfaForm.reset();
    useRecovery(false);
  }

  mfaToggle.addEventListener("click", () => {
    clearMessages();
    const on = mfaToggle.getAttribute("aria-pressed") !== "true";
    useRecovery(on);
    (on ? recoveryInput : codeInput).focus();
  });

  mfaForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearMessages();
    if (!mfaToken) {
      restart();
      return;
    }
    const recovery = mfaToggle.getAttribute("aria-pressed") === "true";
    const factor = recovery ? { recoveryCode: recoveryInput.value.trim() } : { code: codeInput.value.trim() };
    try {
      const result = await busy(mfaForm, () => api.mfaLogin(mfaToken, factor));
      mfaToken = null;
      resetMfaForm();
      onSignedIn(result.account, { mfa: true, created: false });
    } catch (error) {
      // A wrong code, a used recovery code and a challenge the server has deleted all answer the same error, so the
      // user stays here and can go back to the password step.
      showError(messageFor(error, "mfa"));
      const input = recovery ? recoveryInput : codeInput;
      input.value = "";
      input.focus();
    }
  });

  function restart() {
    mfaToken = null;
    resetMfaForm();
    showSignInStep();
  }

  $('[data-action="mfa-restart"]').addEventListener("click", () => {
    clearMessages();
    restart();
  });

  // Shows the password step, or the second step while a login waits for it, and focuses its heading.
  function showSignInStep() {
    $('[data-view="signin"]').hidden = mfaToken !== null;
    $('[data-view="mfa"]').hidden = mfaToken === null;
    $(mfaToken === null ? '[data-view="signin"] h1' : '[data-view="mfa"] h1').focus();
  }

  return {
    // The static view a #/signin route shows: "signin", or "mfa" while a login waits for its second factor.
    signInStep: () => (mfaToken === null ? "signin" : "mfa"),

    // Fills #/account with the account's data.
    showAccount(account) {
      $('[data-field="displayName"]').textContent = account.displayName;
      $('[data-field="email"]').textContent = account.email;
      const badge = $('[data-field="role"]');
      badge.textContent = label(ROLE_LABELS, account.role);
      badge.classList.toggle("role-badge-provider", account.role === "provider");
    },

    // After a sign-in: knownActive is true when it went through the second factor, so the factor is active.
    resetSecurity: (knownActive) => security.reset(knownActive),

    // Removes everything the signed-out page must not keep: the pending login, form contents and secrets.
    signedOut() {
      mfaToken = null;
      security.clearSecrets();
      loginForm.reset();
      registerForm.reset();
      resetMfaForm();
      selectTab(tabs[0], false);
    },
  };
}
