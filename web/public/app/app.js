// Entry module and shell: the navigation, the hash router, the session and role guards, and the shared message
// regions. Each view is a module that builds its part of the page; app.js decides which one runs.

import { createAccountScreens } from "./account.js";
import { api } from "./api.js";
import { availabilityView } from "./provider-availability.js";
import { bookingFlowView } from "./booking-flow.js";
import { bookingView, bookingsView } from "./bookings.js";
import { catalogView } from "./catalog.js";
import { $, busy, clearMessages, el, showError, showOnly, showStatus } from "./dom.js";
import { CODE_MESSAGES, messageFor } from "./messages.js";
import { profileView } from "./provider-profile.js";
import { providerView } from "./provider-page.js";
import { servicesView } from "./provider-services.js";
import { timeOffView } from "./provider-timeoff.js";
import { buildHash, isUuid, matchRoute, parseHash } from "./router.js";

// access: "public" for anyone; "guest" only when signed out; "session" for any account; "client" or "provider" for
// that role. ids are params that must be UUIDs. A static view is markup in index.html; view builds the page.
const ROUTES = [
  { pattern: "/", access: "public", view: catalogView, title: "Servicios" },
  { pattern: "/signin", access: "guest", static: "signin", title: "Ingresar" },
  { pattern: "/account", access: "session", static: "account", title: "Tu cuenta" },
  { pattern: "/bookings", access: "session", view: bookingsView, title: "Citas" },
  { pattern: "/bookings/:id", access: "session", view: bookingView, ids: ["id"], title: "Cita" },
  { pattern: "/book/:providerId/:serviceId", access: "client", view: bookingFlowView, ids: ["providerId", "serviceId"], title: "Reservar" },
  { pattern: "/provider/profile", access: "provider", view: profileView, title: "Tu perfil" },
  { pattern: "/provider/services", access: "provider", view: servicesView, title: "Tus servicios" },
  { pattern: "/provider/availability", access: "provider", view: availabilityView, title: "Tu horario" },
  { pattern: "/provider/time-off", access: "provider", view: timeOffView, title: "Tu tiempo libre" },
  { pattern: "/provider/:id", access: "public", view: providerView, ids: ["id"], title: "Proveedor" },
];

const NAV = {
  guest: [
    ["#/", "Servicios"],
    ["#/signin", "Ingresar"],
  ],
  client: [
    ["#/", "Servicios"],
    ["#/bookings", "Mis citas"],
    ["#/account", "Mi cuenta"],
  ],
  provider: [
    ["#/bookings", "Citas"],
    ["#/provider/profile", "Perfil"],
    ["#/provider/services", "Servicios"],
    ["#/provider/availability", "Horario"],
    ["#/provider/time-off", "Tiempo libre"],
    ["#/account", "Mi cuenta"],
  ],
};

// Session state, in module variables only: the signed-in account (null when signed out), the route a guard sent to
// sign-in, and a message to show after the next route change.
let account = null;
let pendingRoute = null;
let flash = null;
let generation = 0;

const pageView = $('[data-view="page"]');
const nav = $("[data-nav]");

const screens = createAccountScreens({
  onSignedIn(signedIn, { mfa, created }) {
    account = signedIn;
    screens.resetSecurity(mfa);
    const fallback = account.role === "provider" ? (created ? "#/provider/profile" : "#/bookings") : "#/";
    const target = pendingRoute ?? fallback;
    pendingRoute = null;
    go(target, { status: created ? "Creaste tu cuenta." : "Ingresaste." }, true);
  },
  onSessionEnded: sessionEnded,
});

function sessionEnded() {
  account = null;
  screens.signedOut();
  if (parseHash(location.hash).path !== "/signin") pendingRoute = location.hash || "#/";
  go("#/signin", { error: CODE_MESSAGES.UNAUTHENTICATED }, true);
}

// Moves to a hash route. The hashchange event renders it; when the hash is already that route, it renders now.
function go(hash, message = null, replace = false) {
  flash = message;
  if (location.hash === hash) render();
  else if (replace) location.replace(hash);
  else location.hash = hash;
}

