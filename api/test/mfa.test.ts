import { createHash, randomBytes, randomInt } from "node:crypto";
import { config } from "dotenv";
import pg from "pg";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { generateRecoveryCode, hashRecoveryCode, MFA_CHALLENGE_TTL_SECONDS } from "../src/auth/mfa.js";
import { otpauthUri, stepAt, totpAt } from "../src/auth/totp.js";
import { dbPlugin } from "../src/db.js";
import { asAppRole } from "./app-role.js";

config({ path: "../.env" });

// Only Date is faked, so I/O timers run normally. The clock stands still unless a test moves it to the next TOTP
// step, which makes codes deterministic and keeps every rate-limit window of a test the same.
let clock = Date.now();
const nextStep = () => {
  clock += 30_000;
  vi.setSystemTime(clock);
};

const PASSWORD = "correct horse battery";
const app = buildApp();
app.register(dbPlugin, { connectionString: asAppRole(process.env.DATABASE_URL!) });
const owner = new pg.Pool({ connectionString: process.env.DATABASE_URL });

const accountIds: string[] = [];
const usedEmails = new Set<string>();
const usedIps = new Set<string>();

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(clock);
  await app.ready();
});

// Accounts cascade to their factor, recovery codes, challenges and sessions. Audit rows remain by design.
afterAll(async () => {
  vi.useRealTimers();
  await owner.query("DELETE FROM accounts WHERE id = ANY($1)", [accountIds]);
  const keys = [...usedIps].flatMap((ip) => [`login:ip:${ip}`, `register:ip:${ip}`, `mfa-login:ip:${ip}`, `mfa:ip:${ip}`]);
  for (const email of usedEmails) keys.push(`login:email:${sha256(email)}`);
  for (const id of accountIds) keys.push(`mfa-failed:account:${id}`);
  await owner.query("DELETE FROM rate_limits WHERE key = ANY($1)", [keys]);
  await app.close();
  await owner.end();
});

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const remember = (set: Set<string>, value: string) => (set.add(value), value);
const randomEmail = () => remember(usedEmails, `mfa-${randomBytes(6).toString("hex")}@example.test`);
const randomIp = () => remember(usedIps, `198.18.${randomInt(256)}.${randomInt(1, 255)}`);

type Client = { ip: string; cookie?: string };
const client = (): Client => ({ ip: randomIp() });

async function call(c: Client, url: string, payload?: object, method: "GET" | "POST" = "POST") {
  const res = await app.inject({ method, url, payload, remoteAddress: c.ip, headers: c.cookie ? { cookie: c.cookie } : {} });
  const session = res.cookies.find((cookie) => cookie.name === "session");
  if (session) c.cookie = session.value ? `session=${session.value}` : undefined;
  return res;
}

const code = (secret: string, offset = 0) => totpAt(secret, stepAt(Date.now()) + offset);
// A six-digit code that no step in the current window produces.
function wrongCode(secret: string) {
  const valid = new Set([-1, 0, 1].map((o) => code(secret, o)));
  let n = randomInt(1_000_000);
  while (valid.has(String(n).padStart(6, "0"))) n = (n + 1) % 1_000_000;
  return String(n).padStart(6, "0");
}

async function registered() {
  const c = client();
  const email = randomEmail();
  const res = await call(c, "/v1/auth/register", { email, password: PASSWORD, displayName: "Ana", role: "client" });
  expect(res.statusCode).toBe(201);
  const account = res.json().account as { id: string; role: string; displayName: string; email: string };
  accountIds.push(account.id);
  return { c, email, account };
}

// A registered account with an active factor. The clock moves to the next step afterwards, so the code used to
// activate it is not the one the test sends next.
async function mfaAccount() {
  const r = await registered();
  const enroll = await call(r.c, "/v1/auth/mfa/enroll");
  expect(enroll.statusCode).toBe(200);
  const { secret } = enroll.json() as { secret: string };
  const verify = await call(r.c, "/v1/auth/mfa/enroll/verify", { code: code(secret) });
  expect(verify.statusCode).toBe(200);
  nextStep();
  return { ...r, secret, recoveryCodes: verify.json().recoveryCodes as string[] };
}

async function startLogin(email: string, c = client(), password = PASSWORD) {
  const res = await call(c, "/v1/auth/login", { email, password });
  return { c, res, mfaToken: res.json().mfaToken as string };
}

const strip = (body: Record<string, unknown>) => ({ ...body, requestId: undefined });

