import { createHash } from "node:crypto";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { eq } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { Type } from "typebox";
import { audit } from "../audit.js";
import { accountCredentials, accounts, sessions } from "../db/schema.js";
import { AppError, describeError, pgError } from "../errors.js";
import { clientKey, consume, peek, prune, RATE_LIMITS, reset, type Rule } from "../rate-limit.js";
import {
  claimAttempt,
  createChallenge,
  deleteChallenge,
  findFactor,
  hasActiveFactor,
  matchFactor,
  MFA_MAX_ATTEMPTS,
  RECOVERY_CODE_COUNT,
  recordStep,
  removeFactor,
  replaceRecoveryCodes,
  startEnrollment,
  useRecoveryCode,
  useTotp,
} from "./mfa.js";
import { dummyHash, hashPassword, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, verifyPassword } from "./password.js";
import { type Account, clearSessionCookie, deleteExpiredSessions, hashToken, requireAccount, SESSION_COOKIE, startSession } from "./session.js";
import { generateSecret, otpauthUri } from "./totp.js";

// Printable ASCII without space or @ (\x21-\x3f, \x41-\x7e) on each side of exactly one @, and a dot in the domain.
// ASCII only, so that lowercasing in JavaScript and lower() in Postgres agree. Deliverability is not checked.
const EMAIL_CHAR = "[\\x21-\\x3f\\x41-\\x7e]";
const Email = Type.String({ maxLength: 254, pattern: `^${EMAIL_CHAR}+@${EMAIL_CHAR}+\\.${EMAIL_CHAR}+$` });
const Password = Type.String({ minLength: PASSWORD_MIN_LENGTH, maxLength: PASSWORD_MAX_LENGTH });

const AccountBody = Type.Object({
  account: Type.Object({
    id: Type.String({ format: "uuid" }),
    role: Type.Union([Type.Literal("provider"), Type.Literal("client")]),
    displayName: Type.String(),
    email: Type.String(),
  }),
});

// The second step of a login for an account with MFA: no session yet, only a token for POST /auth/mfa/login.
const MfaRequiredBody = Type.Object({ mfaRequired: Type.Literal(true), mfaToken: Type.String() });

const TotpCode = Type.String({ pattern: "^[0-9]{6}$" });
const RecoveryCode = Type.String({ minLength: 1, maxLength: 32 });
const MfaToken = Type.String({ minLength: 1, maxLength: 128 });

// The problem body of a 429. A response schema drops undeclared members, so every member sendProblem writes is listed.
const RateLimitedBody = Type.Object({
  type: Type.String(),
  title: Type.String(),
  status: Type.Literal(429),
  detail: Type.String(),
  instance: Type.String(),
  requestId: Type.String(),
  code: Type.Literal("RATE_LIMITED"),
  retryAfterSeconds: Type.Integer({ minimum: 1 }),
});

// Documented under the media type sendProblem sets, so the schema also applies when the 429 is serialized.
const RateLimitedResponse = { description: "Too Many Requests", content: { "application/problem+json": { schema: RateLimitedBody } } };

const rateLimited = (retryAfterSeconds: number) =>
  new AppError({
    status: 429,
    code: "RATE_LIMITED",
    title: "Too Many Requests",
    detail: "Too many attempts. Try again later.",
    extensions: { retryAfterSeconds },
    headers: { "retry-after": String(retryAfterSeconds) },
  });

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

// Share of auth requests that also delete rate-limit rows older than 24 hours.
const PRUNE_SAMPLE = 0.01;

const invalidCredentials = () =>
  new AppError({ status: 401, code: "INVALID_CREDENTIALS", title: "Unauthorized", detail: "Invalid email or password" });

// One answer for an unknown, expired or exhausted mfaToken, a wrong or replayed code and a used recovery code.
const invalidCode = () =>
  new AppError({ status: 401, code: "INVALID_CREDENTIALS", title: "Unauthorized", detail: "Invalid authentication code" });

const mfaConflict = (code: "MFA_ALREADY_ENABLED" | "MFA_NOT_ENABLED" | "MFA_ENROLLMENT_REQUIRED", detail: string) =>
  new AppError({ status: 409, code, title: "Conflict", detail });

// Thrown inside a transaction to roll it back when the second factor is rejected.
class FactorRejected extends Error {}

type ClientScope = "login-ip" | "register-ip" | "mfa-login-ip" | "mfa-ip";
const CLIENT_KEY_PREFIX: Record<ClientScope, string> = {
  "login-ip": "login:ip:",
  "register-ip": "register:ip:",
  "mfa-login-ip": "mfa-login:ip:",
  "mfa-ip": "mfa:ip:",
};

