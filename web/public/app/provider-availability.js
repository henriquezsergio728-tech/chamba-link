// #/provider/availability (provider accounts): the weekly hours, api.availability and api.saveAvailability. The save
// replaces every rule at once, so the editor sends the whole week. Times are half-hours; an end of 24:00 is midnight.

import { api } from "./api.js";
import { busy, button, el, heading, stateText } from "./dom.js";
import { WEEKDAY_LABELS, WEEKDAY_ORDER } from "./labels.js";
import { END_TIMES, RULES_MAX, START_TIMES, ruleProblems } from "./rules.js";

const timeSelect = (times, value, labelText) => {
  const node = el("select", { attrs: { "aria-label": labelText } }, times.map((t) => el("option", { text: t, attrs: { value: t } })));
  node.value = times.includes(value) ? value : times[0];
  return node;
};

export async function availabilityView(ctx) {
  const body = el("div", { className: "stack" }, [stateText("Cargando tu horario…", "loading")]);
  ctx.root.append(heading("Tu horario semanal"), body);

  async function load() {
    try {
      const availability = await api.availability();
      if (!ctx.live()) return;
      render(availability);
    } catch (error) {
      if (!ctx.live()) return;
      ctx.fail(error, "availability");
      const retry = button("Reintentar");
      retry.addEventListener("click", () => {
        body.replaceChildren(stateText("Cargando tu horario…", "loading"));
        load();
      });
      body.replaceChildren(stateText("No pudimos cargar tu horario.", "error"), retry);
    }
  }

  function render({ timezone, rules }) {
    // Each weekday's list of rows; a row holds its two selects.
    const days = new Map(WEEKDAY_ORDER.map((weekday) => [weekday, { rows: [], list: el("ul", { className: "rule-list" }) }]));

    function addRow(weekday, start = "08:00", end = "17:00", focus = false) {
      const day = days.get(weekday);
      const name = WEEKDAY_LABELS[weekday];
      const startSelect = timeSelect(START_TIMES, start, `${name}: desde`);
      const endSelect = timeSelect(END_TIMES, end, `${name}: hasta`);
      const remove = button("Quitar", "button-quiet", { "aria-label": `Quitar este horario del ${name.toLowerCase()}` });
      const row = { weekday, startSelect, endSelect, node: null };
      row.node = el("li", { className: "rule" }, [el("span", { text: "Desde" }), startSelect, el("span", { text: "hasta" }), endSelect, remove]);
      remove.addEventListener("click", () => {
        day.rows.splice(day.rows.indexOf(row), 1);
        row.node.remove();
        empty(weekday);
        day.add.focus();
      });
      day.rows.push(row);
      day.list.append(row.node);
      empty(weekday);
      if (focus) startSelect.focus();
    }

    function empty(weekday) {
      const day = days.get(weekday);
      day.none.hidden = day.rows.length > 0;
    }

    const sections = WEEKDAY_ORDER.map((weekday) => {
      const day = days.get(weekday);
      day.none = el("p", { className: "hint", text: "No atendés este día." });
      day.add = button("Agregar horario", "button-quiet", { "aria-label": `Agregar horario el ${WEEKDAY_LABELS[weekday].toLowerCase()}` });
      day.add.addEventListener("click", () => addRow(weekday, "08:00", "17:00", true));
      return el("fieldset", { className: "day" }, [el("legend", { text: WEEKDAY_LABELS[weekday] }), day.none, day.list, day.add]);
    });
    for (const rule of rules) if (days.has(rule.weekday)) addRow(rule.weekday, rule.start, rule.end);

    const form = el("form", { className: "form card", attrs: { novalidate: true } }, [
      el("p", { className: "hint", text: `Horas en la zona horaria ${timezone}. Los clientes pueden reservar dentro de estos horarios, salvo en tu tiempo libre.` }),
      ...sections,
      el("button", { className: "button button-primary", text: "Guardar horario", attrs: { type: "submit" } }),
    ]);
    body.replaceChildren(form);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      ctx.clear();
      const rows = WEEKDAY_ORDER.flatMap((weekday) => days.get(weekday).rows);
      const next = rows.map((r) => ({ weekday: r.weekday, start: r.startSelect.value, end: r.endSelect.value }));
      for (const r of rows) [r.startSelect, r.endSelect].forEach((s) => s.setAttribute("aria-invalid", "false"));
      if (next.length > RULES_MAX) {
        ctx.warn(`Podés guardar hasta ${RULES_MAX} horarios por semana.`);
        return;
      }
      const problems = ruleProblems(next);
      if (problems.length > 0) {
        for (const p of problems) [rows[p.index].startSelect, rows[p.index].endSelect].forEach((s) => s.setAttribute("aria-invalid", "true"));
        const first = problems[0];
        const day = WEEKDAY_LABELS[next[first.index].weekday].toLowerCase();
        ctx.warn(first.kind === "order" ? `Un horario del ${day} termina antes de empezar o a la misma hora.` : `Hay horarios del ${day} que se cruzan.`);
        rows[first.index].startSelect.focus();
        return;
      }
      try {
        const saved = await busy(form, () => api.saveAvailability(next));
        if (!ctx.live()) return;
        render(saved);
        ctx.say("Guardaste tu horario.");
        ctx.focusHeading();
      } catch (error) {
        if (ctx.live()) ctx.fail(error, "availability");
      }
    });
  }

  await load();
}
