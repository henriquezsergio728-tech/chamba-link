import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { CODE_MESSAGES, CONTEXT_MESSAGES, GENERIC_MESSAGE, INVALID_CREDENTIALS_BY_CONTEXT, VIEW_CODES, messageFor } from "../public/app/messages.js";

const appDir = new URL("../public/app/", import.meta.url);
const read = (url) => readFileSync(url, "utf8");
const files = (ext) => readdirSync(appDir).filter((f) => f.endsWith(ext));
const htmlFiles = files(".html").map((f) => [f, read(new URL(f, appDir))]);
const jsFiles = files(".js").map((f) => [f, read(new URL(f, appDir))]);
const cssFiles = files(".css").map((f) => [f, read(new URL(f, appDir))]);
const nginx = read(new URL("../../deploy/nginx/chambalink.conf", import.meta.url));
const stripComments = (code) => code.replace(/\/\*[\s\S]*?\*\//g, "");

// Every API call the app makes, as written in api.js. The coverage test below checks this is every /v1 route.
const API_CALLS = [
  ["GET", "/v1/me"],
  ["POST", "/v1/auth/register"],
  ["POST", "/v1/auth/login"],
  ["POST", "/v1/auth/mfa/login"],
  ["POST", "/v1/auth/logout"],
  ["POST", "/v1/auth/mfa/enroll"],
  ["POST", "/v1/auth/mfa/enroll/verify"],
  ["POST", "/v1/auth/mfa/disable"],
  ["GET", "/v1/services"],
  ["GET", "/v1/providers/:id"],
  ["GET", "/v1/providers/:id/slots"],
  ["POST", "/v1/bookings"],
  ["GET", "/v1/bookings"],
  ["GET", "/v1/bookings/:id"],
  ["POST", "/v1/bookings/:id/confirm"],
  ["POST", "/v1/bookings/:id/decline"],
  ["POST", "/v1/bookings/:id/cancel"],
  ["POST", "/v1/bookings/:id/complete"],
  ["GET", "/v1/providers/me/profile"],
  ["PUT", "/v1/providers/me/profile"],
  ["GET", "/v1/providers/me/services"],
  ["POST", "/v1/providers/me/services"],
  ["PATCH", "/v1/providers/me/services/:id"],
  ["DELETE", "/v1/providers/me/services/:id"],
  ["GET", "/v1/providers/me/availability"],
  ["PUT", "/v1/providers/me/availability"],
  ["GET", "/v1/providers/me/time-off"],
  ["POST", "/v1/providers/me/time-off"],
  ["DELETE", "/v1/providers/me/time-off/:id"],
];

// /v1 routes the app does not call, each with the reason.
const NOT_CALLED = {
  "GET /v1/openapi.json": "the generated API description, for tooling; it is hidden from the document itself and no view needs it",
};

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function apiSources(dir = new URL("../../api/src/", import.meta.url)) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const url = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
    if (entry.isDirectory()) return apiSources(url);
    return entry.name.endsWith(".ts") ? [[url.pathname, read(url)]] : [];
  });
}
const api = apiSources();
const apiText = api.map(([, text]) => text).join("\n");

