// #/provider/services (provider accounts): api.myServices, createService, updateService and deactivateService.
// DELETE deactivates a service; the API has no route that activates it again, so the page offers only "Desactivar".

import { api } from "./api.js";
import { busy, button, confirmBox, el, field, heading, select, stateText } from "./dom.js";
import { DURATIONS, centsToInput, formatDuration, formatPrice, parsePriceToCents } from "./format.js";
import { CATEGORY_LABELS, CURRENCY, label } from "./labels.js";

const DEFAULT_DURATION = 60;

export async function servicesView(ctx) {
  const list = el("ul", { className: "cards", attrs: { "aria-label": "Tus servicios" } });
  const state = el("div", { attrs: { "aria-live": "polite" } });
  const formArea = el("div");
  ctx.root.append(heading("Tus servicios"), formArea, el("h2", { text: "Publicados y desactivados" }), state, list);

  let services = [];

  async function load() {
    state.replaceChildren(stateText("Cargando tus servicios…", "loading"));
    try {
      ({ services } = await api.myServices());
      if (!ctx.live()) return;
      renderList();
    } catch (error) {
      if (!ctx.live()) return;
      ctx.fail(error, "services");
      const retry = button("Reintentar");
      retry.addEventListener("click", load);
      list.replaceChildren();
      state.replaceChildren(stateText("No pudimos cargar tus servicios.", "error"), retry);
    }
  }

  function renderList() {
    state.replaceChildren(services.length ? "" : stateText("Todavía no publicaste servicios. Usá el formulario de arriba.", "empty"));
    list.replaceChildren(...services.map(card));
  }

  function card(service) {
    const edit = button("Editar");
    const confirmArea = el("div");
    edit.addEventListener("click", () => {
      ctx.clear();
      renderForm(service);
    });
    const actions = [edit];
    if (service.active) {
      const off = button("Desactivar", "button-danger");
      off.addEventListener("click", () => {
        ctx.clear();
        confirmArea.replaceChildren(
          confirmBox({
            question: "¿Desactivamos este servicio? Dejará de aparecer en el catálogo y no se podrá volver a activar; las citas que ya tiene se mantienen.",
            confirmText: "Sí, desactivar",
            onConfirm: () => deactivate(service),
            returnFocus: off,
          }),
        );
      });
      actions.push(off);
    }
    return el("li", { className: "card service-card" }, [
      el("h3", { text: service.title }),
      el("p", { className: "meta" }, [
        el("span", { className: "tag", text: label(CATEGORY_LABELS, service.category) }),
        el("span", { text: formatDuration(service.durationMinutes) }),
        el("span", { className: service.active ? "tag tag-on" : "tag", text: service.active ? "Publicado" : "Desactivado" }),
      ]),
      el("p", { className: "price", text: formatPrice(service.priceFromCents, service.currency) }),
      service.description ? el("p", { className: "prose", text: service.description }) : null,
      el("div", { className: "row" }, actions),
      confirmArea,
    ]);
  }

  async function deactivate(service) {
    try {
      await api.deactivateService(service.id);
      if (!ctx.live()) return;
      await load();
      ctx.say(`Desactivaste «${service.title}».`);
      ctx.focusHeading();
    } catch (error) {
      if (!ctx.live()) return;
      ctx.fail(error, "services");
      if (error?.name === "ApiError" && error.code === "NOT_FOUND") await load();
    }
  }

  // One form, for a new service (service null) or for editing one.
  function renderForm(service) {
    const title = el("input", { attrs: { type: "text", name: "title", maxlength: "120", required: true } });
    const description = el("textarea", { attrs: { name: "description", maxlength: "2000", rows: "3" } });
    const category = select("category", [["", "Elegí una categoría"], ...Object.entries(CATEGORY_LABELS)], service?.category ?? "", { required: true });
    const price = el("input", { attrs: { type: "text", name: "price", inputmode: "decimal", maxlength: "13", autocomplete: "off" } });
    const duration = select(
      "duration",
      DURATIONS.map((m) => [String(m), formatDuration(m)]),
      String(service?.durationMinutes ?? DEFAULT_DURATION),
    );
    title.value = service?.title ?? "";
    description.value = service?.description ?? "";
    price.value = service ? centsToInput(service.priceFromCents) : "";

    const formTitle = el("h2", { text: service ? `Editar «${service.title}»` : "Nuevo servicio", attrs: { tabindex: "-1" } });
    const cancel = service ? button("Cancelar edición") : null;
    const form = el("form", { className: "form card", attrs: { novalidate: true } }, [
      formTitle,
      field("s-title", "Nombre del servicio", title),
      field("s-description", "Descripción (opcional)", description, "Hasta 2000 caracteres."),
      field("s-category", "Categoría", category),
      field("s-price", `Precio desde, en ${service?.currency ?? CURRENCY} (opcional)`, price, "Por ejemplo 25 o 25.50. Dejalo vacío para mostrar «A convenir»."),
      field("s-duration", "Duración", duration),
      el("div", { className: "row" }, [el("button", { className: "button button-primary", text: service ? "Guardar cambios" : "Publicar servicio", attrs: { type: "submit" } }), cancel]),
    ]);
    formArea.replaceChildren(form);
    if (service) formTitle.focus();
    cancel?.addEventListener("click", () => {
      ctx.clear();
      renderForm(null);
      ctx.focusHeading();
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      ctx.clear();
      const parsed = parsePriceToCents(price.value);
      const problems = [
        [title, title.value.trim() === "", "Escribí el nombre del servicio."],
        [category, category.value === "", "Elegí una categoría."],
        [price, !parsed.ok, parsed.reason === "range" ? "El precio es demasiado alto." : "Escribí el precio solo con números, por ejemplo 25 o 25.50."],
      ];
      for (const [control, bad] of problems) control.setAttribute("aria-invalid", String(bad));
      const first = problems.find(([, bad]) => bad);
      if (first) {
        ctx.warn(first[2]);
        first[0].focus();
        return;
      }
      const fields = {
        title: title.value.trim(),
        description: description.value.trim(),
        category: category.value,
        priceFromCents: parsed.cents,
        durationMinutes: Number(duration.value),
      };
      try {
        await busy(form, () => (service ? api.updateService(service.id, fields) : api.createService(fields)));
        if (!ctx.live()) return;
        renderForm(null);
        await load();
        ctx.say(service ? "Guardaste los cambios." : "Publicaste el servicio.");
        ctx.focusHeading();
      } catch (error) {
        if (!ctx.live()) return;
        ctx.fail(error, "services");
        if (error?.name === "ApiError" && error.code === "NOT_FOUND") {
          renderForm(null);
          await load();
        }
      }
    });
  }

  renderForm(null);
  await load();
}
