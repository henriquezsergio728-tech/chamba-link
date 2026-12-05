# web

Brand assets, design tokens, the static landing page and the client app for the ChambaLink frontend. The client app is plain HTML, CSS and ES modules with no dependencies and no build step. This directory is not part of the pnpm workspace (`pnpm-workspace.yaml` lists only `api`), so `pnpm -r test` and the CI `test` job do not run its tests.

| Path | Contents |
| --- | --- |
| `src/styles/tokens.css` | CSS custom properties in three layers: palette (`--cl-*`), semantic (`--color-*`), and domain (`--cat-*` category families, `--status-*` booking statuses). Light scheme only. |
| `src/brand/categories.ts` | Maps each value of `CATEGORIES` (`api/src/domain.ts`) to a family, a Spanish label and a Tabler Icons name; maps each `booking_status` value (`api/src/db/schema.ts`) to a label. |
| `src/brand/mark.svg` | Logo mark, olive and copper links, for light backgrounds. |
| `src/brand/mark-reversed.svg` | Logo mark, cream and maize links, for the Monte and Añil backgrounds. |
| `src/brand/icon.svg` | App icon and favicon source: the reversed mark on an Añil rounded square. |
| `public/index.html` | Landing page served at `/`. Static HTML, no scripts. |
| `public/landing.css` | Styles for the landing page. Uses only tokens from `styles/tokens.css` (`--color-*`, `--cat-*`, spacing, radius and type), no color values of its own. |
| `public/app/` | The client app served at `/app/`. See [Client app](#client-app). |
| `test/app.test.mjs` | Checks the client app's files against the API and the CSP; see [Test](#test). |
| `test/app-logic.test.mjs` | Unit tests for the app's pure modules: prices, slot grouping, availability checks, hash routes, query strings, booking actions and timezone conversion. |
| `test/tokens.test.mjs` | Checks every pair in `test/pairs.mjs` against its WCAG 2.x contrast minimum, that Olivo and Cobre on Arena stay below 4.5:1, the reason `tokens.css` bars them as text there, and that every API category and booking status has a label and tokens. |

nginx serves `public/index.html` at `/`, `public/landing.css`, `src/styles/tokens.css`, the SVGs in `src/brand/` and the files in `public/app/` directly from the clone; see `deploy/nginx/chambalink.conf`.

## Client app

`/app/` is one HTML page. Every view is a hash route (`/app/#/...`), because nginx serves `/app/` as static files with no fallback to `index.html` for other paths. The app calls every `/v1` route of the API except `GET /v1/openapi.json`, and no other origin.

| Route | View | Who | API calls |
| --- | --- | --- | --- |
| `#/` | `catalog.js`: services, filtered by category, department and title text (`?category=&department=&q=` in the hash), 20 at a time with "Cargar más" | anyone | `GET /v1/services` |
| `#/provider/:id` | `provider-page.js`: a provider's headline, bio, location, WhatsApp link and active services, each with "Reservar" | anyone | `GET /v1/providers/:id` |
| `#/book/:providerId/:serviceId` | `booking-flow.js`: free slots grouped by day, 14 days at a time up to 60 days ahead, an optional note of up to 500 characters, then the reference, status and WhatsApp link | client accounts | `GET /v1/providers/:id`, `GET /v1/providers/:id/slots`, `POST /v1/bookings` |
| `#/bookings` | `bookings.js`: the account's bookings as client or provider, filtered by status (`?status=`), with "Cargar más" | any account | `GET /v1/bookings` |
| `#/bookings/:id` | `bookings.js`: one booking with the actions its party may take; decline and cancel ask for confirmation in the page | any account | `GET /v1/bookings/:id`, `POST /v1/bookings/:id/confirm`, `decline`, `cancel`, `complete` |
| `#/provider/profile` | `provider-profile.js`: the provider profile; creates it when the API answers `PROFILE_NOT_FOUND` | provider accounts | `GET`, `PUT /v1/providers/me/profile` |
| `#/provider/services` | `provider-services.js`: the provider's services, a form to add or edit one, and deactivation with confirmation | provider accounts | `GET`, `POST /v1/providers/me/services`, `PATCH`, `DELETE /v1/providers/me/services/:id` |
| `#/provider/availability` | `provider-availability.js`: weekly hours per weekday on the half-hour, saved all at once | provider accounts | `GET`, `PUT /v1/providers/me/availability` |
| `#/provider/time-off` | `provider-timeoff.js`: upcoming time off, a form to add it and deletion with confirmation | provider accounts | `GET /v1/providers/me/availability` (for the timezone), `GET`, `POST /v1/providers/me/time-off`, `DELETE /v1/providers/me/time-off/:id` |
| `#/signin` | `account.js` with the markup in `index.html`: sign in, create an account, and the second step of a login with two-step verification | signed out | `POST /v1/auth/login`, `/v1/auth/register`, `/v1/auth/mfa/login` |
| `#/account` | `account.js` and `security.js`: the account's data and the two-step verification panel | any account | `POST /v1/auth/mfa/enroll`, `/v1/auth/mfa/enroll/verify`, `/v1/auth/mfa/disable` |

`app.js` is the entry module and the shell: it calls `GET /v1/me` once at start, draws the navigation for the account's role, with "Salir" (`POST /v1/auth/logout`) for signed-in accounts, and renders the route. A route for accounts sends a signed-out visitor to `#/signin` and back to that route after signing in; the route is kept in a module variable. A route for the other role shows a message instead of the view. Any `UNAUTHENTICATED` answer ends the session in the page the same way. After every route change, focus moves to the view's heading.

| File | Contents |
| --- | --- |
| `index.html` | The shell, the message regions and the markup of the sign-in, second-step and account views. Scripts and styles are external files only. |
| `app.css`, `controls.css`, `account.css`, `views.css` | Styles: the shell; cards, form controls and buttons; the account views; the other views. |
| `api.js` | The only module with `/v1` paths. Each call is `request("METHOD", "/v1/...")` with a literal path template such as `/v1/bookings/:id`, whose parameters are filled in with `encodeURIComponent`. |
| `router.js` | Hash parsing, route matching, query strings and path templates. |
| `messages.js` | Spanish text for each API error code, with text per view where a code means something different there, and the codes each view can receive. |
| `format.js`, `rules.js`, `labels.js` | Prices, dates and links; the API's rules mirrored for checks before sending; Spanish labels for categories, departments, statuses and weekdays. No DOM access. |
| `dom.js` | Element builders, the message regions, `busy()` and the in-page confirmation. |

- **Session.** The page holds no credentials. The API's `session` cookie is `HttpOnly` and `SameSite=Lax` ([ADR 0009](../docs/decisions/0009-accounts-and-sessions.md)), and every request is a `fetch` with `credentials: "same-origin"`. Nothing is written to `localStorage`, `sessionStorage` or `document.cookie`. The account, the route to return to and the `mfaToken` of a login waiting for its second factor live only in module variables.
- **CSP.** nginx sends `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` on `/app/`, with `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` and `Cache-Control: no-cache`. The page therefore has no inline script, style or event handler attribute, and builds every element with `createElement`, `textContent` and `setAttribute`. Links built from API data use ids that match the UUID format, or URLs that parse as `https:`; WhatsApp links open with `rel="noopener noreferrer"`.
- **Errors.** Each view shows the Spanish message for the code it received, from `messages.js`, in one alert region; `RATE_LIMITED` adds the wait from `retryAfterSeconds`. The `detail` of an API problem is not kept by `api.js` and is never shown. Every form and action button is disabled while its request runs.
- **Prices.** A price is typed in currency units and converted to cents from its digits with integer arithmetic. Responses carry the currency, `USD` (`CURRENCY` in `api/src/domain.ts`).
- **Times.** Slots are grouped by day and shown with `Intl.DateTimeFormat` in the timezone the slots response names. Booking responses name no timezone, so booking times are shown with the wall-clock time and offset the API sends. Time off is typed in `datetime-local` fields and converted with the timezone from `GET /v1/providers/me/availability`, whatever the browser's timezone is.
- **Service deactivation.** `DELETE /v1/providers/me/services/:id` sets a service inactive, and no route sets it active again, so the services view offers only "Desactivar".
- **Labels.** `labels.js` copies the category and status labels of `src/brand/categories.ts` and the department slugs of `api/src/domain.ts`, because the browser cannot import `.ts` without a build step. `test/app-logic.test.mjs` checks that the copies match.
- **Two-step verification status.** The API has no route that reports it without a side effect: `POST /v1/auth/mfa/enroll` starts an enrollment, and `enroll/verify` and `disable` count against a rate limit ([ADR 0019](../docs/decisions/0019-totp-mfa.md)). The panel shows it as active only after a sign-in through the second factor, an answer of `MFA_ALREADY_ENABLED`, or a completed activation; otherwise it offers to activate it.
- **No QR code.** The panel shows the secret in groups of four characters with a copy button, and the `otpauth://` URI as a link. Drawing a QR code needs an encoder, which is a dependency or a large amount of code, and the page has neither.
- The secret and the recovery codes are written only into their own elements in the panel and removed from the page when the panel moves on, when the user signs out or when the session ends.

The fonts named in `tokens.css`, Archivo and Atkinson Hyperlegible, are not included; until they are, the font stacks fall back to system fonts.

## Test

The tests use the Node test runner and import `.ts` files through Node's type stripping, so they need no dependencies. From the repository root:

```sh
node --test web/test/*.test.mjs
```

`test/app.test.mjs` checks, without a browser:

- the HTML has no inline script, style or event handler attributes, and labels every input;
- the JS has no `innerHTML`-style sink, `eval`, `new Function`, web storage, `document.cookie`, `window.confirm`, inline handler, inline style, external URL or use of the problem's `detail`;
- `api.js` is the only file with `/v1`, and its `request("METHOD", "/v1/...")` calls are exactly the list in the test;
- every `/v1` route declared in `api/src` has a caller in `api.js`, except `GET /v1/openapi.json`, which is listed with its reason;
- every error code the JS names is one `api/src` sends, every code `api/src` sends has a message, and every code a view can receive has a message in that view's context;
- the stylesheets have no color values, read only `--color-*` tokens and each `--status-<status>-bg/-fg` pair in its own `.status-<status>` rule, and give buttons, links in the navigation, slots and form controls a `min-height` of `--touch-min`;
- `deploy/nginx/chambalink.conf` serves `/app/` with the CSP above and no fallback to `index.html`.

The views themselves, which need a DOM, are not exercised by any test.