async function auditRows(ips: string[]) {
  const { rows } = await owner.query("SELECT event, actor_account_id, metadata FROM audit_log WHERE ip = ANY($1) ORDER BY id", [ips]);
  return rows as { event: string; actor_account_id: string | null; metadata: Record<string, unknown> }[];
}

test("recovery codes are xxxxx-xxxxx from an alphabet without ambiguous characters, hashed after normalizing", () => {
  const codes = Array.from({ length: 200 }, generateRecoveryCode);
  for (const c of codes) expect(c).toMatch(/^[a-hjkmnp-z2-9]{5}-[a-hjkmnp-z2-9]{5}$/);
  expect(new Set(codes).size).toBe(codes.length);
  const c = codes[0]!;
  expect(hashRecoveryCode(c)).toBe(sha256(c.replace("-", "")));
  expect(hashRecoveryCode(` ${c.toUpperCase().replace("-", "")} `)).toBe(hashRecoveryCode(c));
});

test("enroll returns a secret and its otpauth URI, and verify activates the factor and returns 10 codes once", async () => {
  const { c, email, account } = await registered();
  const enroll = await call(c, "/v1/auth/mfa/enroll");
  expect(enroll.statusCode).toBe(200);
  const { secret, otpauthUri: uri } = enroll.json();
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  expect(uri).toBe(otpauthUri(secret, email));
  expect(uri).toContain(`otpauth://totp/ChambaLink:${encodeURIComponent(email)}?secret=${secret}&issuer=ChambaLink&algorithm=SHA1&digits=6&period=30`);

  const pending = await owner.query("SELECT status, activated_at, last_used_step FROM account_mfa WHERE account_id = $1", [account.id]);
  expect(pending.rows).toEqual([{ status: "pending", activated_at: null, last_used_step: null }]);

  // Login ignores a pending factor.
  const before = await startLogin(email);
  expect(before.res.json()).toEqual({ account });

  const wrong = await call(c, "/v1/auth/mfa/enroll/verify", { code: wrongCode(secret) });
  expect(wrong.statusCode).toBe(401);
  expect(wrong.json()).toMatchObject({ code: "INVALID_CREDENTIALS", detail: "Invalid authentication code" });

  const verify = await call(c, "/v1/auth/mfa/enroll/verify", { code: code(secret) });
  expect(verify.statusCode).toBe(200);
  const { recoveryCodes } = verify.json();
  expect(recoveryCodes).toHaveLength(10);
  expect(new Set(recoveryCodes).size).toBe(10);
  for (const rc of recoveryCodes) expect(rc).toMatch(/^[a-hjkmnp-z2-9]{5}-[a-hjkmnp-z2-9]{5}$/);

  const active = await owner.query("SELECT status, activated_at, last_used_step FROM account_mfa WHERE account_id = $1", [account.id]);
  expect(active.rows[0]).toMatchObject({ status: "active", last_used_step: String(stepAt(Date.now())) });
  expect(active.rows[0].activated_at).toBeInstanceOf(Date);

  // Only hashes are stored.
  const stored = await owner.query("SELECT code_hash, used_at FROM account_recovery_codes WHERE account_id = $1", [account.id]);
  expect(stored.rows.map((r) => r.code_hash).sort()).toEqual(recoveryCodes.map(hashRecoveryCode).sort());
  expect(JSON.stringify(stored.rows)).not.toMatch(new RegExp(recoveryCodes.map((rc: string) => rc.slice(0, 5)).join("|")));

  nextStep();
  const again = await call(c, "/v1/auth/mfa/enroll/verify", { code: code(secret) });
  expect(again.statusCode).toBe(409);
  expect(again.json()).toMatchObject({ code: "MFA_ALREADY_ENABLED" });
  const reEnroll = await call(c, "/v1/auth/mfa/enroll");
  expect(reEnroll.statusCode).toBe(409);
  expect(reEnroll.json()).toMatchObject({ code: "MFA_ALREADY_ENABLED" });
});

test("enrolling again while pending replaces the secret, and verify without enrollment is 409", async () => {
  const { c } = await registered();
  const none = await call(c, "/v1/auth/mfa/enroll/verify", { code: "123456" });
  expect(none.statusCode).toBe(409);
  expect(none.json()).toMatchObject({ code: "MFA_ENROLLMENT_REQUIRED" });

  const first = (await call(c, "/v1/auth/mfa/enroll")).json().secret;
  const second = (await call(c, "/v1/auth/mfa/enroll")).json().secret;
  expect(second).not.toBe(first);
  const stale = code(first);
  if (![-1, 0, 1].some((o) => code(second, o) === stale)) {
    expect((await call(c, "/v1/auth/mfa/enroll/verify", { code: stale })).statusCode).toBe(401);
  }
  expect((await call(c, "/v1/auth/mfa/enroll/verify", { code: code(second) })).statusCode).toBe(200);
});

