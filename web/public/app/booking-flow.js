// #/book/:providerId/:serviceId (client accounts): pick a free slot from api.slots, add an optional
// note and send it with api.createBooking. Slots come in windows of 14 days, the most the API answers for, up to the 60-day horizon.

import { api } from "./api.js";
import { busy, button, el, facts, field, heading, stateText, statusBadge } from "./dom.js";
import { assertTimeZone, formatDateTime, formatDay, formatDuration, formatPrice, formatTime, groupSlotsByDay, httpsUrl } from "./format.js";
import { isUuid } from "./router.js";
import { NOTE_MAX, slotWindow } from "./rules.js";

// Codes after which the slot list on screen is out of date, so it is fetched again.
const RELOAD_SLOTS = new Set(["SLOT_TAKEN", "START_MISALIGNED", "OUTSIDE_HORIZON", "OUTSIDE_AVAILABILITY", "TIME_OFF"]);

export async function bookingFlowView(ctx) {
  const { providerId, serviceId } = ctx.params;
  const title = heading("Reservar una cita");
  const body = el("div", { className: "stack" }, [stateText("Cargando el servicio…", "loading")]);
  ctx.root.append(title, body);

  const unavailable = (text) =>
    body.replaceChildren(stateText(text, "error"), el("a", { className: "button button-quiet", text: "Volver al proveedor", attrs: { href: `#/provider/${providerId}` } }));

  let service;
  let provider;
  try {
    ({ provider } = await api.provider(providerId));
    if (!ctx.live()) return;
    service = provider.services.find((s) => s.id === serviceId);
  } catch (error) {
    if (!ctx.live()) return;
    ctx.fail(error, "provider");
    unavailable("No pudimos cargar el servicio.");
    return;
  }
  if (!service) {
    unavailable("Este servicio ya no está disponible con este proveedor.");
    return;
  }
  ctx.setTitle(`Reservar: ${service.title}`);

  const now = new Date();
  let windowIndex = 0;
  let slots = [];
  let timeZone = null;

  const summary = el("div", { className: "card" }, [
    el("h2", { text: service.title }),
    facts([
      ["Proveedor", provider.displayName],
      ["Duración", formatDuration(service.durationMinutes)],
      ["Precio", formatPrice(service.priceFromCents, service.currency)],
    ]),
  ]);

  const slotArea = el("div", { className: "stack", attrs: { "aria-live": "polite" } });
  const prev = button("14 días anteriores");
  const next = button("14 días siguientes");
  const range = el("p", { className: "hint" });
  const note = el("textarea", { attrs: { name: "clientNote", maxlength: String(NOTE_MAX), rows: "3" } });
  const counter = el("p", { className: "hint", text: `0 de ${NOTE_MAX} caracteres.`, attrs: { id: "note-count" } });
  const noteField = field("note", "Nota para el proveedor (opcional)", note, "Por ejemplo, qué necesitás o cómo llegar.");
  note.setAttribute("aria-describedby", "note-hint note-count");
  noteField.append(counter);
  const submit = el("button", { className: "button button-primary", text: "Reservar", attrs: { type: "submit" } });
  const form = el("form", { className: "form card", attrs: { "aria-labelledby": "pick-title", novalidate: true } }, [
    el("h2", { text: "Elegí un horario", attrs: { id: "pick-title" } }),
    range,
    el("div", { className: "row" }, [prev, next]),
    slotArea,
    noteField,
    submit,
  ]);
  body.replaceChildren(summary, form);

  note.addEventListener("input", () => {
    counter.textContent = `${note.value.length} de ${NOTE_MAX} caracteres.`;
  });

  async function loadSlots() {
    const win = slotWindow(now, windowIndex);
    prev.disabled = windowIndex === 0;
    next.disabled = win.last;
    slotArea.replaceChildren(stateText("Buscando horarios libres…", "loading"));
    try {
      const result = await api.slots(providerId, { serviceId, from: win.from, to: win.to });
      if (!ctx.live()) return;
      assertTimeZone(result.timezone);
      timeZone = result.timezone;
      slots = result.slots;
      range.textContent = `Del ${formatDay(win.from, timeZone)} al ${formatDay(new Date(Date.parse(win.to) - 1).toISOString(), timeZone)}. Horas en la zona horaria ${timeZone}.`;
      renderSlots();
    } catch (error) {
      if (!ctx.live()) return;
      ctx.fail(error, "slots");
      const retry = button("Reintentar");
      retry.addEventListener("click", loadSlots);
      slotArea.replaceChildren(stateText("No pudimos cargar los horarios.", "error"), retry);
    }
  }

  function renderSlots() {
    const days = groupSlotsByDay(slots, timeZone);
    if (days.length === 0) {
      slotArea.replaceChildren(stateText("No hay horarios libres en estas fechas. Probá con los 14 días siguientes.", "empty"));
      return;
    }
    const index = new Map(slots.map((s, i) => [s, i]));
    slotArea.replaceChildren(
      ...days.map((day) =>
        el("fieldset", { className: "slot-day" }, [
          el("legend", { text: formatDay(day.slots[0].start, timeZone) }),
          el(
            "div",
            { className: "slot-grid" },
            day.slots.map((slot) =>
              el("label", { className: "slot" }, [el("input", { attrs: { type: "radio", name: "slot", value: String(index.get(slot)) } }), el("span", { text: formatTime(slot.start, timeZone) })]),
            ),
          ),
        ]),
      ),
    );
  }

  prev.addEventListener("click", () => {
    if (windowIndex > 0) windowIndex -= 1;
    loadSlots();
  });
  next.addEventListener("click", () => {
    windowIndex += 1;
    loadSlots();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    ctx.clear();
    const chosen = slots[Number(new FormData(form).get("slot"))];
    if (!chosen) {
      ctx.warn("Elegí un horario de la lista.");
      slotArea.querySelector("input")?.focus();
      return;
    }
    const clientNote = note.value.trim();
    if (clientNote.length > NOTE_MAX) {
      ctx.warn(`La nota puede tener hasta ${NOTE_MAX} caracteres.`);
      note.focus();
      return;
    }
    try {
      const result = await busy(form, () => api.createBooking({ serviceId, start: chosen.start, ...(clientNote ? { clientNote } : {}) }));
      if (!ctx.live()) return;
      done(result);
    } catch (error) {
      if (!ctx.live()) return;
      ctx.fail(error, "book");
      if (error?.name !== "ApiError") return;
      if (RELOAD_SLOTS.has(error.code)) await loadSlots();
      else if (error.code === "NOT_FOUND") unavailable("Este servicio ya no está disponible con este proveedor.");
    }
  });

  function done({ booking, whatsappLink }) {
    const whatsapp = httpsUrl(whatsappLink);
    const doneTitle = el("h2", { text: "Reservaste tu cita", attrs: { tabindex: "-1" } });
    body.replaceChildren(
      el("div", { className: "card" }, [
        doneTitle,
        el("p", {}, [statusBadge(booking.status)]),
        facts([
          ["Referencia", booking.reference],
          ["Servicio", booking.serviceTitle],
          ["Fecha", formatDateTime(booking.start, timeZone)],
          ["El proveedor confirma antes de", booking.status === "pending" && booking.expiresAt ? formatDateTime(booking.expiresAt, timeZone) : ""],
        ]),
        el("p", { text: "Avisale al proveedor con la referencia, así encuentra tu cita." }),
        el("div", { className: "row" }, [
          whatsapp ? el("a", { className: "button button-primary", text: "Avisar por WhatsApp", attrs: { href: whatsapp, rel: "noopener noreferrer", target: "_blank" } }) : null,
          isUuid(booking.id) ? el("a", { className: "button button-quiet", text: "Ver la cita", attrs: { href: `#/bookings/${booking.id}` } }) : null,
        ]),
      ]),
    );
    ctx.say(`Cita reservada. Referencia ${booking.reference}.`);
    doneTitle.focus();
  }

  await loadSlots();
}
