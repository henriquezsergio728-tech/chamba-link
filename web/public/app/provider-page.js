// #/provider/:id : a provider's public page, api.provider, with the active services and a "Reservar" link
// for each.

import { api } from "./api.js";
import { button, el, heading, stateText } from "./dom.js";
import { formatDuration, formatPrice, httpsUrl } from "./format.js";
import { CATEGORY_LABELS, DEPARTMENT_LABELS, label } from "./labels.js";
import { isUuid } from "./router.js";

export async function providerView(ctx) {
  const title = heading("Proveedor");
  const body = el("div", { className: "stack" }, [stateText("Cargando el perfil…", "loading")]);
  ctx.root.append(title, body);

  async function load() {
    try {
      const { provider } = await api.provider(ctx.params.id);
      if (!ctx.live()) return;
      title.textContent = provider.displayName;
      ctx.setTitle(provider.displayName);
      render(provider);
    } catch (error) {
      if (!ctx.live()) return;
      ctx.fail(error, "provider");
      const notFound = error?.name === "ApiError" && error.code === "NOT_FOUND";
      const retry = button("Reintentar");
      retry.addEventListener("click", () => {
        body.replaceChildren(stateText("Cargando el perfil…", "loading"));
        load();
      });
      body.replaceChildren(
        stateText(notFound ? "Este proveedor no existe o ya no está publicado." : "No pudimos cargar el perfil.", "error"),
        notFound ? el("a", { className: "button button-quiet", text: "Volver a los servicios", attrs: { href: "#/" } }) : retry,
      );
    }
  }

  function render(provider) {
    const place = [provider.municipality, label(DEPARTMENT_LABELS, provider.department)].filter(Boolean).join(", ");
    const whatsapp = httpsUrl(provider.whatsappLink);
    const about = el("div", { className: "card" }, [
      el("p", { className: "lead", text: provider.headline }),
      el("p", { className: "hint", text: place }),
      provider.bio ? el("p", { className: "prose", text: provider.bio }) : null,
      whatsapp ? el("a", { className: "button button-quiet", text: "Escribir por WhatsApp", attrs: { href: whatsapp, rel: "noopener noreferrer", target: "_blank" } }) : null,
    ]);

    const services = provider.services ?? [];
    const list = services.length
      ? el(
          "ul",
          { className: "cards", attrs: { "aria-label": "Servicios" } },
          services.map((service) =>
            el("li", { className: "card service-card" }, [
              el("h3", { text: service.title, attrs: { id: isUuid(service.id) ? `service-${service.id}` : null } }),
              el("p", { className: "meta" }, [
                el("span", { className: "tag", text: label(CATEGORY_LABELS, service.category) }),
                el("span", { text: formatDuration(service.durationMinutes) }),
              ]),
              el("p", { className: "price", text: formatPrice(service.priceFromCents, service.currency) }),
              service.description ? el("p", { className: "prose", text: service.description }) : null,
              isUuid(provider.id) && isUuid(service.id)
                ? el("a", { className: "button button-primary", text: "Reservar", attrs: { href: `#/book/${provider.id}/${service.id}`, "aria-describedby": `service-${service.id}` } })
                : null,
            ]),
          ),
        )
      : stateText("Este proveedor no tiene servicios publicados por ahora.", "empty");

    body.replaceChildren(about, el("h2", { text: "Servicios" }), list);
  }

  await load();
}