// The routes api/src declares under /v1: the plugins app.ts registers on the /v1 instance, and the routes it declares
// on that instance directly. A path built in a template literal from a loop variable is expanded over the loop's list.
function v1Routes() {
  const appTs = api.find(([path]) => path.endsWith("/api/src/app.ts"))[1];
  // The plugin is the last app.register( before the { prefix: "/v1" } option; its parameter is the /v1 instance.
  const end = appTs.indexOf('{ prefix: "/v1" }');
  assert.ok(end > 0, "no /v1 prefix in app.ts");
  const block = appTs.slice(appTs.lastIndexOf("app.register(", end), end);
  const instance = block.match(/async \((\w+)\) => \{/)?.[1];
  assert.ok(instance, "no /v1 plugin in app.ts");
  const declared = (text, receiver) => {
    const routes = [];
    for (const m of text.matchAll(new RegExp(`\\b${receiver}\\.(get|post|put|patch|delete)\\(\\s*(?:"([^"]+)"|\`([^\`]+)\`)`, "g"))) {
      const method = m[1].toUpperCase();
      if (m[2]) {
        routes.push(`${method} /v1${m[2]}`);
        continue;
      }
      const vars = [...m[3].matchAll(/\$\{(\w+)\}/g)].map((v) => v[1]);
      assert.equal(vars.length, 1, `cannot expand ${m[3]}`);
      const loop = text.match(new RegExp(`for \\(const ${vars[0]} of \\[([^\\]]+)\\]`));
      assert.ok(loop, `no loop over ${vars[0]} for ${m[3]}`);
      for (const [, value] of loop[1].matchAll(/"([^"]+)"/g)) routes.push(`${method} /v1${m[3].replace(`\${${vars[0]}}`, value)}`);
    }
    return routes;
  };
  const routes = declared(block, instance);
  const plugins = [...block.matchAll(new RegExp(`\\b${instance}\\.register\\((\\w+)\\)`, "g"))].map((m) => m[1]);
  assert.ok(plugins.length >= 4, "fewer route plugins than expected");
  for (const name of plugins) {
    const file = api.find(([, text]) => new RegExp(`export const ${name}\\b`).test(text));
    assert.ok(file, `no file exports ${name}`);
    const pluginParam = file[1].match(new RegExp(`export const ${name}[^=]*= async \\((\\w+)\\)`))[1];
    routes.push(...declared(file[1], pluginParam));
  }
  return routes;
}

test("the app has the expected files, and every file is linked or imported", () => {
  const expected = ["index.html", "app.js", "api.js", "router.js", "catalog.js", "provider-page.js", "booking-flow.js", "bookings.js", "provider-profile.js", "provider-services.js", "provider-availability.js", "provider-timeoff.js", "account.js", "security.js", "messages.js", "dom.js", "format.js", "rules.js", "labels.js"];
  for (const f of expected) assert.ok(existsSync(new URL(f, appDir)), `missing ${f}`);
  const html = htmlFiles.find(([f]) => f === "index.html")[1];
  for (const [f] of cssFiles) assert.ok(html.includes(`href="/app/${f}"`), `${f} is not linked`);
  const imported = new Set(["app.js", ...jsFiles.flatMap(([, js]) => [...js.matchAll(/from "\.\/([\w-]+\.js)"/g)].map((m) => m[1]))]);
  for (const [f] of jsFiles) assert.ok(imported.has(f), `${f} is not imported`);
});

test("no module is longer than about 300 lines", () => {
  for (const [f, text] of [...jsFiles, ...cssFiles]) assert.ok(text.split("\n").length <= 320, `${f} has ${text.split("\n").length} lines`);
});

for (const [name, html] of htmlFiles) {
  test(`${name} has no inline scripts, style attributes, style elements or event handler attributes`, () => {
    for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      assert.equal(body.trim(), "", "a <script> element has an inline body");
      assert.match(attrs, /\bsrc\s*=/, "a <script> element has no src");
    }
    assert.doesNotMatch(html, /<style\b/i);
    assert.doesNotMatch(html, /\sstyle\s*=/i);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
    assert.doesNotMatch(html, /javascript:/i);
    assert.doesNotMatch(html, /https?:\/\//i, "external resource");
  });

  test(`${name} labels every input`, () => {
    for (const [tag] of html.matchAll(/<input\b[^>]*>/gi)) {
      const id = tag.match(/\sid="([^"]+)"/)?.[1];
      const wrapped = /type="(radio|checkbox)"/.test(tag);
      assert.ok(wrapped || (id && html.includes(`for="${id}"`)), `input without a label: ${tag}`);
    }
  });
}

