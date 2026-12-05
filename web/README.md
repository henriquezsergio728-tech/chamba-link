# web

Brand assets, design tokens, the static landing page and the account pages for the ChambaLink frontend. The account pages are plain HTML, CSS and ES modules with no dependencies and no build step. This directory is not part of the pnpm workspace (`pnpm-workspace.yaml` lists only `api`), so `pnpm -r test` and the CI `test` job do not run its tests.

| Path | Contents |
| --- | --- |
| `src/styles/tokens.css` | CSS custom properties in three layers: palette (`--cl-*`), semantic (`--color-*`), and domain (`--cat-*` category families, `--status-*` booking statuses). Light scheme only. |
| `src/brand/categories.ts` | Maps each value of `CATEGORIES` (`api/src/domain.ts`) to a family, a Spanish label and a Tabler Icons name; maps each `booking_status` value (`api/src/db/schema.ts`) to a label. |
| `src/brand/mark.svg` | Logo mark, olive and copper links, for light backgrounds. |
| `src/brand/mark-reversed.svg` | Logo mark, cream and maize links, for the Monte and Añil backgrounds. |
| `src/brand/icon.svg` | App icon and favicon source: the reversed mark on an Añil rounded square. |
| `public/index.html` | Landing page served at `/`. Static HTML, no scripts. |
| `public/landing.css` | Styles for the landing page. Uses only `--color-*`, `--cat-*` and `--status-*` tokens, no color values of its own. |
| `public/app/` | Account pages served at `/app/`: `index.html`, `app.css` and the ES modules `app.js`, `api.js`, `security.js`, `messages.js` and `dom.js`. See [Account pages](#account-pages). |
| `test/app.test.mjs` | Checks that the account pages have no inline scripts, style attributes or event handler attributes; that the JS uses no `innerHTML`-style sinks, `eval` or web storage; that every `/v1` call the JS makes is listed in the test and exists with its method in `api/src`; that every error code the JS maps appears in `api/src`; that `app.css` has no color values and no palette or domain tokens; and that `deploy/nginx/chambalink.conf` serves `/app/` with the CSP below. |
| `test/tokens.test.mjs` | Checks every pair in `test/pairs.mjs` against its WCAG 2.x contrast minimum, that Olivo and Cobre on Arena stay below 4.5:1, the reason `tokens.css` bars them as text there, and that every API category and booking status has a label and tokens. |

nginx serves `public/index.html` at `/`, `public/landing.css`, `src/styles/tokens.css`, the SVGs in `src/brand/` and the files in `public/app/` directly from the clone; see `deploy/nginx/chambalink.conf`.

## Account pages

`/app/` is one page with three views: sign in or create an account; the second step of a login with two-step verification; and the signed-in account, with the provider profile for provider accounts and a panel to turn two-step verification on or off.

| File | Contents |
| --- | --- |
| `public/app/index.html` | The markup of every view. Scripts and styles are external files only. |
| `public/app/app.css` | Styles. Uses only `--color-*` tokens and the scales from `tokens.css`, no color values of its own. |
| `public/app/app.js` | Entry module: views, tabs, sign-in, account creation, the second step, the signed-in view and the provider profile. It imports `api.js` (the calls to `/v1`), `security.js` (the two-step verification panel), `messages.js` (Spanish text for each API error code) and `dom.js` (helpers). |

- **Session.** The page holds no credentials. The API's `session` cookie is `HttpOnly` and `SameSite=Lax` ([ADR 0009](../docs/decisions/0009-accounts-and-sessions.md)), and every request is a `fetch` with `credentials: "same-origin"`. Nothing is written to `localStorage` or `sessionStorage`. The `mfaToken` of a login waiting for its second factor lives only in a module variable.
- **CSP.** nginx sends `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` on `/app/`, with `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` and `Cache-Control: no-cache`. The page therefore has no inline script or style, and builds every element with `createElement` and `textContent`.
- **Two-step verification status.** The API has no route that reports it without a side effect: `POST /v1/auth/mfa/enroll` starts an enrollment, and `enroll/verify` and `disable` count against a rate limit ([ADR 0019](../docs/decisions/0019-totp-mfa.md)). The panel shows it as active only after a sign-in through the second factor, an answer of `MFA_ALREADY_ENABLED`, or a completed activation; otherwise it offers to activate it.
- **No QR code.** The page shows the secret in groups of four characters with a copy button, and the `otpauth://` URI as a link. Drawing a QR code needs an encoder, which is a dependency or a large amount of code, and the page has neither.
- The secret and the recovery codes are written only into their own elements in the panel and removed from the page when the panel moves on, when the user signs out or when the session ends.

The fonts named in `tokens.css`, Archivo and Atkinson Hyperlegible, are not included; until they are, the font stacks fall back to system fonts.

## Test

The tests use the Node test runner and import `.ts` files through Node's type stripping, so they need no dependencies.

```sh
node --test web/test/*.test.mjs
```