test("the MFA routes that need a session answer 401 without one, and every MFA response is no-store", async () => {
  const anon = client();
  const responses = [
    await call(anon, "/v1/auth/mfa/enroll"),
    await call(anon, "/v1/auth/mfa/enroll/verify", { code: "123456" }),
    await call(anon, "/v1/auth/mfa/disable", { password: PASSWORD, code: "123456" }),
  ];
  for (const res of responses) {
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: "UNAUTHENTICATED" });
  }
  responses.push(await call(anon, "/v1/auth/mfa/login", { mfaToken: "unknown", code: "123456" }));
  responses.push(await call(anon, "/v1/auth/mfa/login", { mfaToken: "unknown" }));
  expect(responses.slice(3).map((r) => r.statusCode)).toEqual([401, 400]);
  for (const res of responses) expect(res.headers["cache-control"]).toBe("no-store");
});

test("login for an MFA account answers mfaRequired with a token, sets no cookie and starts no session", async () => {
  const { email, account } = await mfaAccount();
  const sessionsBefore = (await owner.query("SELECT count(*)::int AS n FROM sessions WHERE account_id = $1", [account.id])).rows[0].n;
  const { c, res, mfaToken } = await startLogin(email);
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ mfaRequired: true, mfaToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
  expect(res.headers["set-cookie"]).toBeUndefined();
  expect(res.headers["cache-control"]).toBe("no-store");
  expect(c.cookie).toBeUndefined();

  const sessionsAfter = (await owner.query("SELECT count(*)::int AS n FROM sessions WHERE account_id = $1", [account.id])).rows[0].n;
  expect(sessionsAfter).toBe(sessionsBefore);

  const challenge = await owner.query("SELECT token_hash, attempts, expires_at FROM mfa_challenges WHERE account_id = $1", [account.id]);
  expect(challenge.rows).toHaveLength(1);
  expect(challenge.rows[0]).toMatchObject({ token_hash: sha256(mfaToken), attempts: 0 });
  expect(challenge.rows[0].expires_at.getTime()).toBe(Date.now() + MFA_CHALLENGE_TTL_SECONDS * 1000);

  expect((await auditRows([c.ip])).map((r) => r.event)).toEqual([]);
});

test("mfa/login with a valid code starts a session once; the code and the token cannot be used again", async () => {
  const { email, account, secret } = await mfaAccount();
  const { c, mfaToken } = await startLogin(email);
  const current = code(secret);
  const ok = await call(c, "/v1/auth/mfa/login", { mfaToken, code: current });
  expect(ok.statusCode).toBe(200);
  expect(ok.body).toBe(JSON.stringify({ account }));
  expect(ok.cookies.find((x) => x.name === "session")).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/", maxAge: 2592000 });
  expect((await call(c, "/v1/me", undefined, "GET")).json()).toEqual({ account });
  expect((await owner.query("SELECT 1 FROM mfa_challenges WHERE account_id = $1", [account.id])).rows).toEqual([]);

  // The same token again: the challenge is gone.
  const reusedToken = await call(client(), "/v1/auth/mfa/login", { mfaToken, code: code(secret, 1) });
  expect(reusedToken.statusCode).toBe(401);

  // The same code with a new challenge: replay.
  const second = await startLogin(email);
  const replay = await call(second.c, "/v1/auth/mfa/login", { mfaToken: second.mfaToken, code: current });
  expect(replay.statusCode).toBe(401);
  expect(replay.json()).toMatchObject({ code: "INVALID_CREDENTIALS", detail: "Invalid authentication code" });
  expect(replay.headers["set-cookie"]).toBeUndefined();

  expect(await auditRows([c.ip])).toEqual([{ event: "auth.login.succeeded", actor_account_id: account.id, metadata: { mfa: true } }]);
});

test("two concurrent logins with the same code: exactly one starts a session", async () => {
  const { email, secret } = await mfaAccount();
  const a = await startLogin(email);
  const b = await startLogin(email);
  const current = code(secret);
  const results = await Promise.all([
    call(a.c, "/v1/auth/mfa/login", { mfaToken: a.mfaToken, code: current }),
    call(b.c, "/v1/auth/mfa/login", { mfaToken: b.mfaToken, code: current }),
  ]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 401]);
});

