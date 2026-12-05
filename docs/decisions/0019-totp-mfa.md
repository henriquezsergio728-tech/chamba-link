# 0019. Optional TOTP multi-factor authentication

## Context

An account signs in with an email and a password ([ADR 0009](0009-accounts-and-sessions.md)). Anyone who has the password, from reuse on another site or phishing, can sign in. Accounts need an optional second factor. The API has no outbound email or SMS integration and no secret store or key management service, and the API container receives only `DATABASE_URL` ([ADR 0013](0013-least-privilege-database-role.md)). Node's `node:crypto` provides HMAC-SHA1, random bytes and constant-time comparison.

## Decision

**Factor.** An account may enable one TOTP factor (RFC 6238 over RFC 4226): HMAC-SHA1, 6 digits, a 30-second step, as authenticator apps assume by default. [`api/src/auth/totp.ts`](../../api/src/auth/totp.ts) implements it with `node:crypto` only, including base32 for the secret, and has no dependency. The secret is 20 random bytes, written as 32 base32 characters. MFA is opt-in: an account without an active factor signs in exactly as before.

**Enrollment.** `POST /v1/auth/mfa/enroll` (session required) stores a `pending` factor with a new secret, replacing a pending one, and returns the secret and an `otpauth://totp/ChambaLink:<email>?secret=...&issuer=ChambaLink&algorithm=SHA1&digits=6&period=30` URI. It answers `409 MFA_ALREADY_ENABLED` if the factor is active. `POST /v1/auth/mfa/enroll/verify` with a code from the new secret activates the factor and, in the same transaction, creates 10 recovery codes and writes `mfa.enrolled`. The response is the only place the recovery codes appear.

**Recovery codes.** Each is 10 characters, shown as `xxxxx-xxxxx`, drawn with `crypto.randomInt` from 31 lower-case letters and digits without `0`, `o`, `1`, `l` and `i`, about 49.5 bits. The table stores the hex SHA-256 of the code in lower case without spaces or hyphens. A code is used by `UPDATE ... SET used_at = ... WHERE used_at IS NULL`, so it works once.

**Login.** `POST /v1/auth/login` is unchanged up to and including the password check. If the password is right and the account has an active factor, the API starts no session, sets no cookie and writes no `auth.login.succeeded`. It stores a challenge and answers `200 {"mfaRequired": true, "mfaToken": ...}`. The token is 32 random bytes, base64url; the table stores its SHA-256. A challenge lives 5 minutes. `POST /v1/auth/mfa/login` takes the token with a `code` or a `recoveryCode`. On success it deletes the challenge and, in the same transaction, deletes the account's expired sessions, starts a session and writes `auth.login.succeeded` with `{"mfa": true}`, followed by `mfa.recovery_used` when a recovery code was used. The response is the same `{account}` and cookie as a login without MFA.

**Replay.** `account_mfa.last_used_step` holds the step of the last accepted code. A code is accepted for the current step or one step either side, and only if its step is above `last_used_step`. The check and the write are one statement, `UPDATE account_mfa SET last_used_step = $step WHERE ... AND (last_used_step IS NULL OR last_used_step < $step) RETURNING`, which also requires the secret the code was checked against. Of two requests with the same code, at most one succeeds, and no code is accepted twice.

**Guessing.** Every request to `POST /v1/auth/mfa/login` first counts an attempt with `UPDATE mfa_challenges SET attempts = attempts + 1 WHERE token_hash = ... AND expires_at > now AND attempts < 5 RETURNING`, before the code is checked, so concurrent requests together cannot try more than 5 codes on one challenge. A failure on the fifth attempt deletes the challenge. A challenge has to be obtained with the right password through `POST /v1/auth/login`, which keeps its own limits ([ADR 0010](0010-rate-limiting.md)). The success transaction deletes the challenge first, which locks its row, so one challenge completes at most one login; a request that loses the race rolls back, which also returns a recovery code it consumed. Codes are compared with `timingSafeEqual` against all three steps without returning early.

**Rate limits.** Two per-address rules use the existing limiter, with its fail-open behavior:

| Rule | Key | Limit | Window | Counts |
| --- | --- | --- | --- | --- |
| `MFA_LOGIN_IP` | `mfa-login:ip:<client>` | 30 | 15 minutes | Every `POST /v1/auth/mfa/login` that passes schema validation |
| `MFA_IP` | `mfa:ip:<client>` | 10 | 15 minutes | `POST /v1/auth/mfa/enroll/verify` and `POST /v1/auth/mfa/disable` together, after the session check |

