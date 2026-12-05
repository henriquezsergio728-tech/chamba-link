import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { CODE_MESSAGES, INVALID_CREDENTIALS_BY_CONTEXT, messageFor } from "../public/app/messages.js";

const appDir = new URL("../public/app/", import.meta.url);
const read = (url) => readFileSync(url, "utf8");
const files = (ext) => readdirSync(appDir).filter((f) => f.endsWith(ext));
const htmlFiles = files(".html").map((f) => [f, read(new URL(f, appDir))]);
const jsFiles = files(".js").map((f) => [f, read(new URL(f, appDir))]);
const css = read(new URL("app.css", appDir));
const nginx = read(new URL("../../deploy/nginx/chambalink.conf", import.meta.url));

// Every API call the pages make. Each must exist in api/src with this method, under the /v1 prefix.
const API_CALLS = [
  ["GET", "/v1/me"],
  ["POST", "/v1/auth/register"],
  ["POST", "/v1/auth/login"],
  ["POST", "/v1/auth/mfa/login"],
  ["POST", "/v1/auth/logout"],
  ["POST", "/v1/auth/mfa/enroll"],
  ["POST", "/v1/auth/mfa/enroll/verify"],
  ["POST", "/v1/auth/mfa/disable"],
  ["GET", "/v1/providers/me/profile"],
];

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function apiSources(dir = new URL("../../api/src/", import.meta.url)) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const url = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
    if (entry.isDirectory()) return apiSources(url);
    return entry.name.endsWith(".ts") ? [[entry.name, read(url)]] : [];
  });
}
const api = apiSources();
const apiText = api.map(([, text]) => text).join("\n");
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("the app has the expected files", () => {
  assert.ok(htmlFiles.some(([f]) => f === "index.html"));
  assert.ok(jsFiles.some(([f]) => f === "app.js"));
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
  });

  test(`${name} labels every input`, () => {
    for (const [tag] of html.matchAll(/<input\b[^>]*>/gi)) {
      const id = tag.match(/\sid="([^"]+)"/)?.[1];
      const wrapped = /type="(radio|checkbox)"/.test(tag);
      assert.ok(wrapped || (id && html.includes(`for="${id}"`)), `input without a label: ${tag}`);
    }
  });
}

for (const [name, js] of jsFiles) {
  test(`${name} uses no HTML parsing sinks, eval or web storage`, () => {
    for (const banned of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "localStorage", "sessionStorage"]) {
      assert.ok(!js.includes(banned), `${name} contains ${banned}`);
    }
  });
}

test("every /v1 path in the JS is a listed call, and every call is made with its method", () => {
  const all = jsFiles.flatMap(([, js]) => js);
  const paths = new Set(all.flatMap((js) => [...js.matchAll(/["'`](\/v1\/[^"'`]*)["'`]/g)].map((m) => m[1])));
  const calls = new Set(all.flatMap((js) => [...js.matchAll(/["'](GET|POST|PUT|PATCH|DELETE)["']\s*,\s*["'](\/v1\/[^"']*)["']/g)].map((m) => `${m[1]} ${m[2]}`)));
  assert.deepEqual([...paths].sort(), [...new Set(API_CALLS.map(([, p]) => p))].sort());
  assert.deepEqual([...calls].sort(), API_CALLS.map(([m, p]) => `${m} ${p}`).sort());
});

test("api/src registers its routes under the /v1 prefix", () => {
  assert.match(apiText, /prefix:\s*"\/v1"/);
});

for (const [method, path] of API_CALLS) {
  test(`${method} ${path} is a route in api/src`, () => {
    const route = path.slice("/v1".length);
    const pattern = new RegExp(`\\.${method.toLowerCase()}\\(\\s*"${escape(route)}"`);
    assert.ok(api.some(([, text]) => pattern.test(text)), `no ${method.toLowerCase()}("${route}") in api/src`);
  });
}

test("every error code the JS maps or compares is a code string in api/src", () => {
  const compared = jsFiles.flatMap(([, js]) => [...js.matchAll(/(?:code\s*===\s*|isApiError\([^,]+,\s*)"([A-Z][A-Z0-9_]*)"/g)].map((m) => m[1]));
  const codes = new Set([...Object.keys(CODE_MESSAGES), ...compared]);
  assert.ok(codes.size >= 6);
  for (const code of codes) assert.ok(apiText.includes(`"${code}"`), `${code} does not appear in api/src`);
});

test("messages: each context has its own INVALID_CREDENTIALS text, RATE_LIMITED gives the wait, unknown codes are generic", () => {
  const apiError = (status, problem) => Object.assign(new Error(), { name: "ApiError", status, code: problem.code ?? null, retryAfterSeconds: problem.retryAfterSeconds ?? null, fieldErrors: problem.errors ?? [] });
  const invalid = apiError(401, { code: "INVALID_CREDENTIALS" });
  for (const [context, text] of Object.entries(INVALID_CREDENTIALS_BY_CONTEXT)) assert.equal(messageFor(invalid, context), text);
  assert.equal(new Set(Object.values(INVALID_CREDENTIALS_BY_CONTEXT)).size, 4);
  assert.match(messageFor(apiError(429, { code: "RATE_LIMITED", retryAfterSeconds: 120 })), /2 minutos/);
  assert.match(messageFor(apiError(429, { code: "RATE_LIMITED", retryAfterSeconds: 1 })), /1 segundo\b/);
  assert.equal(messageFor(apiError(409, { code: "SOMETHING_NEW" })), messageFor(apiError(500, {})));
  assert.match(messageFor(apiError(400, { errors: [{ path: "body/email", message: "x" }] })), /correo/);
  assert.match(messageFor(Object.assign(new Error(), { name: "NetworkError" })), /conectar/);
});

test("app.css defines no colors of its own and reads only semantic color tokens", () => {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(code, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(code, /\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i);
  const vars = [...code.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]);
  assert.ok(vars.some((v) => v.startsWith("--color-")));
  for (const v of vars) assert.doesNotMatch(v, /^--(cl|cat|status)-/, `${v} is not a semantic token`);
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
  // The page's assets come through the existing exact and regex locations.
  for (const [, html] of htmlFiles) {
    assert.ok(html.includes('href="/styles/tokens.css"'));
    for (const [, svg] of html.matchAll(/(?:src|href)="(\/brand\/[^"]+)"/g)) assert.match(svg, /^\/brand\/[a-z-]+\.svg$/);
  }
  assert.match(nginx, /location = \/styles\/tokens\.css \{/);
  assert.match(nginx, /location ~ \^\/brand\/\[a-z-\]\+\\\.svg\$ \{/);
});
