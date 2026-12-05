// #/bookings : the account's bookings, as client or provider, api.bookings with a status filter and cursor pages.
// #/bookings/:id : one booking, api.booking, with the transitions the account may ask for.

import { api } from "./api.js";
import { busy, button, confirmBox, el, facts, field, heading, select, stateText, statusBadge } from "./dom.js";
import { formatWallClock } from "./format.js";
import { STATUS_LABELS, label } from "./labels.js";
import { isUuid } from "./router.js";
import { bookingActions } from "./rules.js";

const role = (booking, accountId) => (booking.providerId === accountId ? "Proveedor: te reservaron" : "Cliente: reservaste");

export async function bookingsView(ctx) {
  const status = Object.hasOwn(STATUS_LABELS, ctx.query.status) ? ctx.query.status : "";
  const filter = select("status", [["", "Todas"], ...Object.entries(STATUS_LABELS)], status);
  const list = el("ul", { className: "cards", attrs: { "aria-label": "Citas" } });
  const state = el("div", { attrs: { "aria-live": "polite" } });
  const more = button("Cargar más");
  more.hidden = true;
  const form = el("form", { className: "filters" }, [field("f-status", "Estado", filter)]);
  form.addEventListener("submit", (event) => event.preventDefault());
  ctx.root.append(heading(ctx.account.role === "provider" ? "Citas" : "Mis citas"), form, state, list, more);

  let cursor = null;
  let seq = 0;

  async function load(reset) {
    const mine = ++seq;
    if (reset) {
      cursor = null;
      list.replaceChildren();
      more.hidden = true;
      state.replaceChildren(stateText("Cargando citas…", "loading"));
    }
    try {
      const result = await api.bookings({ status: filter.value, cursor: cursor ?? undefined });
      if (mine !== seq || !ctx.live()) return;
      list.append(...result.bookings.map((b) => item(b, ctx.account.id)));
      cursor = result.nextCursor;
      more.hidden = !cursor;
      if (list.children.length === 0) state.replaceChildren(stateText(filter.value ? `No tenés citas en estado «${label(STATUS_LABELS, filter.value)}».` : "Todavía no tenés citas.", "empty"));
      else state.replaceChildren();
      if (!reset && result.bookings.length) ctx.say(`Se agregaron ${result.bookings.length} citas.`);
    } catch (error) {
      if (mine !== seq || !ctx.live()) return;
      ctx.fail(error, "bookings");
      if (error?.name === "ApiError" && error.code === "INVALID_CURSOR") return load(true);
      const retry = button("Reintentar");
      retry.addEventListener("click", () => load(list.children.length === 0));
      state.replaceChildren(stateText("No pudimos cargar tus citas.", "error"), retry);
    }
  }

  filter.addEventListener("change", () => {
    ctx.setQuery({ status: filter.value });
    load(true);
  });
  more.addEventListener("click", () => busy(more, () => load(false)));
  await load(true);
}

function item(booking, accountId) {
  return el("li", { className: "card booking-card" }, [
    el("div", { className: "heading-row" }, [el("h2", { text: booking.serviceTitle, attrs: { id: isUuid(booking.id) ? `booking-${booking.id}` : null } }), statusBadge(booking.status)]),
    el("p", { text: formatWallClock(booking.start) }),
    el("p", { className: "hint", text: `${booking.reference} · ${role(booking, accountId)}` }),
    isUuid(booking.id) ? el("a", { className: "button button-quiet", text: "Ver detalle", attrs: { href: `#/bookings/${booking.id}`, "aria-describedby": `booking-${booking.id}` } }) : null,
  ]);
}

// Each transition: its button, the api call, and the status line after it. Decline and cancel ask first.
const ACTIONS = {
  confirm: { text: "Confirmar la cita", className: "button-primary", call: api.confirmBooking, done: "Confirmaste la cita." },
  complete: { text: "Marcar como completada", className: "button-primary", call: api.completeBooking, done: "Marcaste la cita como completada." },
  decline: { text: "Rechazar la cita", className: "button-danger", call: api.declineBooking, done: "Rechazaste la cita.", ask: "¿Rechazamos esta cita? El cliente la verá como rechazada.", yes: "Sí, rechazar" },
  cancel: { text: "Cancelar la cita", className: "button-danger", call: api.cancelBooking, done: "Cancelaste la cita.", ask: "¿Cancelamos esta cita? No se puede deshacer.", yes: "Sí, cancelar" },
};