export const authRoutes: FastifyPluginAsyncTypebox = async (app) => {
  // Responses carry account data or set a session cookie, so no cache may keep them. Error responses included.
  app.addHook("onRequest", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (Math.random() < PRUNE_SAMPLE) {
      prune(app.db).catch((err) => request.log.error({ err: describeError(err) }, "rate limit prune failed"));
    }
  });

  // The limiter fails open: an error is logged and the request continues as if it were allowed.
  async function limiter<T>(request: FastifyRequest, fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (err) {
      request.log.error({ err: describeError(err) }, "rate limiter failed");
      return undefined;
    }
  }

  // auth.rate_limited is written once per key and window: audit rows cannot be deleted, so rejections must not add rows.
  async function auditRateLimited(request: FastifyRequest, scope: ClientScope | "login-email") {
    await audit(app.db, { event: "auth.rate_limited", ip: request.ip, requestId: request.id, metadata: { scope } });
  }

  // Counts the request against a per-client rule and rejects it with 429 once the rule's limit is passed.
  async function limitClient(request: FastifyRequest, scope: ClientScope, rule: Rule) {
    const result = await limiter(request, () => consume(app.db, CLIENT_KEY_PREFIX[scope] + clientKey(request.ip), rule));
    if (!result || result.allowed) return;
    if (result.count === rule.limit + 1) await auditRateLimited(request, scope);
    throw rateLimited(result.retryAfterSeconds);
  }

  app.post(
    "/auth/register",
    {
      schema: {
        body: Type.Object({
          email: Email,
          password: Password,
          displayName: Type.String({ minLength: 1, maxLength: 80 }),
          role: Type.Union([Type.Literal("provider"), Type.Literal("client")]),
        }),
        response: { 201: AccountBody, 429: RateLimitedResponse },
      },
    },
    async (request, reply) => {
      await limitClient(request, "register-ip", RATE_LIMITS.REGISTER_IP);
      const { password, displayName, role } = request.body;
      const email = request.body.email.toLowerCase();
      const passwordHash = await hashPassword(password);
      try {
        const account = await app.db.transaction(async (tx) => {
          const [created] = await tx.insert(accounts).values({ role, displayName }).returning({ id: accounts.id });
          const accountId = created!.id;
          await tx.insert(accountCredentials).values({ accountId, email, passwordHash });
          await startSession(tx, reply, accountId);
          await audit(tx, { event: "account.registered", actorAccountId: accountId, ip: request.ip, requestId: request.id, metadata: { role } });
          return { id: accountId, role, displayName, email } satisfies Account;
        });
        return reply.code(201).send({ account });
      } catch (err) {
        const { code, constraint } = pgError(err);
        if (code === "23505" && constraint === "account_credentials_email_key") {
          throw new AppError({ status: 409, code: "EMAIL_TAKEN", title: "Conflict", detail: "An account with this email already exists" });
        }
        throw err;
      }
    },
  );

  app.post(
    "/auth/login",
    {
      schema: {
        body: Type.Object({ email: Type.String({ maxLength: 254 }), password: Type.String({ maxLength: PASSWORD_MAX_LENGTH }) }),
        response: { 200: Type.Union([AccountBody, MfaRequiredBody]), 429: RateLimitedResponse },
      },
    },
    async (request, reply) => {
      await limitClient(request, "login-ip", RATE_LIMITS.LOGIN_IP);
      const email = request.body.email.toLowerCase();
      const emailSha256 = sha256(email);
      const emailKey = `login:email:${emailSha256}`;

      // Checked before any password work, so a locked email costs no Argon2 computation.
      const bucket = await limiter(request, () => peek(app.db, emailKey, RATE_LIMITS.LOGIN_EMAIL));
      if (bucket?.exceeded) throw rateLimited(bucket.retryAfterSeconds);

      const [row] = await app.db
        .select({
          id: accounts.id,
          role: accounts.role,
          displayName: accounts.displayName,
          email: accountCredentials.email,
          passwordHash: accountCredentials.passwordHash,
        })
        .from(accountCredentials)
        .innerJoin(accounts, eq(accounts.id, accountCredentials.accountId))
        .where(eq(accountCredentials.email, email));

      // An unknown email still costs one verification, so response time does not reveal whether the account exists.
      const ok = await verifyPassword(request.body.password, row?.passwordHash ?? (await dummyHash()));
      if (!row || !ok) {
        await audit(app.db, { event: "auth.login.failed", ip: request.ip, requestId: request.id, metadata: { emailSha256 } });
        const failures = await limiter(request, () => consume(app.db, emailKey, RATE_LIMITS.LOGIN_EMAIL));
        // The failure that reaches the limit locks the email; the next attempt is the first one rejected.
        if (failures?.count === RATE_LIMITS.LOGIN_EMAIL.limit) await auditRateLimited(request, "login-email");
        throw invalidCredentials();
      }

      const { passwordHash: _, ...account } = row;
      // The password was right, so the email's failure count resets either way. With an active factor no session
      // starts and auth.login.succeeded waits for POST /auth/mfa/login.
      if (await hasActiveFactor(app.db, account.id)) {
        const mfaToken = await createChallenge(app.db, account.id);
        await limiter(request, () => reset(app.db, emailKey, RATE_LIMITS.LOGIN_EMAIL));
        return { mfaRequired: true as const, mfaToken };
      }
      await app.db.transaction(async (tx) => {
        await deleteExpiredSessions(tx, account.id);
        await startSession(tx, reply, account.id);
        await audit(tx, { event: "auth.login.succeeded", actorAccountId: account.id, ip: request.ip, requestId: request.id });
      });
      await limiter(request, () => reset(app.db, emailKey, RATE_LIMITS.LOGIN_EMAIL));
      return { account };
    },
  );

  // Idempotent: answers 204 whether or not the cookie names a live session.
  app.post("/auth/logout", { schema: { response: { 204: Type.Null() } } }, async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (token) {
      const [deleted] = await app.db
        .delete(sessions)
        .where(eq(sessions.tokenHash, hashToken(token)))
        .returning({ accountId: sessions.accountId });
      if (deleted) {
        await audit(app.db, { event: "auth.logout", actorAccountId: deleted.accountId, ip: request.ip, requestId: request.id });
      }
    }
    clearSessionCookie(reply);
    return reply.code(204).send(null);
  });

  app.get(
    "/me",
    { preHandler: requireAccount, schema: { security: [{ cookieAuth: [] }], response: { 200: AccountBody } } },
    async (request) => ({ account: request.account! }),
  );

  // Starts or restarts enrollment with a new secret. The factor stays pending, and login ignores it, until a code
  // from it is verified.
  app.post(
    "/auth/mfa/enroll",
    {
      preHandler: requireAccount,
      schema: { security: [{ cookieAuth: [] }], response: { 200: Type.Object({ secret: Type.String(), otpauthUri: Type.String() }) } },
    },
    async (request) => {
      const account = request.account!;
      const secret = generateSecret();
      const started = await app.db.transaction((tx) => startEnrollment(tx, account.id, secret));
      if (!started) throw mfaConflict("MFA_ALREADY_ENABLED", "Multi-factor authentication is already enabled");
      return { secret, otpauthUri: otpauthUri(secret, account.email) };
    },
  );

  // Activates a pending factor with a code from it and returns the recovery codes. They are shown only here.
  app.post(
    "/auth/mfa/enroll/verify",
    {
      preHandler: requireAccount,
      schema: {
        security: [{ cookieAuth: [] }],
        body: Type.Object({ code: TotpCode }),
        response: {
          200: Type.Object({ recoveryCodes: Type.Array(Type.String(), { minItems: RECOVERY_CODE_COUNT, maxItems: RECOVERY_CODE_COUNT }) }),
          429: RateLimitedResponse,
        },
      },
    },
    async (request) => {
      await limitClient(request, "mfa-ip", RATE_LIMITS.MFA_IP);
      const account = request.account!;
      const factor = await findFactor(app.db, account.id);
      if (!factor) throw mfaConflict("MFA_ENROLLMENT_REQUIRED", "Start enrollment before verifying a code");
      if (factor.status === "active") throw mfaConflict("MFA_ALREADY_ENABLED", "Multi-factor authentication is already enabled");
      const recoveryCodes = await app.db.transaction(async (tx) => {
        if (!(await useTotp(tx, account.id, request.body.code, "pending"))) return null;
        const codes = await replaceRecoveryCodes(tx, account.id);
        await audit(tx, { event: "mfa.enrolled", actorAccountId: account.id, ip: request.ip, requestId: request.id });
        return codes;
      });
      if (!recoveryCodes) throw invalidCode();
      return { recoveryCodes };
    },
  );

  // The second step of a login: the mfaToken from POST /auth/login with a TOTP code or a recovery code. A body with
  // both is checked as a TOTP code.
  app.post(
    "/auth/mfa/login",
    {
      schema: {
        body: Type.Union([Type.Object({ mfaToken: MfaToken, code: TotpCode }), Type.Object({ mfaToken: MfaToken, recoveryCode: RecoveryCode })]),
        response: { 200: AccountBody, 429: RateLimitedResponse },
      },
    },
    async (request, reply) => {
      await limitClient(request, "mfa-login-ip", RATE_LIMITS.MFA_LOGIN_IP);
      const body = request.body;
      const challenge = await claimAttempt(app.db, body.mfaToken);
      if (!challenge) throw invalidCode();
      const { accountId } = challenge;

      // Deleting the challenge first locks its row, so of two requests with valid codes only one completes; the other
      // waits, deletes nothing and rolls back, which also gives back a recovery code it consumed.
      let account: Account;
      try {
        account = await app.db.transaction(async (tx) => {
          if (!(await deleteChallenge(tx, challenge.id))) throw new FactorRejected();
          let recoveryCodeId: string | undefined;
          if ("code" in body) {
            if (!(await useTotp(tx, accountId, body.code, "active"))) throw new FactorRejected();
          } else {
            recoveryCodeId = await useRecoveryCode(tx, accountId, body.recoveryCode);
            if (!recoveryCodeId) throw new FactorRejected();
          }
          const [row] = await tx
            .select({ id: accounts.id, role: accounts.role, displayName: accounts.displayName, email: accountCredentials.email })
            .from(accounts)
            .innerJoin(accountCredentials, eq(accountCredentials.accountId, accounts.id))
            .where(eq(accounts.id, accountId));
          if (!row) throw new FactorRejected();
          await deleteExpiredSessions(tx, accountId);
          await startSession(tx, reply, accountId);
          await audit(tx, { event: "auth.login.succeeded", actorAccountId: accountId, ip: request.ip, requestId: request.id, metadata: { mfa: true } });
          if (recoveryCodeId) {
            await audit(tx, { event: "mfa.recovery_used", actorAccountId: accountId, ip: request.ip, requestId: request.id, metadata: { recoveryCodeId } });
          }
          return row;
        });
      } catch (err) {
        if (!(err instanceof FactorRejected)) throw err;
        // The attempt was counted by claimAttempt; the last one allowed removes the challenge.
        if (challenge.attempts >= MFA_MAX_ATTEMPTS) await deleteChallenge(app.db, challenge.id);
        // mfa.login.failed is written once per account and window, like auth.rate_limited, so failures cannot grow the
        // append-only table without bound. If the counter fails, the row is written.
        const failures = await limiter(request, () => consume(app.db, `mfa-failed:account:${accountId}`, RATE_LIMITS.MFA_FAILURE_AUDIT));
        if (!failures || failures.count === 1) {
          await audit(app.db, { event: "mfa.login.failed", actorAccountId: accountId, ip: request.ip, requestId: request.id, metadata: { challengeId: challenge.id } });
        }
        throw invalidCode();
      }
      return { account };
    },
  );

  // Turns MFA off with the password and a current code. Both are checked before either result is used, and the code
  // is recorded only when both are right, so the response and the work done do not show which one was wrong.
  app.post(
    "/auth/mfa/disable",
    {
      preHandler: requireAccount,
      schema: {
        security: [{ cookieAuth: [] }],
        body: Type.Object({ password: Type.String({ maxLength: PASSWORD_MAX_LENGTH }), code: TotpCode }),
        response: { 204: Type.Null(), 429: RateLimitedResponse },
      },
    },
    async (request, reply) => {
      await limitClient(request, "mfa-ip", RATE_LIMITS.MFA_IP);
      const account = request.account!;
      if (!(await hasActiveFactor(app.db, account.id))) throw mfaConflict("MFA_NOT_ENABLED", "Multi-factor authentication is not enabled");
      const [credentials] = await app.db
        .select({ passwordHash: accountCredentials.passwordHash })
        .from(accountCredentials)
        .where(eq(accountCredentials.accountId, account.id));
      const passwordOk = await verifyPassword(request.body.password, credentials?.passwordHash ?? (await dummyHash()));
      const match = await matchFactor(app.db, account.id, request.body.code, "active");
      const disabled =
        passwordOk &&
        match !== null &&
        (await app.db.transaction(async (tx) => {
          if (!(await recordStep(tx, account.id, match))) return false;
          await removeFactor(tx, account.id);
          await audit(tx, { event: "mfa.disabled", actorAccountId: account.id, ip: request.ip, requestId: request.id });
          return true;
        }));
      if (!disabled) {
        throw new AppError({ status: 401, code: "INVALID_CREDENTIALS", title: "Unauthorized", detail: "Invalid password or authentication code" });
      }
      return reply.code(204).send(null);
    },
  );
};
