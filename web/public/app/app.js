// Account pages: sign in, create an account, the second step of a login, and the signed-in view.
// One page; screens are sections shown and hidden by the data-screen attribute.

import { api } from "./api.js";
import { $, $$, busy, clearMessages, showError, showOnly, showStatus } from "./dom.js";
import { CODE_MESSAGES, messageFor } from "./messages.js";
import { createSecurityPanel } from "./security.js";

const ROLE_LABELS = { client: "Cliente", provider: "Proveedor" };

// The department slugs of api/src/domain.ts.
const DEPARTMENT_LABELS = {
  ahuachapan: "Ahuachapán",
  "santa-ana": "Santa Ana",
  sonsonate: "Sonsonate",
  chalatenango: "Chalatenango",
  "la-libertad": "La Libertad",
  "san-salvador": "San Salvador",
  cuscatlan: "Cuscatlán",
  "la-paz": "La Paz",
  cabanas: "Cabañas",
  "san-vicente": "San Vicente",
  usulutan: "Usulután",
  "san-miguel": "San Miguel",
  morazan: "Morazán",
  "la-union": "La Unión",
};

const dateFormat = new Intl.DateTimeFormat("es-SV", { dateStyle: "long", timeStyle: "short", timeZone: "America/El_Salvador" });

const isApiError = (error, code) => error?.name === "ApiError" && error.code === code;

// The token of the login waiting for its second factor. Kept only in this variable: never stored or logged.
let mfaToken = null;

const security = createSecurityPanel({ onSessionEnded: sessionEnded });

function showScreen(name) {
  showOnly(document, "data-screen", name);
  $(`[data-screen="${name}"] h1`).focus();
}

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

// Signed out

const loginForm = $('[data-form="login"]');
const registerForm = $('[data-form="register"]');

function showSignedOut() {
  mfaToken = null;
  security.clearSecrets();
  loginForm.reset();
  registerForm.reset();
  resetMfaForm();
  selectTab(tabs[0], false);
  showScreen("signed-out");
}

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
      showScreen("mfa");
      return;
    }
    signedIn(result.account, false);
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
    signedIn(result.account, false);
  } catch (error) {
    showError(messageFor(error, "login"));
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
    showSignedOut();
    return;
  }
  const recovery = mfaToggle.getAttribute("aria-pressed") === "true";
  const factor = recovery ? { recoveryCode: recoveryInput.value.trim() } : { code: codeInput.value.trim() };
  try {
    const result = await busy(mfaForm, () => api.mfaLogin(mfaToken, factor));
    mfaToken = null;
    resetMfaForm();
    signedIn(result.account, true);
  } catch (error) {
    // A wrong code, a used recovery code and a challenge the server has deleted all answer the same error, so the
    // user stays here and can go back to the password step.
    showError(messageFor(error, "mfa"));
    const input = recovery ? recoveryInput : codeInput;
    input.value = "";
    input.focus();
  }
});

$('[data-action="mfa-restart"]').addEventListener("click", () => {
  clearMessages();
  showSignedOut();
});

// Signed in

const profileCard = $("[data-provider-profile]");

function signedIn(account, signedInWithMfa) {
  $('[data-field="displayName"]').textContent = account.displayName;
  $('[data-field="email"]').textContent = account.email;
  const badge = $('[data-field="role"]');
  badge.textContent = ROLE_LABELS[account.role] ?? account.role;
  badge.classList.toggle("role-badge-provider", account.role === "provider");
  security.reset(signedInWithMfa);
  profileCard.hidden = account.role !== "provider";
  showScreen("signed-in");
  if (account.role === "provider") loadProfile();
}

function setProfile(key, text) {
  $(`[data-profile="${key}"]`, profileCard).textContent = text;
}

async function loadProfile() {
  showOnly(profileCard, "data-profile-state", "loading");
  try {
    const { profile } = await api.providerProfile();
    setProfile("headline", profile.headline);
    setProfile("bio", profile.bio || "Sin descripción.");
    setProfile("department", DEPARTMENT_LABELS[profile.department] ?? profile.department);
    setProfile("municipality", profile.municipality);
    setProfile("whatsapp", profile.whatsappE164 ?? "Sin número.");
    const updated = new Date(profile.updatedAt);
    setProfile("updatedAt", Number.isNaN(updated.getTime()) ? profile.updatedAt : dateFormat.format(updated));
    showOnly(profileCard, "data-profile-state", "ready");
  } catch (error) {
    if (isApiError(error, "PROFILE_NOT_FOUND")) {
      showOnly(profileCard, "data-profile-state", "empty");
    } else if (isApiError(error, "UNAUTHENTICATED")) {
      sessionEnded();
    } else {
      // FORBIDDEN means the account is not a provider after all; any other error leaves the card out as well.
      profileCard.hidden = true;
      if (!isApiError(error, "FORBIDDEN")) showError(messageFor(error));
    }
  }
}

$('[data-action="logout"]').addEventListener("click", async (event) => {
  clearMessages();
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api.logout();
    showSignedOut();
    showStatus("Cerraste sesión.");
  } catch (error) {
    showError(messageFor(error));
  } finally {
    button.disabled = false;
  }
});

function sessionEnded() {
  showSignedOut();
  showError(CODE_MESSAGES.UNAUTHENTICATED);
}

// Start: a live session cookie goes straight to the signed-in view.

async function start() {
  try {
    const { account } = await api.me();
    signedIn(account, false);
  } catch (error) {
    showSignedOut();
    if (!isApiError(error, "UNAUTHENTICATED")) showError(messageFor(error));
  }
}

start();
