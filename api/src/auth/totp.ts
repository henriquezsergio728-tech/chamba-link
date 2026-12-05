import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// TOTP (RFC 6238) over HOTP (RFC 4226) with HMAC-SHA1, 6 digits and a 30-second step: what authenticator apps
// assume when an otpauth URI names nothing else. Pure functions of their arguments; the clock is passed in.
export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
// Steps accepted on either side of the current one, for clock drift between the server and the device.
export const TOTP_WINDOW = 1;
export const SECRET_BYTES = 20;
export const ISSUER = "ChambaLink";

// RFC 4648 base32 alphabet. Secrets are written without padding, as otpauth URIs expect.
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array) {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

// Accepts lower case and trailing padding. Throws on any other character.
export function base32Decode(text: string) {
  const clean = text.toUpperCase().replace(/=+$/, "");
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index === -1) throw new Error("invalid base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
    value &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

// A new shared secret: 20 random bytes, the HMAC-SHA1 key size RFC 4226 recommends, as base32.
export const generateSecret = () => base32Encode(randomBytes(SECRET_BYTES));

// The step that contains a Unix time in milliseconds.
export const stepAt = (nowMs: number) => Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);

// RFC 4226 section 5.3: HMAC-SHA1 of the 8-byte big-endian counter, dynamic truncation, modulo 10^digits.
export function hotp(key: Uint8Array, counter: number, digits = TOTP_DIGITS) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", key).update(message).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return binary.toString().padStart(digits, "0");
}

export const totpAt = (secret: string, step: number, digits = TOTP_DIGITS) => hotp(base32Decode(secret), step, digits);

// Returns the step whose code matches, within TOTP_WINDOW steps of now, or null. Every candidate is compared with
// timingSafeEqual and none returns early, so the time taken does not depend on which step, if any, matched.
export function matchTotp(secret: string, code: string, nowMs: number) {
  if (!/^[0-9]{6}$/.test(code)) return null;
  const key = base32Decode(secret);
  const given = Buffer.from(code);
  const current = stepAt(nowMs);
  let matched: number | null = null;
  for (let step = current - TOTP_WINDOW; step <= current + TOTP_WINDOW; step++) {
    if (timingSafeEqual(Buffer.from(hotp(key, step)), given) && matched === null) matched = step;
  }
  return matched;
}

// The provisioning URI that authenticator apps read from a QR code. The label is issuer:account, each URL-encoded.
export function otpauthUri(secret: string, account: string) {
  const label = `${encodeURIComponent(ISSUER)}:${encodeURIComponent(account)}`;
  const query = `secret=${secret}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
  return `otpauth://totp/${label}?${query}`;
}
