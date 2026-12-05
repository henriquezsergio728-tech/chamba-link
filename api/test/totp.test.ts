import { randomBytes } from "node:crypto";
import { expect, test } from "vitest";
import { base32Decode, base32Encode, generateSecret, hotp, matchTotp, otpauthUri, stepAt, totpAt } from "../src/auth/totp.js";

// RFC 6238 Appendix B, SHA-1 rows: the key is the ASCII string "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890", "ascii"));
const RFC_VECTORS: [seconds: number, eightDigits: string][] = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
];

test("the RFC 6238 key encodes to the well-known base32 secret", () => {
  expect(RFC_SECRET).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
});

test.each(RFC_VECTORS)("RFC 6238 SHA-1 vector at T=%i gives %s at 8 digits and its last 6 at 6 digits", (seconds, eight) => {
  const step = stepAt(seconds * 1000);
  expect(totpAt(RFC_SECRET, step, 8)).toBe(eight);
  expect(totpAt(RFC_SECRET, step)).toBe(eight.slice(2));
  expect(matchTotp(RFC_SECRET, eight.slice(2), seconds * 1000)).toBe(step);
});

test("RFC 4226 Appendix D HOTP values for counters 0 to 9", () => {
  const key = Buffer.from("12345678901234567890", "ascii");
  const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
  expect(expected.map((_, counter) => hotp(key, counter))).toEqual(expected);
});

// Six-digit codes of different steps collide with probability 1e-6 per pair. A code is only expected to be rejected
// at a time when no step in that time's window happens to produce the same code.
const windowProduces = (secret: string, code: string, nowMs: number) => [-1, 0, 1].some((o) => totpAt(secret, stepAt(nowMs) + o) === code);

test("a code is accepted one step either side of now and rejected two or more steps away", () => {
  const secret = RFC_SECRET;
  const now = 1_111_111_111_000;
  const current = stepAt(now);
  for (const offset of [-1, 0, 1]) expect(matchTotp(secret, totpAt(secret, current + offset), now)).toBe(current + offset);
  for (const offset of [-3, -2, 2, 3]) {
    const code = totpAt(secret, current + offset);
    expect(windowProduces(secret, code, now)).toBe(false);
    expect(matchTotp(secret, code, now)).toBeNull();
  }
});

test("the window follows the 30-second step boundaries", () => {
  const secret = generateSecret();
  const stepStart = 1_800_000_000_000; // a multiple of 30 000
  const code = totpAt(secret, stepAt(stepStart));
  // Valid from the start of the step before its own to the end of the step after it.
  expect(matchTotp(secret, code, stepStart - 30_000)).toBe(stepAt(stepStart));
  expect(matchTotp(secret, code, stepStart + 59_999)).toBe(stepAt(stepStart));
  for (const outside of [stepStart - 30_001, stepStart + 60_000]) {
    if (!windowProduces(secret, code, outside)) expect(matchTotp(secret, code, outside)).toBeNull();
  }
});

test.each([["12345"], ["1234567"], ["12345a"], [" 123456"], [""]])("a code that is not six digits (%j) is rejected", (code) => {
  expect(matchTotp(generateSecret(), code, Date.now())).toBeNull();
});

test("RFC 4648 base32 vectors, without padding", () => {
  const vectors: [string, string][] = [
    ["", ""],
    ["f", "MY"],
    ["fo", "MZXQ"],
    ["foo", "MZXW6"],
    ["foob", "MZXW6YQ"],
    ["fooba", "MZXW6YTB"],
    ["foobar", "MZXW6YTBOI"],
  ];
  for (const [plain, encoded] of vectors) {
    expect(base32Encode(Buffer.from(plain))).toBe(encoded);
    expect(base32Decode(encoded).toString()).toBe(plain);
  }
});

test("base32 round-trips random bytes of every length up to 40, and decoding accepts lower case and padding", () => {
  for (let length = 0; length <= 40; length++) {
    const bytes = randomBytes(length);
    const encoded = base32Encode(bytes);
    expect(encoded).toMatch(/^[A-Z2-7]*$/);
    expect(base32Decode(encoded).equals(bytes)).toBe(true);
    expect(base32Decode(encoded.toLowerCase()).equals(bytes)).toBe(true);
  }
  expect(base32Decode("MZXW6===").toString()).toBe("foo");
  expect(() => base32Decode("MZXW1")).toThrow(/invalid base32/);
});

test("a generated secret is 20 random bytes as 32 base32 characters", () => {
  const a = generateSecret();
  const b = generateSecret();
  expect(a).toMatch(/^[A-Z2-7]{32}$/);
  expect(base32Decode(a)).toHaveLength(20);
  expect(a).not.toBe(b);
});

test("the otpauth URI names the issuer, the URL-encoded account and the parameters", () => {
  expect(otpauthUri("JBSWY3DPEHPK3PXP", "ana+mfa@example.test")).toBe(
    "otpauth://totp/ChambaLink:ana%2Bmfa%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=ChambaLink&algorithm=SHA1&digits=6&period=30",
  );
});