export async function bookingView(ctx) {
  const title = heading("Cita");
  const body = el("div", { className: "stack" }, [stateText("Cargando la cita…", "loading")]);
  ctx.root.append(title, body, el("a", { className: "button button-quiet", text: "Volver a las citas", attrs: { href: "#/bookings" } }));

  async function load() {
    try {
      const { booking } = await api.booking(ctx.params.id);
      if (!ctx.live()) return;
      render(booking);
    } catch (error) {
      if (!ctx.live()) return;
      failed(error, "booking");
    }
  }

  function failed(error, context) {
    ctx.fail(error, context);
    if (error?.name === "ApiError" && error.code === "NOT_FOUND") {
      body.replaceChildren(stateText("No encontramos esta cita entre las tuyas.", "error"));
      return;
    }
    const retry = button("Reintentar");
    retry.addEventListener("click", () => {
      body.replaceChildren(stateText("Cargando la cita…", "loading"));
      load();
    });
    body.replaceChildren(stateText("No pudimos cargar la cita.", "error"), retry);
  }

  function render(booking) {
    title.textContent = `Cita ${booking.reference}`;
    ctx.setTitle(`Cita ${booking.reference}`);
    const actions = el("div", { className: "row" });
    const confirmArea = el("div");
    for (const verb of bookingActions(booking, ctx.account.id)) {
      const spec = ACTIONS[verb];
      const trigger = button(spec.text, spec.className);
      trigger.addEventListener("click", () => {
        ctx.clear();
        const run = () => transition(spec, booking.id, trigger);
        if (!spec.ask) return busy(trigger, run);
        confirmArea.replaceChildren(confirmBox({ question: spec.ask, confirmText: spec.yes, cancelText: "No, dejarla así", onConfirm: run, returnFocus: trigger }));
      });
      actions.append(trigger);
    }
    body.replaceChildren(
      el("div", { className: "card" }, [
        el("div", { className: "heading-row" }, [el("h2", { text: booking.serviceTitle }), statusBadge(booking.status)]),
        facts([
          ["Referencia", booking.reference],
          ["Tu papel", role(booking, ctx.account.id)],
          ["Inicio", formatWallClock(booking.start)],
          ["Fin", formatWallClock(booking.end)],
          ["Vence si no se confirma", booking.status === "pending" && booking.expiresAt ? formatWallClock(booking.expiresAt) : ""],
          ["Nota del cliente", booking.clientNote ?? ""],
          ["Reservada", formatWallClock(booking.createdAt)],
          ["Último cambio", formatWallClock(booking.updatedAt)],
        ]),
        isUuid(booking.providerId) ? el("a", { className: "button button-quiet", text: "Ver el perfil del proveedor", attrs: { href: `#/provider/${booking.providerId}` } }) : null,
      ]),
      actions.children.length ? el("div", { className: "card" }, [el("h2", { text: "Acciones" }), actions, confirmArea]) : el("p", { className: "hint", text: "Esta cita no tiene acciones disponibles para vos." }),
    );
  }

  async function transition(spec, id, trigger) {
    try {
      const { booking } = await busy(trigger, () => spec.call(id));
      if (!ctx.live()) return;
      render(booking);
      ctx.say(spec.done);
      title.focus();
    } catch (error) {
      if (!ctx.live()) return;
      if (error?.name === "ApiError" && error.code === "INVALID_TRANSITION") {
        ctx.fail(error, "transition");
        await load();
        title.focus();
        return;
      }
      if (error?.name === "ApiError" && error.code === "NOT_FOUND") failed(error, "transition");
      else ctx.fail(error, "transition");
    }
  }

  await load();
}
