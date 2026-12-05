// #/ : the public catalog, api.services with category, department and q filters and cursor pagination.
// The filters live in the hash query (#/?category=plumbing&q=tubo), so a filtered list can be bookmarked or shared.

import { api } from "./api.js";
import { busy, button, el, field, heading, select, stateText } from "./dom.js";
import { formatDuration, formatPrice } from "./format.js";
import { CATEGORY_LABELS, DEPARTMENT_LABELS, label } from "./labels.js";
import { isUuid } from "./router.js";

const Q_MAX = 100;
const DEBOUNCE_MS = 350;

const pick = (value, labels) => (typeof value === "string" && Object.hasOwn(labels, value) ? value : "");
const cleanQ = (value) => String(value ?? "").trim().slice(0, Q_MAX);

export function serviceCard(service) {
  const provider = service.provider;
  const place = [provider.municipality, label(DEPARTMENT_LABELS, provider.department)].filter(Boolean).join(", ");
  return el("li", { className: "card service-card" }, [
    el("h2", { text: service.title }),
    el("p", { className: "meta" }, [
      el("span", { className: "tag", text: label(CATEGORY_LABELS, service.category) }),
      el("span", { text: formatDuration(service.durationMinutes) }),
    ]),
    el("p", { className: "price", text: formatPrice(service.priceFromCents, service.currency) }),
    el("p", { className: "hint", text: `${provider.displayName} · ${place}` }),
    isUuid(provider.id) ? el("a", { className: "button button-quiet", text: "Ver proveedor y reservar", attrs: { href: `#/provider/${provider.id}` } }) : null,
  ]);
}

export async function catalogView(ctx) {
  const filters = { category: pick(ctx.query.category, CATEGORY_LABELS), department: pick(ctx.query.department, DEPARTMENT_LABELS), q: cleanQ(ctx.query.q) };

  const category = select("category", [["", "Todas"], ...Object.entries(CATEGORY_LABELS)], filters.category);
  const department = select("department", [["", "Todo el país"], ...Object.entries(DEPARTMENT_LABELS)], filters.department);
  const search = el("input", { attrs: { type: "search", name: "q", maxlength: String(Q_MAX), autocomplete: "off", enterkeyhint: "search" } });
  search.value = filters.q;
  const form = el("form", { className: "filters", attrs: { role: "search", "aria-label": "Filtrar servicios" } }, [
    field("f-q", "Buscar por nombre del servicio", search),
    field("f-category", "Categoría", category),
    field("f-department", "Departamento", department),
  ]);
  const list = el("ul", { className: "cards", attrs: { "aria-label": "Servicios" } });
  const state = el("div", { attrs: { "aria-live": "polite" } });
  const more = button("Cargar más", "button-quiet");
  more.hidden = true;
  ctx.root.append(heading("Servicios"), el("p", { text: "Buscá a quien necesitás y reservá una cita." }), form, state, list, more);

  let cursor = null;
  let seq = 0;

  async function load(reset) {
    const mine = ++seq;
    if (reset) {
      cursor = null;
      list.replaceChildren();
      more.hidden = true;
      state.replaceChildren(stateText("Cargando servicios…", "loading"));
    }
    try {
      const result = await api.services({ category: filters.category, department: filters.department, q: filters.q, cursor: cursor ?? undefined });
      if (mine !== seq || !ctx.live()) return;
      list.append(...result.services.map(serviceCard));
      cursor = result.nextCursor;
      more.hidden = !cursor;
      if (list.children.length === 0) {
        const any = filters.category || filters.department || filters.q;
        state.replaceChildren(stateText(any ? "No encontramos servicios con esos filtros. Probá con otros." : "Todavía no hay servicios publicados.", "empty"));
      } else {
        state.replaceChildren();
        if (!reset) ctx.say(`Se agregaron ${result.services.length} servicios.`);
      }
    } catch (error) {
      if (mine !== seq || !ctx.live()) return;
      if (error?.name === "ApiError" && error.code === "INVALID_CURSOR") {
        ctx.fail(error, "catalog");
        return load(true);
      }
      ctx.fail(error, "catalog");
      const retry = button("Reintentar");
      retry.addEventListener("click", () => load(list.children.length === 0));
      state.replaceChildren(stateText("No pudimos cargar los servicios.", "error"), retry);
    }
  }

  function apply() {
    ctx.setQuery(filters);
    return load(true);
  }

  category.addEventListener("change", () => {
    filters.category = category.value;
    apply();
  });
  department.addEventListener("change", () => {
    filters.department = department.value;
    apply();
  });

  // The search waits for a pause in typing, and runs at once on Enter. Only a change of the trimmed text reloads.
  let timer = null;
  const searchNow = () => {
    clearTimeout(timer);
    const q = cleanQ(search.value);
    if (q === filters.q) return;
    filters.q = q;
    apply();
  };
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctx.live() && searchNow(), DEBOUNCE_MS);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    searchNow();
  });

  more.addEventListener("click", () => busy(more, () => load(false)));

  await load(true);
}