function renderNav(path) {
  const links = NAV[account?.role ?? "guest"] ?? NAV.guest;
  const items = links.map(([href, text]) => {
    const link = el("a", { className: "nav-link", text, attrs: { href } });
    if (href === `#${path}`) link.setAttribute("aria-current", "page");
    return el("li", {}, [link]);
  });
  if (account) {
    const logout = el("button", { className: "nav-link", text: "Salir", attrs: { type: "button" } });
    logout.addEventListener("click", () => busy(logout, signOut));
    items.push(el("li", {}, [logout]));
  }
  nav.replaceChildren(...items);
}

async function signOut() {
  clearMessages();
  try {
    await api.logout();
  } catch (error) {
    // An ended session is already what signing out wants.
    if (!(error?.name === "ApiError" && error.code === "UNAUTHENTICATED")) {
      showError(messageFor(error));
      return;
    }
  }
  account = null;
  pendingRoute = null;
  screens.signedOut();
  go("#/", { status: "Cerraste sesión." });
}

function setTitle(text) {
  document.title = `${text} · ChambaLink`;
}

// A view the shell builds itself: a role message or "not found".
function messageView(root, title, text, href, linkText) {
  root.append(el("h1", { text: title, attrs: { tabindex: "-1" } }), el("p", { text }), el("a", { className: "button button-quiet", text: linkText, attrs: { href } }));
}

function render() {
  const mine = ++generation;
  const { path, query } = parseHash(location.hash || "#/");
  clearMessages();
  if (flash?.error) showError(flash.error);
  if (flash?.status) showStatus(flash.status);
  flash = null;
  renderNav(path);

  const match = matchRoute(ROUTES, path);
  const route = match?.route;
  const valid = route && (route.ids ?? []).every((name) => isUuid(match.params[name]));

  if (route && valid && route.access === "guest" && account) return go(account.role === "provider" ? "#/bookings" : "#/", null, true);
  if (route && valid && route.access !== "public" && route.access !== "guest" && !account) {
    pendingRoute = location.hash;
    return go("#/signin", { status: "Ingresá para continuar. Después te llevamos a donde ibas." }, true);
  }

  if (route?.static) {
    const step = route.static === "signin" ? screens.signInStep() : route.static;
    if (step === "account") screens.showAccount(account);
    showOnly(document, "data-view", step);
    setTitle(route.title);
    $(`[data-view="${step}"] h1`).focus();
    return;
  }

  const root = el("div", { className: "screen" });
  pageView.replaceChildren(root);
  showOnly(document, "data-view", "page");
  setTitle(route?.title ?? "Página no encontrada");

  if (!route || !valid) {
    messageView(root, "No encontramos esta página", "El enlace puede estar incompleto o ser de una versión anterior.", "#/", "Ir a los servicios");
  } else if ((route.access === "client" || route.access === "provider") && account.role !== route.access) {
    const forClients = route.access === "client";
    messageView(
      root,
      forClients ? "Esta parte es para cuentas de cliente" : "Esta parte es para cuentas de proveedor",
      forClients
        ? "Tu cuenta es de proveedor, así que no puede reservar citas. Para reservar, ingresá con una cuenta de cliente."
        : "Tu cuenta es de cliente. Para ofrecer servicios hace falta una cuenta de proveedor.",
      forClients ? "#/bookings" : "#/",
      forClients ? "Ir a tus citas" : "Ir a los servicios",
    );
  } else {
    const live = () => mine === generation;
    const ctx = {
      root,
      account,
      params: match.params,
      query,
      live,
      setTitle: (text) => live() && setTitle(text),
      // Keeps the filters in the address without a new history entry or a re-render.
      setQuery: (values) => live() && history.replaceState(null, "", buildHash(path, values)),
      say: (text) => live() && showStatus(text),
      warn: (text) => live() && showError(text),
      clear: () => live() && clearMessages(),
      focusHeading: () => live() && root.querySelector("h1")?.focus(),
      // Shows the message for an API error; an ended session goes to sign-in and comes back here afterwards.
      fail(error, context) {
        if (!live()) return;
        if (error?.name === "ApiError" && error.code === "UNAUTHENTICATED") sessionEnded();
        else showError(messageFor(error, context));
      },
    };
    route.view(ctx).catch((error) => ctx.fail(error));
  }
  root.querySelector("h1")?.focus();
}

async function start() {
  try {
    ({ account } = await api.me());
    screens.resetSecurity(false);
  } catch (error) {
    account = null;
    if (!(error?.name === "ApiError" && error.code === "UNAUTHENTICATED")) flash = { error: messageFor(error, "account") };
  }
  window.addEventListener("hashchange", render);
  render();
}

start();
