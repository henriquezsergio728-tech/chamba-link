import { createHash, randomBytes, randomInt } from "node:crypto";
import { and, eq, gt, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { Queryable } from "../audit.js";
import { accountMfa, accountRecoveryCodes, mfaChallenges } from "../db/schema.js";
import { hashToken } from "./session.js";
import { matchTotp } from "./totp.js";

// A login challenge lives 5 minutes and allows 5 code attempts.
export const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;
export const MFA_MAX_ATTEMPTS = 5;

export const RECOVERY_CODE_COUNT = 10;
// Lower-case letters and digits without 0, o, 1, l and i, which are easy to misread. 31 characters, so a
// 10-character code holds about 49.5 bits.
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

// Formatted as xxxxx-xxxxx for people to copy.
export function generateRecoveryCode() {
  const chars = Array.from({ length: 10 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]);
  return `${chars.slice(0, 5).join("")}-${chars.slice(5).join("")}`;
}

// The hex SHA-256 of the code in lower case without spaces or hyphens, so "ABCDE-FGHJK" and "abcdefghjk" match.
export const hashRecoveryCode = (code: string) => createHash("sha256").update(code.toLowerCase().replace(/[\s-]/g, "")).digest("hex");

// Replaces a pending factor with a new secret. Returns false, writing nothing, if the account's factor is active.
// DELETE and INSERT instead of an upsert, so that the role never needs UPDATE on secret.
export async function startEnrollment(db: Queryable, accountId: string, secret: string) {
  await db.delete(accountMfa).where(and(eq(accountMfa.accountId, accountId), eq(accountMfa.status, "pending")));
  const inserted = await db.insert(accountMfa).values({ accountId, secret }).onConflictDoNothing().returning({ accountId: accountMfa.accountId });
  return inserted.length === 1;
}

export async function findFactor(db: Queryable, accountId: string) {
  const [row] = await db
    .select({ secret: accountMfa.secret, status: accountMfa.status })
    .from(accountMfa)
    .where(eq(accountMfa.accountId, accountId));
  return row;
}

export const hasActiveFactor = async (db: Queryable, accountId: string) => (await findFactor(db, accountId))?.status === "active";

type FactorStatus = "pending" | "active";
export type TotpMatch = { secret: string; step: number; status: FactorStatus };

// Checks a TOTP code against the account's factor in the given status without writing anything. Returns the matched
// step, or null.
export async function matchFactor(db: Queryable, accountId: string, code: string, status: FactorStatus, now = new Date()): Promise<TotpMatch | null> {
  const factor = await findFactor(db, accountId);
  if (!factor || factor.status !== status) return null;
  const step = matchTotp(factor.secret, code, now.getTime());
  return step === null ? null : { secret: factor.secret, step, status };
}

// Records a matched step. The update applies only while the stored step is lower, so of two requests with one code at
// most one succeeds and a code is never accepted twice. It also requires the secret the code was checked against, so
// a factor replaced in between is not touched. Activating a pending factor happens in the same statement.
export async function recordStep(db: Queryable, accountId: string, match: TotpMatch, now = new Date()) {
  const updated = await db
    .update(accountMfa)
    .set(match.status === "pending" ? { lastUsedStep: match.step, status: "active", activatedAt: now } : { lastUsedStep: match.step })
    .where(
      and(
        eq(accountMfa.accountId, accountId),
        eq(accountMfa.status, match.status),
        eq(accountMfa.secret, match.secret),
        or(isNull(accountMfa.lastUsedStep), lt(accountMfa.lastUsedStep, match.step)),
      ),
    )
    .returning({ accountId: accountMfa.accountId });
  return updated.length === 1;
}

export async function useTotp(db: Queryable, accountId: string, code: string, status: FactorStatus, now = new Date()) {
  const match = await matchFactor(db, accountId, code, status, now);
  return match !== null && (await recordStep(db, accountId, match, now));
}

// Stores fresh recovery codes, replacing any the account had, and returns them in plain text for the one response
// that shows them.
export async function replaceRecoveryCodes(db: Queryable, accountId: string) {
  await db.delete(accountRecoveryCodes).where(eq(accountRecoveryCodes.accountId, accountId));
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
  await db.insert(accountRecoveryCodes).values(codes.map((code) => ({ accountId, codeHash: hashRecoveryCode(code) })));
  return codes;
}

// Marks an unused recovery code as used and returns its id, or undefined. used_at IS NULL in the update makes it single use.
export async function useRecoveryCode(db: Queryable, accountId: string, code: string, now = new Date()) {
  const [row] = await db
    .update(accountRecoveryCodes)
    .set({ usedAt: now })
    .where(
      and(
        eq(accountRecoveryCodes.accountId, accountId),
        eq(accountRecoveryCodes.codeHash, hashRecoveryCode(code)),
        isNull(accountRecoveryCodes.usedAt),
      ),
    )
    .returning({ id: accountRecoveryCodes.id });
  return row?.id;
}

// Creates a login challenge and returns its token. Only the token's SHA-256 is stored. The account's expired
// challenges are deleted first, so they do not accumulate.
export async function createChallenge(db: Queryable, accountId: string, now = new Date()) {
  await db.delete(mfaChallenges).where(and(eq(mfaChallenges.accountId, accountId), lte(mfaChallenges.expiresAt, now)));
  const token = randomBytes(32).toString("base64url");
  await db.insert(mfaChallenges).values({
    accountId,
    tokenHash: hashToken(token),
    expiresAt: new Date(now.getTime() + MFA_CHALLENGE_TTL_SECONDS * 1000),
  });
  return token;
}

// Counts an attempt against a live challenge before its code is checked, and returns the challenge, or undefined
// for an unknown, expired or exhausted token. Counting first means concurrent requests cannot together try more
// than MFA_MAX_ATTEMPTS codes.
export async function claimAttempt(db: Queryable, token: string, now = new Date()) {
  const [row] = await db
    .update(mfaChallenges)
    .set({ attempts: sql`${mfaChallenges.attempts} + 1` })
    .where(and(eq(mfaChallenges.tokenHash, hashToken(token)), gt(mfaChallenges.expiresAt, now), lt(mfaChallenges.attempts, MFA_MAX_ATTEMPTS)))
    .returning({ id: mfaChallenges.id, accountId: mfaChallenges.accountId, attempts: mfaChallenges.attempts });
  return row;
}

// Deletes a challenge and reports whether this call deleted it, so a challenge completes at most one login.
export async function deleteChallenge(db: Queryable, id: string) {
  const deleted = await db.delete(mfaChallenges).where(eq(mfaChallenges.id, id)).returning({ id: mfaChallenges.id });
  return deleted.length === 1;
}

// Removes the factor, the recovery codes and any open challenges of an account.
export async function removeFactor(db: Queryable, accountId: string) {
  await db.delete(mfaChallenges).where(eq(mfaChallenges.accountId, accountId));
  await db.delete(accountRecoveryCodes).where(eq(accountRecoveryCodes.accountId, accountId));
  await db.delete(accountMfa).where(eq(accountMfa.accountId, accountId));
}
