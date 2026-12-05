// #/provider/profile (provider accounts): api.providerProfile and api.saveProviderProfile. A 404 PROFILE_NOT_FOUND means the
// profile does not exist yet, so the same form creates it.

import { api } from "./api.js";
import { busy, button, el, facts, field, heading, select, stateText } from "./dom.js";
import { E164, formatWallClock, normalizePhone } from "./format.js";
import { DEPARTMENT_LABELS } from "./labels.js";
import { isUuid } from "./router.js";

export async function profileView(ctx) {
  const title = heading("Tu perfil de proveedor");
  const body = el("div", { className: "stack" }, [stateText("Cargando tu perfil…", "loading")]);
  ctx.root.append(title, body);

  async function load() {
    try {
      const { profile } = await api.providerProfile();
      if (!ctx.live()) return;
      render(profile);
    } catch (error) {
      if (!ctx.live()) return;
      if (error?.name === "ApiError" && error.code === "PROFILE_NOT_FOUND") {
        title.textContent = "Creá tu perfil de proveedor";
        ctx.setTitle("Creá tu perfil de proveedor");
        render(null);
        return;
      }
      ctx.fail(error, "profile");
      const retry = button("Reintentar");
      retry.addEventListener("click", () => {
        body.replaceChildren(stateText("Cargando tu perfil…", "loading"));
        load();
      });
      body.replaceChildren(stateText("No pudimos cargar tu perfil.", "error"), retry);
    }
  }

  function render(profile) {
    const headline = el("input", { attrs: { type: "text", name: "headline", maxlength: "120", required: true } });
    const bio = el("textarea", { attrs: { name: "bio", maxlength: "2000", rows: "5" } });
    const department = select("department", [["", "Elegí un departamento"], ...Object.entries(DEPARTMENT_LABELS)], profile?.department ?? "", { required: true });
    const municipality = el("input", { attrs: { type: "text", name: "municipality", maxlength: "80", required: true, autocomplete: "address-level2" } });
    const whatsapp = el("input", { attrs: { type: "tel", name: "whatsapp", maxlength: "24", autocomplete: "tel", inputmode: "tel" } });
    headline.value = profile?.headline ?? "";
    bio.value = profile?.bio ?? "";
    municipality.value = profile?.municipality ?? "";
    whatsapp.value = profile?.whatsappE164 ?? "";

    const form = el("form", { className: "form card", attrs: { novalidate: true } }, [
      field("p-headline", "Titular", headline, "Una línea sobre lo que hacés, hasta 120 caracteres."),
      field("p-bio", "Descripción", bio, "Opcional, hasta 2000 caracteres."),
      field("p-department", "Departamento", department),
      field("p-municipality", "Municipio", municipality),
      field("p-whatsapp", "WhatsApp (opcional)", whatsapp, "Con + y el código de país, por ejemplo +503 seguido de los 8 dígitos. Los clientes lo usan para escribirte."),
      el("button", { className: "button button-primary", text: profile ? "Guardar cambios" : "Crear perfil", attrs: { type: "submit" } }),
    ]);

    const info = profile
      ? el("div", { className: "card" }, [
          facts([
            ["Nombre que ven los clientes", profile.displayName],
            ["Última actualización", formatWallClock(profile.updatedAt)],
          ]),
          isUuid(profile.accountId) ? el("a", { className: "button button-quiet", text: "Ver tu página pública", attrs: { href: `#/provider/${profile.accountId}` } }) : null,
        ])
      : el("p", { text: "Antes de publicar servicios y horarios, contá quién sos y dónde trabajás." });
    body.replaceChildren(info, form);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      ctx.clear();
      const phone = normalizePhone(whatsapp.value);
      const problems = [
        [headline, headline.value.trim() === "", "Escribí un titular."],
        [department, department.value === "", "Elegí un departamento."],
        [municipality, municipality.value.trim() === "", "Escribí tu municipio."],
        [whatsapp, phone !== "" && !E164.test(phone), "El número de WhatsApp tiene que empezar con + y el código de país, sin letras."],
      ];
      for (const [control, bad] of problems) control.setAttribute("aria-invalid", String(bad));
      const first = problems.find(([, bad]) => bad);
      if (first) {
        ctx.warn(first[2]);
        first[0].focus();
        return;
      }
      const fields = {
        headline: headline.value.trim(),
        bio: bio.value.trim(),
        department: department.value,
        municipality: municipality.value.trim(),
        whatsappE164: phone === "" ? null : phone,
      };
      try {
        const { profile: saved } = await busy(form, () => api.saveProviderProfile(fields));
        if (!ctx.live()) return;
        title.textContent = "Tu perfil de proveedor";
        ctx.setTitle("Tu perfil de proveedor");
        render(saved);
        ctx.say(profile ? "Guardaste tu perfil." : "Creaste tu perfil. Ya podés publicar servicios.");
        title.focus();
      } catch (error) {
        if (ctx.live()) ctx.fail(error, "profile");
      }
    });
  }

  await load();
}