const BANNED = [
  ["innerHTML", /innerHTML/],
  ["outerHTML", /outerHTML/],
  ["insertAdjacentHTML", /insertAdjacentHTML/],
  ["document.write", /document\.write/],
  ["eval", /\beval\s*\(/],
  ["new Function", /new\s+Function/],
  ["string timers", /set(Timeout|Interval)\(\s*["'`]/],
  ["localStorage", /localStorage/],
  ["sessionStorage", /sessionStorage/],
  ["indexedDB", /indexedDB/],
  ["document.cookie", /document\.cookie/],
  ["window.confirm, alert or prompt", /\b(window\.)?(confirm|alert|prompt)\s*\(/],
  ["the server's detail", /\.detail\b/],
  ["javascript: URLs", /javascript:/i],
  ["inline handlers", /\.on(click|input|change|submit|load|error|focus|blur|key\w+|mouse\w+|pointer\w+)\s*=|setAttribute\(\s*["']on|\bon(click|input|change|submit|load|error|focus|blur|key\w+|mouse\w+|pointer\w+)\s*:/],
  ["inline styles", /\.style\b|setAttribute\(\s*["']style/],
  ["external URLs", /["'`]https?:\/\//],
];

for (const [name, js] of jsFiles) {
  test(`${name} uses no HTML parsing sinks, eval, web storage, cookies, dialogs, inline handlers or the server's detail`, () => {
    for (const [what, pattern] of BANNED) assert.doesNotMatch(js, pattern, `${name} uses ${what}`);
  });
}

test("only api.js has /v1 paths, each in a request(\"METHOD\", \"/v1/...\") call, and they are exactly API_CALLS", () => {
  for (const [name, js] of jsFiles) if (name !== "api.js") assert.ok(!js.includes("/v1"), `${name} contains /v1`);
  // Comments may name /v1; the code may not have a /v1 path anywhere else.
  const source = jsFiles.find(([f]) => f === "api.js")[1].replace(/^\s*\/\/.*$/gm, "");
  const calls = [...source.matchAll(/request\("(GET|POST|PUT|PATCH|DELETE)", "(\/v1\/[^"]*)"/g)].map((m) => `${m[1]} ${m[2]}`);
  assert.equal(source.match(/\/v1/g).length, calls.length, "a /v1 path outside a request(\"METHOD\", \"/v1/...\") call");
  assert.equal(new Set(calls).size, calls.length, "a call is written twice");
  assert.deepEqual(calls.sort(), API_CALLS.map(([m, p]) => `${m} ${p}`).sort());
});

test("every /v1 route in api/src has a caller in api.js, except the listed ones", () => {
  const routes = v1Routes();
  assert.ok(routes.length >= API_CALLS.length);
  for (const [route, reason] of Object.entries(NOT_CALLED)) {
    assert.ok(routes.includes(route), `${route} is excluded but is not a route`);
    assert.ok(reason.length > 0);
  }
  const expected = routes.filter((r) => !Object.hasOwn(NOT_CALLED, r)).sort();
  assert.deepEqual(API_CALLS.map(([m, p]) => `${m} ${p}`).sort(), expected);
});

// Codes the API sends: AppError codes, and the first argument of helpers declared with a `code` parameter.
function apiCodes() {
  const codes = new Set();
  for (const [, text] of api) {
    for (const m of text.matchAll(/\bcode: "([A-Z][A-Z0-9_]+)"/g)) codes.add(m[1]);
    for (const [, helper] of text.matchAll(/const (\w+) = \(code\b/g)) {
      for (const m of text.matchAll(new RegExp(`\\b${helper}\\(\\s*"([A-Z][A-Z0-9_]+)"`, "g"))) codes.add(m[1]);
    }
  }
  return codes;
}

test("every error code the JS compares, maps or lists is a code api/src sends", () => {
  const sent = apiCodes();
  assert.ok(sent.size >= 20, `only ${sent.size} codes found in api/src`);
  const compared = jsFiles.flatMap(([, js]) => [...js.matchAll(/code\s*===\s*"([A-Z][A-Z0-9_]*)"/g)].map((m) => m[1]));
  const inSets = jsFiles.flatMap(([, js]) => [...js.matchAll(/new Set\(\[([^\]]*)\]\)/g)].flatMap((m) => [...m[1].matchAll(/"([A-Z][A-Z0-9_]+)"/g)].map((x) => x[1])));
  const listed = [...Object.keys(CODE_MESSAGES), ...Object.values(CONTEXT_MESSAGES).flatMap(Object.keys), ...Object.values(VIEW_CODES).flat(), ...compared, ...inSets];
  for (const code of new Set(listed)) assert.ok(sent.has(code), `${code} is not a code api/src sends`);
});

test("every code api/src sends has a message, and every code a view can receive has one in its context", () => {
  for (const code of apiCodes()) assert.ok(Object.hasOwn(CODE_MESSAGES, code), `no message for ${code}`);
  const apiError = (code) => Object.assign(new Error(), { name: "ApiError", status: 409, code, retryAfterSeconds: null, fieldErrors: [] });
  for (const [context, codes] of Object.entries(VIEW_CODES)) {
    for (const code of codes) assert.notEqual(messageFor(apiError(code), context), GENERIC_MESSAGE, `${context}: ${code}`);
  }
  // Every context a view passes to messageFor or ctx.fail is one VIEW_CODES lists.
  const used = jsFiles.flatMap(([, js]) => [...js.matchAll(/(?:messageFor|fail)\([^,()]+,\s*"([\w-]+)"\)/g)].map((m) => m[1]));
  assert.ok(used.length >= 10);
  for (const context of used) assert.ok(Object.hasOwn(VIEW_CODES, context), `unknown context ${context}`);
  for (const context of Object.keys(CONTEXT_MESSAGES)) assert.ok(Object.hasOwn(VIEW_CODES, context), `CONTEXT_MESSAGES has ${context}`);
});

test("messages: context-specific text, RATE_LIMITED gives the wait, unknown codes are generic, the detail is never shown", () => {
  const apiError = (status, problem) => Object.assign(new Error(), { name: "ApiError", status, code: problem.code ?? null, retryAfterSeconds: problem.retryAfterSeconds ?? null, fieldErrors: problem.errors ?? [] });
  const invalid = apiError(401, { code: "INVALID_CREDENTIALS" });
  for (const [context, text] of Object.entries(INVALID_CREDENTIALS_BY_CONTEXT)) assert.equal(messageFor(invalid, context), text);
  assert.equal(new Set(Object.values(INVALID_CREDENTIALS_BY_CONTEXT)).size, 4);
  assert.notEqual(messageFor(apiError(404, { code: "NOT_FOUND" }), "booking"), messageFor(apiError(404, { code: "NOT_FOUND" }), "time-off"));
  assert.notEqual(messageFor(apiError(403, { code: "FORBIDDEN" }), "transition"), messageFor(apiError(403, { code: "FORBIDDEN" }), "book"));
  assert.match(messageFor(apiError(429, { code: "RATE_LIMITED", retryAfterSeconds: 120 }), "book"), /2 minutos/);
  assert.match(messageFor(apiError(429, { code: "RATE_LIMITED", retryAfterSeconds: 1 })), /1 segundo\b/);
  assert.equal(messageFor(apiError(409, { code: "SOMETHING_NEW" })), messageFor(apiError(500, {})));
  assert.match(messageFor(apiError(400, { errors: [{ path: "body/email", message: "x" }] })), /correo/);
  assert.match(messageFor(apiError(400, { errors: [{ path: "body/rules/3/end", message: "x" }] })), /hora de fin/);
  assert.match(messageFor(Object.assign(new Error(), { name: "NetworkError" })), /conectar/);
  const withDetail = Object.assign(apiError(409, { code: "SOMETHING_NEW" }), { detail: "SECRET DETAIL", message: "SECRET DETAIL" });
  assert.doesNotMatch(messageFor(withDetail), /SECRET/);
});

const cssCode = cssFiles.map(([f, text]) => [f, stripComments(text)]);

test("the stylesheets define no colors and read only semantic color tokens, and status tokens only as their pair", () => {
  for (const [f, code] of cssCode) {
    assert.doesNotMatch(code, /#[0-9a-f]{3,8}\b/i, f);
    assert.doesNotMatch(code, /\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/i, f);
    assert.doesNotMatch(code, /:\s*(white|black|red|green|blue|gray|grey|transparent\s+\w)\b/i, f);
    const vars = [...code.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]);
    for (const v of vars) assert.match(v, /^--(color|status|space|text|radius|touch|font|weight|leading|border)-/, `${f}: ${v}`);
    // A --status-* token appears only in a .status-<s> rule that sets exactly that status's background and text.
    for (const [, selector, body] of code.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const status = [...body.matchAll(/var\(--status-([a-z]+)-(bg|fg)\)/g)];
      if (status.length === 0) continue;
      const s = status[0][1];
      assert.equal(selector.trim(), `.status-${s}`, `${f}: status tokens in ${selector.trim()}`);
      assert.match(body, new RegExp(`background: var\\(--status-${s}-bg\\);`));
      assert.match(body, new RegExp(`color: var\\(--status-${s}-fg\\);`));
      assert.equal(status.length, 2);
    }
  }
  const all = cssCode.map(([, c]) => c).join("\n");
  for (const s of ["pending", "confirmed", "declined", "cancelled", "expired", "completed"]) assert.ok(all.includes(`.status-${s} {`), `no .status-${s}`);
});

test("interactive elements keep a touch target of at least --touch-min", () => {
  const all = cssCode.map(([, c]) => c).join("\n");
  const rule = (selector) => [...all.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel]) => sel.split(",").map((s) => s.trim()).includes(selector)).map(([, , body]) => body).join("\n");
  for (const selector of [".button", ".nav-link", ".tab", ".slot", ".check", "select", "textarea", 'input[type="text"]', 'input[type="search"]', 'input[type="tel"]', 'input[type="datetime-local"]']) {
    assert.match(rule(selector), /min-height: var\(--touch-min\);/, `${selector} has no min-height of --touch-min`);
  }
  for (const [, , value] of all.matchAll(/(min-height|height):\s*([^;]+);/g)) assert.doesNotMatch(value, /^\d+px$/, `fixed pixel height ${value}`);
});

test("chambalink.conf serves /app/ from web/public with the strict CSP, and redirects /app", () => {
  assert.match(nginx, /location = \/app \{\s*return 301 \/app\/;\s*\}/);
  const block = nginx.match(/location \/app\/ \{([\s\S]*?)\n    \}/);
  assert.ok(block, "no location /app/ block");
  assert.match(block[1], /root \/opt\/chambalink\/web\/public;/);
  assert.ok(block[1].includes(`add_header Content-Security-Policy "${CSP}" always;`));
  assert.match(block[1], /add_header X-Content-Type-Options nosniff always;/);
  assert.match(block[1], /add_header Referrer-Policy strict-origin-when-cross-origin always;/);
  assert.match(block[1], /add_header Cache-Control "no-cache" always;/);
  // No fallback to index.html for unknown paths under /app/, which is why the app routes with the hash.
  assert.match(block[1], /try_files \$uri \$uri\/ =404;/);
  // The page's assets come through the existing exact and regex locations.
  for (const [, html] of htmlFiles) {
    assert.ok(html.includes('href="/styles/tokens.css"'));
    for (const [, svg] of html.matchAll(/(?:src|href)="(\/brand\/[^"]+)"/g)) assert.match(svg, /^\/brand\/[a-z-]+\.svg$/);
  }
  assert.match(nginx, /location = \/styles\/tokens\.css \{/);
  assert.match(nginx, /location ~ \^\/brand\/\[a-z-\]\+\\\.svg\$ \{/);
});
