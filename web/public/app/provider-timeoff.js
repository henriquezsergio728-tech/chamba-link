// #/provider/time-off (provider accounts): api.timeOff, api.addTimeOff and api.deleteTimeOff. The time-off routes name
// no timezone, so the page reads it from api.availability and converts the datetime-local fields
// with it, whatever the browser's own timezone is.

import { api } from "./api.js";
import { busy, button, confirmBox, el, field, heading, stateText } from "./dom.js";
import { assertTimeZone, formatDateTime, isoToLocalInput, localInputToIso } from "./format.js";

export async function timeOffView(ctx) {
  const body = el("div", { className: "stack" }, [stateText("Cargando tu tiempo libre…", "loading")]);
  ctx.root.append(heading("Tu tiempo libre"), body);

  let timeZone = null;

  async function load() {
    try {
      const [{ timezone }, { timeOff }] = await Promise.all([api.availability(), api.timeOff()]);
      if (!ctx.live()) return;
      assertTimeZone(timezone);
      timeZone = timezone;
      render(timeOff);
    } catch (error) {
      if (!ctx.live()) return;
      ctx.fail(error, "time-off");
      const retry = button("Reintentar");
      retry.addEventListener("click", () => {
        body.replaceChildren(stateText("Cargando tu tiempo libre…", "loading"));
        load();
      });
      body.replaceChildren(stateText("No pudimos cargar tu tiempo libre.", "error"), retry);
    }
  }

  function render(entries) {
    const start = el("input", { attrs: { type: "datetime-local", name: "start", required: true } });
    const end = el("input", { attrs: { type: "datetime-local", name: "end", required: true } });
    const now = isoToLocalInput(new Date().toISOString(), timeZone);
    start.min = now;
    end.min = now;
    const form = el("form", { className: "form card", attrs: { novalidate: true } }, [
      el("h2", { text: "Agregar tiempo libre" }),
      el("p", { className: "hint", text: `Fechas y horas en la zona horaria ${timeZone}. Mientras dure, nadie puede reservarte.` }),
      field("t-start", "Desde", start),
      field("t-end", "Hasta", end),
      el("button", { className: "button button-primary", text: "Agregar", attrs: { type: "submit" } }),
    ]);

    const list = entries.length
      ? el(
          "ul",
          { className: "cards", attrs: { "aria-label": "Tiempo libre programado" } },
          entries.map((entry) => {
            const remove = button("Borrar", "button-danger");
            const confirmArea = el("div");
            remove.addEventListener("click", () => {
              ctx.clear();
              confirmArea.replaceChildren(
                confirmBox({ question: "¿Borramos este tiempo libre? Los clientes podrán volver a reservar en esas horas.", confirmText: "Sí, borrar", onConfirm: () => removeEntry(entry), returnFocus: remove }),
              );
            });
            return el("li", { className: "card" }, [
              el("p", { text: `Desde ${formatDateTime(entry.start, timeZone)}` }),
              el("p", { text: `Hasta ${formatDateTime(entry.end, timeZone)}` }),
              el("div", { className: "row" }, [remove]),
              confirmArea,
            ]);
          }),
        )
      : stateText("No tenés tiempo libre programado.", "empty");

    body.replaceChildren(form, el("h2", { text: "Programado" }), list);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      ctx.clear();
      const from = localInputToIso(start.value, timeZone);
      const to = localInputToIso(end.value, timeZone);
      start.setAttribute("aria-invalid", String(!from));
      end.setAttribute("aria-invalid", String(!to || (Boolean(from) && Date.parse(to) <= Date.parse(from))));
      if (!from || !to) {
        ctx.warn("Completá la fecha y la hora de inicio y de fin.");
        (from ? end : start).focus();
        return;
      }
      if (Date.parse(to) <= Date.parse(from)) {
        ctx.warn("El tiempo libre tiene que terminar después de empezar.");
        end.focus();
        return;
      }
      try {
        await busy(form, () => api.addTimeOff(from, to));
        if (!ctx.live()) return;
        await load();
        ctx.say("Agregaste el tiempo libre.");
        ctx.focusHeading();
      } catch (error) {
        if (ctx.live()) ctx.fail(error, "time-off");
      }
    });
  }

  async function removeEntry(entry) {
    try {
      await api.deleteTimeOff(entry.id);
      if (!ctx.live()) return;
      await load();
      ctx.say("Borraste el tiempo libre.");
      ctx.focusHeading();
    } catch (error) {
      if (!ctx.live()) return;
      ctx.fail(error, "time-off");
      if (error?.name === "ApiError" && error.code === "NOT_FOUND") await load();
    }
  }

  await load();
}