test("one challenge used concurrently with a code and a recovery code completes once and keeps the loser's recovery code", async () => {
  const { email, secret, account, recoveryCodes } = await mfaAccount();
  const { c, mfaToken } = await startLogin(email);
  const results = await Promise.all([
    call(c, "/v1/auth/mfa/login", { mfaToken, code: code(secret) }),
    call({ ip: c.ip }, "/v1/auth/mfa/login", { mfaToken, recoveryCode: recoveryCodes[0]! }),
  ]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 401]);
  const used = await owner.query("SELECT count(*)::int AS n FROM account_recovery_codes WHERE account_id = $1 AND used_at IS NOT NULL", [account.id]);
  expect(used.rows[0].n).toBe(results[1]!.statusCode === 200 ? 1 : 0);
});

test("a recovery code signs in once, in any letter case and with or without the hyphen", async () => {
  const { email, account, recoveryCodes } = await mfaAccount();
  const [first, second] = recoveryCodes as [string, string];

  const one = await startLogin(email);
  const ok = await call(one.c, "/v1/auth/mfa/login", { mfaToken: one.mfaToken, recoveryCode: first });
  expect(ok.statusCode).toBe(200);
  expect(ok.json()).toEqual({ account });
  const rows = await auditRows([one.c.ip]);
  const { rows: used } = await owner.query("SELECT id FROM account_recovery_codes WHERE account_id = $1 AND used_at IS NOT NULL", [account.id]);
  expect(used).toHaveLength(1);
  expect(rows).toEqual([
    { event: "auth.login.succeeded", actor_account_id: account.id, metadata: { mfa: true } },
    { event: "mfa.recovery_used", actor_account_id: account.id, metadata: { recoveryCodeId: used[0].id } },
  ]);

  const two = await startLogin(email);
  const again = await call(two.c, "/v1/auth/mfa/login", { mfaToken: two.mfaToken, recoveryCode: first });
  expect(again.statusCode).toBe(401);
  expect(again.json()).toMatchObject({ code: "INVALID_CREDENTIALS" });

  // The failed attempt did not use up the challenge's other attempts.
  const other = await call(two.c, "/v1/auth/mfa/login", { mfaToken: two.mfaToken, recoveryCode: second.toUpperCase().replace("-", "") });
  expect(other.statusCode).toBe(200);
});

