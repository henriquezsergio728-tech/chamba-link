# Architecture

This document describes the components that exist and are deployed today.

## Components

```mermaid
flowchart LR
    dev[Developer] -->|pull request| gh[GitHub repository]
    gh -->|pull_request / push to main| actions[GitHub Actions]
    actions --> test[test job]
    test --> image[image job]
    image -->|push to main only| ghcr[GHCR: chamba-link-api]
    ghcr -->|docker compose pull| apphost
    client[Client] -->|HTTPS, IPv4 or IPv6| cf[Cloudflare proxy]
    cf -->|HTTPS :443, IPv4| nlb[Network load balancer, TCP :443 passthrough]
    nlb -->|both application nodes, 5-tuple hash| nginx
    subgraph apphost[Two application nodes, arm64, each with]
        nginx[nginx :80 / :443] --> api[api container :3000]
        nginx --> files[Landing page and client app in the clone]
    end
    subgraph dbhost[Database host, x86_64]
        db[(Postgres container :5432)]
    end
    api -->|TCP 5432, private network| db
    db -->|ops/backup.sh every 6 h| bucket[(Object Storage bucket)]
```

| Component | Source | Notes |
| --- | --- | --- |
| API | `api/src/`, `Dockerfile` | Fastify on Node 24. Serves `GET /healthz`, `GET /v1/openapi.json`, the account and session routes, the provider and catalog routes, and the booking routes. See [API conventions](#api-conventions), [Accounts and sessions](#accounts-and-sessions), [Providers and catalog](#providers-and-catalog) and [Bookings](#bookings). |
| Migrator | `api/src/migrate.ts` | Ships in the API image as `dist/migrate.js`. In production it runs as the `migrate` service in `deploy/app/migrate.yaml`, connected as the table owner; the API connects as `chambalink_app`. See [ADR 0013](decisions/0013-least-privilege-database-role.md). |
| Database | `deploy/db/compose.yaml` in production, `compose.yaml` locally | `postgres:16` pinned to a digest, with the named volume `pgdata`. In production, started with `max_connections=50`, `shared_buffers=128MB` and `effective_cache_size=384MB`. |
| Edge proxy | Cloudflare (Free plan) | DNS for `chambalink.stream`; proxies the apex and `www`. Configured in the Cloudflare dashboard, not in the repo. |
| Load balancer | OCI network load balancer | TCP 443 passthrough to nginx on both application nodes. Configured in OCI, not in the repo. See [ADR 0017](decisions/0017-network-load-balancer.md). |
| Reverse proxy | `deploy/nginx/chambalink.conf`, `deploy/nginx/cloudflare-real-ip.conf` | nginx installed on the host, not in a container. Terminates TLS and serves the landing page and the client app under `/app/` from `web/`. |
| CI pipeline | `.github/workflows/ci.yml` | Jobs `test` and `image`. See [CI/CD](ci-cd.md). |
| Registry | `ghcr.io/henriquezsergio728-tech/chamba-link-api` | Public, `linux/arm64` only. |

Production is three hosts: the original application host and the second application node, both behind the network load balancer, and the database host. The original application host and the second application node, each an arm64 VM.Standard.A1.Flex, run nginx on the host and only the `api` container, from `compose.prod.yaml` with `deploy/app/compose.yaml`, with `DATABASE_URL` pointing at the database host. The database host, an x86_64 VM.Standard.E2.1.Micro, runs `deploy/db/compose.yaml`, which runs only Postgres and publishes 5432 on the host's private address (`DB_BIND_ADDR`). The domain `chambalink.stream` is registered at Cloudflare Registrar, with DNS hosted on Cloudflare. See [Deployment](deployment.md#hosts) and [ADR 0012](decisions/0012-dedicated-database-host.md).

`compose.yaml` with `compose.prod.yaml` also runs `db` and `api` together on one host, where the API reaches Postgres at `db:5432`. Production does not use that combination.

## Request path

1. A client resolves `chambalink.stream` or `www.chambalink.stream` to Cloudflare addresses. `www` is a CNAME to the apex, and both records are proxied.
2. Cloudflare terminates the client's TLS connection. With Always Use HTTPS on, Cloudflare answers plain HTTP requests with a `301` redirect to HTTPS.
3. Cloudflare connects to the network load balancer on port 443 over IPv4. The load balancer passes the TCP connection through to nginx on one of the two application nodes, chosen by a hash of the 5-tuple. It does not terminate TLS or add a proxy protocol header, and it preserves the source address, so nginx sees the Cloudflare edge address. Cloudflare validates the origin certificate that nginx presents (SSL/TLS mode Full (strict)). See [ADR 0017](decisions/0017-network-load-balancer.md).
4. nginx terminates TLS with a Cloudflare Origin CA certificate. For peers in Cloudflare's published ranges it replaces `$remote_addr` with the `CF-Connecting-IP` header (`deploy/nginx/cloudflare-real-ip.conf`).
5. For `/`, `/landing.css`, `/styles/tokens.css` and `/brand/*.svg`, nginx serves files from `web/` in the clone, and for paths under `/app/` it serves the client app from `web/public/app/` in the clone; it answers `/app` with a `301` redirect to `/app/`. See [nginx](#nginx). It proxies every other request to the upstream `chambalink_api`, `127.0.0.1:3000`, over HTTP/1.1, reusing an idle connection from the keepalive cache when one is available, with the `Host`, `X-Real-IP`, `X-Forwarded-For` and `X-Forwarded-Proto` headers set and an empty `Connection` header.
6. Docker forwards `127.0.0.1:3000` to port 3000 of the `api` container, where Fastify listens on `0.0.0.0`. Fastify takes `request.ip` from `X-Forwarded-For` because its peer is in a loopback or private range (`trustProxy: "loopback,uniquelocal"`).
7. For the account, session, provider, catalog and booking routes, the API queries Postgres over the private network at the database host's private address, port 5432, as set in `DATABASE_URL`. The connection is not encrypted with TLS.

The API and the migrator reach Postgres through `DATABASE_URL`. The API creates a `pg` connection pool at startup that opens connections only when a query runs. The account, session, provider, catalog and booking routes query Postgres; `GET /healthz` and `GET /v1/openapi.json` do not.

The application host has no IPv6 address. Cloudflare serves clients over IPv4 and IPv6 and reaches the origin over IPv4.

## nginx

`deploy/nginx/chambalink.conf` holds an `upstream` block, `chambalink_api` with `server 127.0.0.1:3000`, `keepalive 64` and `keepalive_timeout 30s`, and one server block:

- `listen 80 default_server` and `listen 443 ssl http2`, each for IPv4 and IPv6.
- `server_name chambalink.stream www.chambalink.stream`. `www` is not redirected to the apex.
- `ssl_certificate /etc/ssl/chambalink/origin.pem`, `ssl_certificate_key /etc/ssl/chambalink/origin.key`, `ssl_protocols TLSv1.2 TLSv1.3`.
- `location = /`, which serves `/opt/chambalink/web/public/index.html` with a `Content-Security-Policy` that allows only same-origin styles and images, `X-Content-Type-Options nosniff` and `Referrer-Policy strict-origin-when-cross-origin`.
- `location = /landing.css` from `/opt/chambalink/web/public`, and `location = /styles/tokens.css` and `location ~ ^/brand/[a-z-]+\.svg$` from `/opt/chambalink/web/src`. Other files under `web/src/brand/` are not served.
- `location = /app`, which answers `301` with `Location` `/app/`.
- `location /app/`, which serves files from `/opt/chambalink/web/public`, so only files under `web/public/app/` in the clone, with `index index.html` and `try_files $uri $uri/ =404`. It adds, on every response including errors, `Content-Security-Policy "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"`, `X-Content-Type-Options nosniff`, `Referrer-Policy strict-origin-when-cross-origin` and `Cache-Control "no-cache"`. The app loads `/styles/tokens.css` and `/brand/*.svg` through the locations above and calls the API at `/v1` on the same origin, through `location /`. With no fallback to `index.html` for other paths, every view of the app is a hash route, such as `/app/#/bookings`, and the server only receives `/app/`. The views are listed in [`web/README.md`](../web/README.md#client-app).
- `location /` for every other path, which proxies to `http://chambalink_api` with `proxy_http_version 1.1` and `proxy_set_header Connection ""`, so that connections to the API are reused. See [Deployment](deployment.md#upstream-keepalive) and [ADR 0015](decisions/0015-nginx-connection-reuse-and-limits.md).

Port 80 is the `default_server`, so it answers plain HTTP for any `Host`. The host firewall blocks port 80 from outside the application host, so it is reachable on loopback only. Port 443 has no other server block, so nginx uses this one for every TLS connection on it.

After the `upstream` block, the file includes `/opt/chambalink/deploy/nginx/cloudflare-real-ip.conf`, an absolute path into the clone. That file lists Cloudflare's IPv4 and IPv6 ranges as `set_real_ip_from` entries and sets `real_ip_header CF-Connecting-IP`. See [Deployment](deployment.md#cloudflare-real-ip-ranges) for how it is regenerated.

## Trust boundaries

| Boundary | What is trusted | Mechanism |
| --- | --- | --- |
| Client to Cloudflare | Cloudflare's edge certificate | Managed by Cloudflare |
| Network to origin | TCP 443 from Cloudflare's IPv4 ranges, plus the load balancer's private address for probes only; client traffic keeps its Cloudflare source address; port 80 not reachable from outside | Host iptables `INPUT` rules on the application host; `ops/node/bootstrap.sh` builds them on a provisioned node. See [Deployment](deployment.md#firewall). |
| Cloudflare to nginx | The origin presents a certificate signed by Cloudflare Origin CA | SSL/TLS mode Full (strict) |
| nginx visitor address | `CF-Connecting-IP`, only when the peer is in Cloudflare's ranges | `ngx_http_realip_module` with `cloudflare-real-ip.conf` |
| Fastify client address | `X-Forwarded-For`, only when the peer is loopback or private | `trustProxy: "loopback,uniquelocal"` in `api/src/app.ts` |
| Host to containers | Port `3000` bound to `127.0.0.1` on the application host | `compose.prod.yaml` |
| Application host to Postgres | TCP 5432 only from the `app-nodes` network security group, on the database host's private address, with the Postgres password; not TLS-encrypted | `DB_BIND_ADDR` in `deploy/db/compose.yaml`; network security groups in OCI, not in the repo. See [Deployment](deployment.md#private-network-access). |

The host firewall on each application node accepts new TCP connections on 443 from the 15 Cloudflare IPv4 ranges copied on 2026-10-22, plus the load balancer's private address for probes only, and rejects them on 80 from outside the node. Client traffic keeps its Cloudflare source address through the load balancer, so it matches the Cloudflare range rules. The network security group allows 443 from anywhere to the load balancer, so the host firewall is what refuses other clients. It accepts port 22 from any address. A connection to 443 on the application host itself receives a certificate that only Cloudflare trusts.

## Network exposure

| Host | Port | Bound to | Process |
| --- | --- | --- | --- |
| Load balancer | 443 | the network load balancer; the network security group allows any source | TCP passthrough to nginx on both application nodes |
| Application | 22 | not defined in the repo | SSH; the host firewall accepts it from any address |
| Application | 80 | all interfaces (IPv4 and IPv6); reachable on loopback only | nginx on the host, plain HTTP |
| Application | 443 | all interfaces (IPv4 and IPv6); reachable from outside from Cloudflare's IPv4 ranges, plus the load balancer's private address for probes only | nginx on the host, TLS |
| Application | 3000 | `127.0.0.1` | `api` container (`compose.prod.yaml`) |
| Database | 5432 | the host's private address (`DB_BIND_ADDR`); reachable only from the `app-nodes` network security group | `db` container (`deploy/db/compose.yaml`) |

Docker-published ports bypass the host's iptables `INPUT` rules. The `api` container therefore publishes on loopback only, and 5432 is gated by the bind address, the network security groups and the Postgres password. The subnet's security list has no rule for 5432.

## Backups

A systemd timer on the database host runs `ops/backup.sh` as root every six hours; the application host has no backup timer. The script dumps the database with `pg_dump -Fc` through `docker compose exec -T db`, checks the archive with `pg_restore --list`, and uploads it with the OCI CLI, authenticated as the database host's instance principal, to a private, versioned Object Storage bucket, then compares the stored object's size with the dump's. Restores are manual; see [Restoring from a backup](deployment.md#restoring-from-a-backup). See [Deployment](deployment.md#backups) and [ADR 0011](decisions/0011-database-backups.md).

## Health checks

| Service | Check | Defined in |
| --- | --- | --- |
| `api` | `fetch('http://127.0.0.1:3000/healthz')` inside the container, every 10 s | `Dockerfile` |
| `db` | `pg_isready -U $POSTGRES_USER -d $POSTGRES_DB`, every 5 s | `compose.yaml`, `deploy/db/compose.yaml` |

The `api` health check does not check database connectivity. In production, `api` and `db` run on different hosts, and `deploy/app/compose.yaml` removes the `depends_on` on `db`, so `api` starts without waiting for the database.

## API conventions

Recorded in [ADR 0008](decisions/0008-api-conventions.md):

- Error responses are RFC 9457 `application/problem+json`. Errors other than `AppError` 4xx, validation errors and Fastify's own 4xx errors return a generic `500`; the error is logged with the request id, not returned. Database errors are logged without the query or its parameters.
- Every response carries `x-request-id`: the incoming value if it matches `^[A-Za-z0-9._-]{8,64}$`, otherwise a generated UUID.
- `@fastify/helmet` sets security headers without `Strict-Transport-Security` and `Content-Security-Policy`.
- `GET /v1/openapi.json` returns the OpenAPI document generated from route schemas. Application routes use the `/v1` prefix; `/healthz` stays at the root.
- On `SIGTERM` or `SIGINT` the server closes the app and the Postgres pool and exits `0`, or exits `1` if closing takes more than 8 s.

## Accounts and sessions

Recorded in [ADR 0009](decisions/0009-accounts-and-sessions.md). The routes are in `api/src/auth/routes.ts` and appear in the OpenAPI document:

| Route | Session required | Success |
| --- | --- | --- |
| `POST /v1/auth/register` | No | `201 {account}`, sets the `session` cookie |
| `POST /v1/auth/login` | No | `200 {account}`, sets the `session` cookie; for an account with MFA, `200 {mfaRequired: true, mfaToken}` without a cookie |
| `POST /v1/auth/logout` | No | `204`, clears the cookie |
| `GET /v1/me` | Yes | `200 {account}` |
| `POST /v1/auth/mfa/enroll` | Yes | `200 {secret, otpauthUri}`; the factor is pending |
| `POST /v1/auth/mfa/enroll/verify` | Yes | `200 {recoveryCodes}`, 10 codes shown only here; the factor is active |
| `POST /v1/auth/mfa/login` | No | `200 {account}`, sets the `session` cookie; takes `mfaToken` with `code` or `recoveryCode` |
| `POST /v1/auth/mfa/disable` | Yes | `204`; takes `password` and `code` |

`account` is `{id, role, displayName, email}`. Every response from these routes, including errors, carries `Cache-Control: no-store`.

- `api/src/auth/session.ts` registers `@fastify/cookie`, decorates `request.account` (`null` by default), and exports the `requireAccount` preHandler. It hashes the cookie value with SHA-256, looks the hash up in `sessions` with `expires_at` in the future, and sets `request.account`, or answers `401` with code `UNAUTHENTICATED`. The OpenAPI document declares the cookie as the `apiKey` security scheme `cookieAuth`, used by `GET /v1/me`.
- `api/src/auth/password.ts` hashes passwords with argon2id from `node:crypto`.
- `api/src/auth/totp.ts` computes and checks TOTP codes (HMAC-SHA1, 6 digits, 30-second step, one step either side) with `node:crypto`, and `api/src/auth/mfa.ts` holds the factor, recovery code and challenge queries. See [ADR 0019](decisions/0019-totp-mfa.md).
- `api/src/audit.ts` appends rows to `audit_log`. See [Data model](data-model.md#audit_log).

| Error | Status | `code` |
| --- | --- | --- |
| Wrong password or unknown email at login | `401` | `INVALID_CREDENTIALS` |
| Unknown, expired or exhausted `mfaToken`, wrong or replayed code, used recovery code; wrong password or code at disable | `401` | `INVALID_CREDENTIALS` |
| Enroll or verify with an active factor | `409` | `MFA_ALREADY_ENABLED` |
| Verify without a pending factor | `409` | `MFA_ENROLLMENT_REQUIRED` |
| Disable without an active factor | `409` | `MFA_NOT_ENABLED` |
| Missing, unknown or expired session | `401` | `UNAUTHENTICATED` |
| Email already registered, in any letter case | `409` | `EMAIL_TAKEN` |
| Body fails the schema | `400` | none; `errors` lists each problem |
| Rate limit reached on register, login, MFA login, verify or disable | `429` | `RATE_LIMITED`; `retryAfterSeconds` and the `Retry-After` header give the seconds until the window ends |

The `session` cookie is `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=2592000` (30 days), and `Secure` when `NODE_ENV` is `production`.

### Rate limiting

Recorded in [ADR 0010](decisions/0010-rate-limiting.md). `api/src/rate-limit.ts` keeps fixed-window counters in the Postgres table `rate_limits` ([Data model](data-model.md#rate_limits)), with windows computed from the application clock.

| Rule | Applies to | Limit |
| --- | --- | --- |
| `REGISTER_IP` | `POST /v1/auth/register`, per client address | 10 per hour |
| `LOGIN_IP` | `POST /v1/auth/login`, per client address | 30 per 15 minutes |
| `LOGIN_EMAIL` | Failed `POST /v1/auth/login` attempts, per lowercased email | 10 per 15 minutes |
| `BOOKING_CLIENT` | `POST /v1/bookings`, per client account | 20 per hour |
| `MFA_LOGIN_IP` | `POST /v1/auth/mfa/login`, per client address | 30 per 15 minutes |
| `MFA_IP` | `POST /v1/auth/mfa/enroll/verify` and `POST /v1/auth/mfa/disable` together, per client address | 10 per 15 minutes |

- The client address is `request.ip`; an IPv6 address counts by its /64, and an IPv4-mapped IPv6 address as IPv4.
- Requests rejected by schema validation are not counted.
- Login checks the email's failure count before any password work, counts a failure after a wrong password or unknown email, and resets the count after a successful login.
- If a limiter query fails, the error is logged as `rate limiter failed` without query parameters and the request proceeds as if allowed.
- One in a hundred requests to the account and session routes also deletes rate-limit rows older than 24 hours, of every rule, without waiting for the result.
- `auth.rate_limited`, or `booking.rate_limited` for `BOOKING_CLIENT`, is written to `audit_log` once per key and window.


## Providers and catalog

Recorded in [ADR 0014](decisions/0014-scheduling-model.md). The routes are in `api/src/providers/routes.ts` and `api/src/catalog/routes.ts` and appear in the OpenAPI document. Fixed values, such as the timezone, categories, departments and the slot step, are constants in `api/src/domain.ts`.

| Route | Auth | Success | Errors |
| --- | --- | --- | --- |
| `GET /v1/providers/me/profile` | Provider | `200 {profile}` | `401`, `403`, `404 PROFILE_NOT_FOUND` |
| `PUT /v1/providers/me/profile` | Provider | `200 {profile}` | `400`, `401`, `403` |
| `GET /v1/providers/me/services` | Provider | `200 {services}`, active and inactive | `401`, `403` |
| `POST /v1/providers/me/services` | Provider | `201 {service}` | `400`, `401`, `403`, `409 PROFILE_REQUIRED` |
| `PATCH /v1/providers/me/services/:id` | Provider | `200 {service}` | `400`, `401`, `403`, `404 NOT_FOUND` |
| `DELETE /v1/providers/me/services/:id` | Provider | `204`; sets `active` to `false` | `400`, `401`, `403`, `404 NOT_FOUND` |
| `GET /v1/providers/me/availability` | Provider | `200 {timezone, rules}` | `401`, `403` |
| `PUT /v1/providers/me/availability` | Provider | `200 {timezone, rules}` | `400`, `401`, `403`, `409 PROFILE_REQUIRED`, `422 INVALID_RULE`, `422 OVERLAPPING_RULES` |
| `GET /v1/providers/me/time-off` | Provider | `200 {timeOff}`, entries that have not ended | `401`, `403` |
| `POST /v1/providers/me/time-off` | Provider | `201 {timeOff}` | `400`, `401`, `403`, `409 PROFILE_REQUIRED`, `422 INVALID_RANGE` |
| `DELETE /v1/providers/me/time-off/:id` | Provider | `204` | `400`, `401`, `403`, `404 NOT_FOUND` |
| `GET /v1/services` | None | `200 {services, nextCursor}`, or `304` | `400`, `400 INVALID_CURSOR` |
| `GET /v1/providers/:id` | None | `200 {provider}`, or `304` | `400`, `404 NOT_FOUND` |
| `GET /v1/providers/:id/slots` | None | `200 {providerId, serviceId, durationMinutes, timezone, slots}` | `400`, `404 NOT_FOUND`, `422 INVALID_RANGE` |

- "Provider" means a live session of a provider account: without one the route answers `401 UNAUTHENTICATED`, and for a client account `403 FORBIDDEN`. Another provider's service or time off answers `404`. Every response from `/v1/providers/me` routes, including errors, carries `Cache-Control: no-store`.
- `GET /v1/services` filters by `category`, `department` and `q` (a case-insensitive substring of the title), pages with `limit` (1 to 50, default 20) and the opaque `cursor` from the previous page's `nextCursor`, and lists active services of providers with a profile, newest first.
- `GET /v1/services` and `GET /v1/providers/:id` send `Cache-Control: public, max-age=30, stale-while-revalidate=60` and a strong `ETag`, and answer a matching `If-None-Match` with `304`. `GET /v1/providers/:id/slots` sends `Cache-Control: public, max-age=15`. Error responses from these routes carry no `Cache-Control`.
- `GET /v1/providers/:id` includes `whatsappLink`, a `wa.me` link with a prefilled message, when the provider stored a number, otherwise `null`.
- `GET /v1/providers/:id/slots` takes `serviceId`, `from` and `to`, at most 14 days apart, and returns the free starts of that service in 30-minute steps, from one hour to 60 days ahead. See [ADR 0014](decisions/0014-scheduling-model.md#decision) for the algorithm.
- Changes to profiles, services, availability and time off write `provider.*` audit events with ids only. See [Data model](data-model.md#audit_log).

## Bookings

Recorded in [ADR 0014](decisions/0014-scheduling-model.md). The routes are in `api/src/bookings/routes.ts` and appear in the OpenAPI document. Every response from them, including errors, carries `Cache-Control: no-store`.

| Route | Auth | Success | Errors |
| --- | --- | --- | --- |
| `POST /v1/bookings` | Client | `201 {booking, whatsappLink}` | `400`, `401`, `403`, `404 NOT_FOUND`, `409 SLOT_TAKEN`, `422 START_MISALIGNED`, `422 OUTSIDE_HORIZON`, `422 OUTSIDE_AVAILABILITY`, `422 TIME_OFF`, `429 RATE_LIMITED` |
| `GET /v1/bookings` | Any account | `200 {bookings, nextCursor}` | `400`, `400 INVALID_CURSOR`, `401` |
| `GET /v1/bookings/:id` | A party | `200 {booking}` | `400`, `401`, `404 NOT_FOUND` |
| `POST /v1/bookings/:id/confirm` | The provider | `200 {booking}` | `400`, `401`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 INVALID_TRANSITION` |
| `POST /v1/bookings/:id/decline` | The provider | `200 {booking}` | `400`, `401`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 INVALID_TRANSITION` |
| `POST /v1/bookings/:id/cancel` | A party | `200 {booking}` | `400`, `401`, `404 NOT_FOUND`, `409 INVALID_TRANSITION` |
| `POST /v1/bookings/:id/complete` | The provider | `200 {booking}` | `400`, `401`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 INVALID_TRANSITION` |

- `booking` is `{id, reference, status, serviceId, serviceTitle, providerId, clientId, start, end, expiresAt, clientNote, createdAt, updatedAt}`. A pending booking whose hold has lapsed is reported with `status` `expired`.
- `POST /v1/bookings` takes `serviceId`, `start` and an optional `clientNote` (up to 500 characters), and creates a `pending` booking that holds the slot for 24 hours or until its start, whichever comes first. `whatsappLink` opens a chat with the provider with a message that holds the booking's `reference`, or is `null` when the provider stored no number.
- `GET /v1/bookings` lists the bookings in which the caller is the client or the provider, newest first, filtered by `status` and paged with `limit` and `cursor` as in the catalog.
- An account that is not a party to a booking gets `404` from every `/v1/bookings/:id` route. A client calling `confirm`, `decline` or `complete` gets `403`.
- Transitions write `booking.confirmed`, `booking.declined`, `booking.cancelled` or `booking.completed`; creation writes `booking.created`, and a lapsed hold marked expired writes `booking.expired`. See [Data model](data-model.md#audit_log).

## Runtime configuration

`api/src/server.ts` and `api/src/migrate.ts` validate their variables with the schemas in `api/src/config.ts` at startup. An empty value counts as unset. If a variable is missing or invalid, they print its name and `missing` or `invalid` to stderr, without the value, and exit with code 1.

| Variable | Read by | Default | Source |
| --- | --- | --- | --- |
| `PORT` | `api/src/server.ts` | `3000`; must be an integer from 1 to 65535 | Image sets `3000` |
| `HOST` | `api/src/server.ts` | `127.0.0.1` | Image sets `0.0.0.0` |
| `LOG_LEVEL` | `api/src/server.ts` | Fastify's default, `info` | Unset in the image and Compose files; one of `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` |
| `DB_POOL_MAX` | `api/src/server.ts`, passed to the pool in `api/src/db.ts` | `5`; must be an integer from 1 to 20 | Unset in the image and Compose files |
| `NODE_ENV` | `api/src/app.ts` (logging is off when `test`), `api/src/auth/session.ts` (the session cookie is `Secure` when `production`) | unset | Image sets `production` |
| `DATABASE_URL` | `api/src/server.ts` and `api/src/migrate.ts` (required, must start with `postgres://` or `postgresql://`), `api/drizzle.config.ts`, booking, database plugin, auth, provider and catalog tests | none | `.env` locally; in `compose.prod.yaml`, the `DATABASE_URL` variable when set, otherwise built from `POSTGRES_*`. Set in the application host's `.env` to the database host's private address |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | `postgres:16` image, Compose interpolation | none | `.env` locally and on the database host |
| `MIGRATE_DATABASE_URL` | `deploy/app/migrate.yaml`, as `DATABASE_URL` of the `migrate` service only | required by that file | Application host `.env`: the owner's URL. Not needed on a node whose `COMPOSE_FILE` does not list `deploy/app/migrate.yaml` |
| `API_TAG` | Image tags of `api` in `compose.prod.yaml` and `migrate` in `deploy/app/migrate.yaml` | required | Application host `.env` |
| `COMPOSE_FILE` | Docker Compose | `compose.yaml` | `compose.prod.yaml:deploy/app/compose.yaml:deploy/app/migrate.yaml` in the application host's `.env`, which runs migrations; `compose.prod.yaml:deploy/app/compose.yaml` on a node that runs only the API; `deploy/db/compose.yaml` in the database host's `.env` |
| `DB_BIND_ADDR` | `deploy/db/compose.yaml` port binding | required by that file | Database host `.env`: the host's private address |

`compose.prod.yaml` places `POSTGRES_PASSWORD` inside a URL, so the password must contain only URL-safe characters.
