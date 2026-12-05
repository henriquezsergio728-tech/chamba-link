// Hash routes. nginx serves /app/ as static files with no fallback to index.html, so every view lives behind
// /app/#/... and the server only ever sees /app/. Pure functions: no DOM access, so the tests import this module.

// "#/bookings/abc?status=pending" -> { path: "/bookings/abc", segments: ["bookings", "abc"], query: { status: "pending" } }
export function parseHash(hash) {
  const raw = String(hash ?? "").replace(/^#/, "");
  const at = raw.indexOf("?");
  const pathPart = at === -1 ? raw : raw.slice(0, at);
  const queryPart = at === -1 ? "" : raw.slice(at + 1);
  const segments = pathPart
    .split("/")
    .filter((s) => s !== "")
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  const query = {};
  // The first value of each key wins. __proto__ is skipped: as a plain assignment it would not become a key.
  for (const [key, value] of new URLSearchParams(queryPart)) if (key !== "__proto__" && !Object.hasOwn(query, key)) query[key] = value;
  return { path: `/${segments.join("/")}`, segments, query };
}

// The first route whose pattern matches the path, with its :params, or null. Literal segments must match exactly, so
// "/provider/profile" listed before "/provider/:id" wins for that path.
export function matchRoute(routes, path) {
  const segments = path.split("/").filter((s) => s !== "");
  for (const route of routes) {
    const parts = route.pattern.split("/").filter((s) => s !== "");
    if (parts.length !== segments.length) continue;
    const params = {};
    let ok = true;
    for (const [i, part] of parts.entries()) {
      if (part.startsWith(":")) params[part.slice(1)] = segments[i];
      else if (part !== segments[i]) ok = false;
    }
    if (ok) return { route, params };
  }
  return null;
}

// "?a=1&b=x%20y" from an object; undefined, null and empty values are left out. "" when nothing is left.
export function buildQuery(values) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    params.append(key, String(value));
  }
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

// "#/bookings?status=pending" from a path and query values.
export const buildHash = (path, query) => `#${path}${buildQuery(query)}`;

// A path template's :params replaced by their percent-encoded values; a missing value throws.
export function fillPath(template, params = {}) {
  return template.replace(/:([A-Za-z]+)/g, (_, name) => {
    const value = params[name];
    if (value === undefined || value === null || value === "") throw new Error(`missing path parameter ${name}`);
    return encodeURIComponent(String(value));
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value) => typeof value === "string" && UUID.test(value);