test("five wrong codes delete the challenge, and mfa.login.failed is written once per account and window", async () => {
  const { email, account, secret } = await mfaAccount();
  const { c, mfaToken } = await startLogin(email);
  const bodies = [];
  for (let i = 1; i <= 5; i++) {
    const res = await call(c, "/v1/auth/mfa/login", { mfaToken, code: wrongCode(secret) });
    expect(res.statusCode).toBe(401);
    bodies.push(strip(res.json()));
    const { rows } = await owner.query("SELECT attempts FROM mfa_challenges WHERE token_hash = $1", [sha256(mfaToken)]);
    expect(rows).toEqual(i < 5 ? [{ attempts: i }] : []);
  }
  const late = await call(c, "/v1/auth/mfa/login", { mfaToken, code: code(secret) });
  expect(late.statusCode).toBe(401);
  expect(late.headers["set-cookie"]).toBeUndefined();
  // A wrong code and a token that no longer exists get the same answer.
  expect(new Set([...bodies, strip(late.json())].map((b) => JSON.stringify(b))).size).toBe(1);

  const { rows } = await owner.query("SELECT event, actor_account_id, metadata FROM audit_log WHERE event = 'mfa.login.failed' AND actor_account_id = $1", [account.id]);
  expect(rows).toHaveLength(1);
  expect(rows[0].metadata).toEqual({ challengeId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
});

test("an expired challenge is rejected like an unknown token", async () => {
  const { email, secret, account } = await mfaAccount();
  const { c, mfaToken } = await startLogin(email);
  await owner.query("UPDATE mfa_challenges SET expires_at = $2 WHERE token_hash = $1", [sha256(mfaToken), new Date(Date.now() - 1000)]);
  const expired = await call(c, "/v1/auth/mfa/login", { mfaToken, code: code(secret) });
  const unknown = await call(c, "/v1/auth/mfa/login", { mfaToken: randomBytes(32).toString("base64url"), code: code(secret) });
  for (const res of [expired, unknown]) {
    expect(res.statusCode).toBe(401);
    expect(res.headers["set-cookie"]).toBeUndefined();
  }
  expect(strip(expired.json())).toEqual(strip(unknown.json()));
  // The code was not spent on the expired challenge.
  const fresh = await startLogin(email);
  expect((await call(fresh.c, "/v1/auth/mfa/login", { mfaToken: fresh.mfaToken, code: code(secret) })).json()).toEqual({ account });
  // The expired challenge was cleaned up when the new one was created.
  const { rows } = await owner.query("SELECT 1 FROM mfa_challenges WHERE token_hash = $1", [sha256(mfaToken)]);
  expect(rows).toEqual([]);
});

test("login for an account without MFA is unchanged: same status, body bytes, cookie and audit row", async () => {
  const { email, account } = await registered();
  const c = client();
  const res = await call(c, "/v1/auth/login", { email, password: PASSWORD });
  expect(res.statusCode).toBe(200);
  expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
  expect(res.body).toBe(`{"account":{"id":"${account.id}","role":"client","displayName":"Ana","email":"${email}"}}`);
  expect(res.cookies.filter((x) => x.name === "session")).toEqual([
    { name: "session", value: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), httpOnly: true, sameSite: "Lax", path: "/", maxAge: 2592000 },
  ]);
  expect(res.headers["cache-control"]).toBe("no-store");
  expect(await auditRows([c.ip])).toEqual([{ event: "auth.login.succeeded", actor_account_id: account.id, metadata: {} }]);
  expect((await owner.query("SELECT 1 FROM mfa_challenges WHERE account_id = $1", [account.id])).rows).toEqual([]);
});

test("a wrong password for an MFA account fails exactly like one for an account without MFA", async () => {
  const withMfa = await mfaAccount();
  const without = await registered();
  const a = client();
  const b = client();
  const resA = await call(a, "/v1/auth/login", { email: withMfa.email, password: "wrong password" });
  const resB = await call(b, "/v1/auth/login", { email: without.email, password: "wrong password" });
  for (const res of [resA, resB]) {
    expect(res.statusCode).toBe(401);
    expect(res.headers["content-type"]).toBe("application/problem+json; charset=utf-8");
    expect(res.headers["set-cookie"]).toBeUndefined();
  }
  expect(strip(resA.json())).toEqual(strip(resB.json()));
  expect(Object.keys(resA.headers).sort()).toEqual(Object.keys(resB.headers).sort());
  expect((await auditRows([a.ip])).map((r) => [r.event, r.metadata])).toEqual([["auth.login.failed", { emailSha256: sha256(withMfa.email) }]]);
  expect((await owner.query("SELECT 1 FROM mfa_challenges WHERE account_id = $1", [withMfa.account.id])).rows).toEqual([]);
});

test("disable needs both the password and a current code, then removes the factor, codes and challenges", async () => {
  const { c, email, account, secret } = await mfaAccount();
  await startLogin(email); // leaves an open challenge

  const notEnabled = await call((await registered()).c, "/v1/auth/mfa/disable", { password: PASSWORD, code: "123456" });
  expect(notEnabled.statusCode).toBe(409);
  expect(notEnabled.json()).toMatchObject({ code: "MFA_NOT_ENABLED" });

  const current = code(secret);
  const wrongPassword = await call(c, "/v1/auth/mfa/disable", { password: "wrong password", code: current });
  const wrongCodeRes = await call(c, "/v1/auth/mfa/disable", { password: PASSWORD, code: wrongCode(secret) });
  for (const res of [wrongPassword, wrongCodeRes]) expect(res.statusCode).toBe(401);
  expect(strip(wrongPassword.json())).toEqual(strip(wrongCodeRes.json()));
  expect(wrongPassword.json()).toMatchObject({ code: "INVALID_CREDENTIALS", detail: "Invalid password or authentication code" });
  expect((await owner.query("SELECT status FROM account_mfa WHERE account_id = $1", [account.id])).rows).toEqual([{ status: "active" }]);

  // The wrong-password attempt did not spend the code.
  const ok = await call(c, "/v1/auth/mfa/disable", { password: PASSWORD, code: current });
  expect(ok.statusCode).toBe(204);
  for (const table of ["account_mfa", "account_recovery_codes", "mfa_challenges"]) {
    expect((await owner.query(`SELECT 1 FROM ${table} WHERE account_id = $1`, [account.id])).rows).toEqual([]);
  }
  expect((await auditRows([c.ip])).filter((r) => r.event === "mfa.disabled")).toEqual([{ event: "mfa.disabled", actor_account_id: account.id, metadata: {} }]);

  // Login is the plain flow again.
  const after = await startLogin(email);
  expect(after.res.json()).toEqual({ account });
  expect(after.c.cookie).toBeDefined();
});

test("audit rows of a whole MFA lifecycle hold no secret, code, recovery code or token", async () => {
  const c = client();
  const email = randomEmail();
  const reg = await call(c, "/v1/auth/register", { email, password: PASSWORD, displayName: "Ana", role: "client" });
  accountIds.push(reg.json().account.id);
  const { secret, otpauthUri: uri } = (await call(c, "/v1/auth/mfa/enroll")).json();
  const used: string[] = [code(secret)];
  const { recoveryCodes } = (await call(c, "/v1/auth/mfa/enroll/verify", { code: used[0] })).json();
  nextStep();

  const signIn = { ip: c.ip } as Client;
  const login1 = (await call(signIn, "/v1/auth/login", { email, password: PASSWORD })).json().mfaToken;
  const bad = wrongCode(secret);
  await call(signIn, "/v1/auth/mfa/login", { mfaToken: login1, code: bad });
  await call(signIn, "/v1/auth/mfa/login", { mfaToken: login1, recoveryCode: "zzzzz-zzzzz" });
  used.push(code(secret));
  await call(signIn, "/v1/auth/mfa/login", { mfaToken: login1, code: used[1] });
  const login2 = (await call(signIn, "/v1/auth/login", { email, password: PASSWORD })).json().mfaToken;
  await call(signIn, "/v1/auth/mfa/login", { mfaToken: login2, recoveryCode: recoveryCodes[3] });
  nextStep();
  used.push(code(secret));
  expect((await call(c, "/v1/auth/mfa/disable", { password: PASSWORD, code: used[2] })).statusCode).toBe(204);

  const rows = await auditRows([c.ip]);
  expect(rows.map((r) => r.event)).toEqual([
    "account.registered",
    "mfa.enrolled",
    "mfa.login.failed",
    "auth.login.succeeded",
    "auth.login.succeeded",
    "mfa.recovery_used",
    "mfa.disabled",
  ]);
  const allowedKeys = new Set(["role", "mfa", "challengeId", "recoveryCodeId"]);
  for (const row of rows) for (const key of Object.keys(row.metadata)) expect(allowedKeys.has(key)).toBe(true);
  const metadata = JSON.stringify(rows.map((r) => r.metadata));
  const secrets = [PASSWORD, secret, uri, bad, ...used, login1, login2, sha256(login1), sha256(login2), "zzzzz", ...recoveryCodes, ...recoveryCodes.map(hashRecoveryCode)];
  for (const s of secrets) expect(metadata).not.toContain(s);
});

test("the 31st mfa/login from one address in the window is 429, audited once", async () => {
  const c = client();
  const attempts = await Promise.all(Array.from({ length: 30 }, () => call(c, "/v1/auth/mfa/login", { mfaToken: "unknown", code: "123456" })));
  expect(attempts.map((r) => r.statusCode)).toEqual(Array(30).fill(401));
  for (let i = 0; i < 3; i++) {
    const res = await call(c, "/v1/auth/mfa/login", { mfaToken: "unknown", code: "123456" });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: expect.any(Number) });
    expect(res.headers["retry-after"]).toBe(String(res.json().retryAfterSeconds));
  }
  expect(await auditRows([c.ip])).toEqual([{ event: "auth.rate_limited", actor_account_id: null, metadata: { scope: "mfa-login-ip" } }]);
});

test("enroll/verify and disable share a limit of 10 per address in the window", async () => {
  const { c, secret } = await mfaAccount();
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await call(c, "/v1/auth/mfa/enroll/verify", { code: "123456" })).statusCode);
  for (let i = 0; i < 6; i++) statuses.push((await call(c, "/v1/auth/mfa/disable", { password: "wrong password", code: code(secret) })).statusCode);
  // mfaAccount's own verify was the first request counted.
  expect(statuses).toEqual([409, 409, 409, 409, 409, 409, 401, 401, 401, 429, 429, 429]);
  expect((await auditRows([c.ip])).filter((r) => r.event === "auth.rate_limited")).toEqual([
    { event: "auth.rate_limited", actor_account_id: null, metadata: { scope: "mfa-ip" } },
  ]);
});