A rejection is the usual `429 RATE_LIMITED`, and `auth.rate_limited` is written once per key and window with `{"scope": "mfa-login-ip"}` or `{"scope": "mfa-ip"}`.

**Errors.** An unknown, expired or exhausted token, a wrong or replayed code and a used or unknown recovery code all answer `401 INVALID_CREDENTIALS` with the detail `Invalid authentication code`, so a response does not show which. A wrong password at login takes the path it took before, whether or not the account has a factor.

**Audit.** `mfa.login.failed` names the account and holds `{"challengeId": ...}`. Like `auth.rate_limited`, it is written once per account and window: a counter in `rate_limits` under `mfa-failed:account:<account id>` (rule `MFA_FAILURE_AUDIT`, 15-minute window, which rejects nothing) decides it, and if the counter fails the row is written. A request with an unknown or expired token names no account and writes no row. No audit row holds a secret, a code, a recovery code, a token or a hash of one of them.

**Disabling.** `POST /v1/auth/mfa/disable` (session required) takes the password and a current code. Both are checked before either result is used, the password with `verifyPassword`, and the code's step is recorded only when both are right. It then deletes the factor, the recovery codes and the open challenges and writes `mfa.disabled`, in one transaction. Either factor wrong answers `401 INVALID_CREDENTIALS` with the detail `Invalid password or authentication code`. Without an active factor it answers `409 MFA_NOT_ENABLED`.

**Grants.** Migration `20261202214614_mfa-totp` creates the tables and grants `chambalink_app` only what these statements need ([ADR 0013](0013-least-privilege-database-role.md)). Enrollment replaces a pending factor with `DELETE` and `INSERT`, so `secret` has no `UPDATE` grant.

| Table | Privileges |
| --- | --- |
| `account_mfa` | `SELECT`, `INSERT`, `DELETE`; `UPDATE` on `status`, `activated_at`, `last_used_step` |
| `account_recovery_codes` | `SELECT`, `INSERT`, `DELETE`; `UPDATE` on `used_at` |
| `mfa_challenges` | `SELECT`, `INSERT`, `DELETE`; `UPDATE` on `attempts` |

## Alternatives

- **WebAuthn and passkeys.** Phishing-resistant, and nothing secret is stored on the server. It needs a browser front end that calls the WebAuthn API and a relying-party configuration bound to the domain, and verifying attestations and assertions without a library means implementing CBOR and COSE key parsing.
- **SMS one-time codes.** The API has no SMS provider. It would add an outbound integration, a paid service and a secret to the container, and SMS codes can be intercepted through SIM swapping.
- **Email one-time codes.** The API sends no email, and emails are not verified at registration ([ADR 0009](0009-accounts-and-sessions.md)), so the inbox is not a proven second channel. Whoever controls the inbox can usually reset the password as well.

TOTP needs only `node:crypto`, no outbound service and no new secret in the deployment, and works offline with any authenticator app.

## Consequences

- **The TOTP secret is stored unencrypted in `account_mfa.secret`.** The deployment has no application-held key: the API container receives only `DATABASE_URL`, and the repository adds no key management. Anyone who can read the table, through the owner role, `chambalink_app`, a database backup ([ADR 0011](0011-database-backups.md)) or a copy of the volume, can compute every enrolled account's codes. With the password hashes from the same database, that is enough to attempt both factors offline. Recovery codes, challenge tokens and session tokens are stored only as hashes.
- An attacker who knows the password can create a new challenge after every 5 wrong codes. The number of challenges per account is limited only by the per-address login and MFA rules, so guessing a code is slowed but not capped per account. With 3 accepted codes out of 10^6 per attempt, each attempt succeeds with probability 3 in a million.
- The email failure count of a login resets when the password is right, before the second factor is checked.
- `last_used_step` rejects every code at or below the last accepted step, so after a code for the next step is used, the current step's code is no longer accepted.
- A pending factor stays until it is verified or replaced. Login ignores it.
- Recovery codes are replaced only by enrolling again, which needs MFA disabled first. Used codes stay in the table with `used_at` set.
- Losing the device and every recovery code locks the account behind the second factor; no route resets it.
- Expired challenges are deleted when the account's next challenge is created; until then they remain in the table.
- The secret and the recovery codes cross the network once each, in the responses to enroll and verify, which carry `Cache-Control: no-store`.
- `POST /v1/auth/login` documents its `200` response as a union of `{account}` and `{mfaRequired, mfaToken}`. A client must check for `mfaRequired` before treating a `200` as signed in.
