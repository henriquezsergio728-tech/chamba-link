// Prices, durations, dates and links. Pure functions with no DOM access, so the tests import this module.

// Postgres integer range, the API's maximum for priceFromCents.
export const PRICE_MAX_CENTS = 2_147_483_647;

// "25", "25.5", "25.50" or "25,50" in currency units -> 2550 cents, using integer arithmetic on the digits only.
// "" -> null (no price, "A convenir"). Returns { ok: true, cents } or { ok: false, reason: "format" | "range" }.
export function parsePriceToCents(text) {
  const value = String(text ?? "").trim();
  if (value === "") return { ok: true, cents: null };
  const match = value.match(/^(\d{1,10})(?:[.,](\d{1,2}))?$/);
  if (!match) return { ok: false, reason: "format" };
  const cents = Number.parseInt(match[1], 10) * 100 + Number.parseInt((match[2] ?? "").padEnd(2, "0"), 10);
  if (!Number.isSafeInteger(cents) || cents > PRICE_MAX_CENTS) return { ok: false, reason: "range" };
  return { ok: true, cents };
}

// 2550 -> "25.50", for a form field. null -> "".
export function centsToInput(cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) return "";
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

// 2550, "USD" -> "US$25.50" in es-SV. The amount goes to Intl as a decimal string, so no floating point is involved.
// null -> "A convenir".
export function formatPrice(cents, currency) {
  if (cents === null || cents === undefined) return "A convenir";
  if (!Number.isSafeInteger(cents) || cents < 0) return "";
  const amount = centsToInput(cents);
  try {
    return new Intl.NumberFormat("es-SV", { style: "currency", currency }).format(amount);
  } catch {
    return `${amount} ${String(currency ?? "")}`.trim();
  }
}

// The durations the API accepts: 30 to 480 minutes in steps of 30 (api/src/domain.ts).
export const DURATIONS = Array.from({ length: 16 }, (_, i) => (i + 1) * 30);

// 90 -> "1 h 30 min"
export function formatDuration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

// A link the API returned, accepted only when it parses as an https URL.
export function httpsUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

// "+503 7000-0000" -> "+50370000000". The API accepts ^\+[1-9][0-9]{7,14}$.
export const E164 = /^\+[1-9][0-9]{7,14}$/;
export const normalizePhone = (text) => String(text ?? "").replace(/[\s().-]/g, "");

// Dates. The API answers ISO 8601 with an offset; everything is shown in the timezone the API names.

const formatters = new Map();
function formatter(timeZone, options) {
  const key = `${timeZone}|${JSON.stringify(options)}`;
  if (!formatters.has(key)) formatters.set(key, new Intl.DateTimeFormat("es-SV", { ...options, timeZone }));
  return formatters.get(key);
}

// Throws a RangeError for a name Intl does not know, so callers can check a timezone the API returned.
export const assertTimeZone = (timeZone) => void new Intl.DateTimeFormat("en-US", { timeZone });

const asDate = (iso) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
};

export function formatDateTime(iso, timeZone) {
  const date = asDate(iso);
  return date ? formatter(timeZone, { dateStyle: "full", timeStyle: "short" }).format(date) : String(iso);
}

export function formatTime(iso, timeZone) {
  const date = asDate(iso);
  return date ? formatter(timeZone, { hour: "numeric", minute: "2-digit" }).format(date) : String(iso);
}

export function formatDay(iso, timeZone) {
  const date = asDate(iso);
  return date ? formatter(timeZone, { weekday: "long", day: "numeric", month: "long" }).format(date) : String(iso);
}

// The calendar day of an instant in a timezone, as YYYY-MM-DD.
export function dayKey(date, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// Slots [{start, end}] grouped by their local day, in order: [{ key: "2026-12-07", slots: [...] }].
export function groupSlotsByDay(slots, timeZone) {
  const groups = [];
  for (const slot of [...slots].sort((a, b) => new Date(a.start) - new Date(b.start))) {
    const date = asDate(slot.start);
    if (!date) continue;
    const key = dayKey(date, timeZone);
    if (groups.at(-1)?.key !== key) groups.push({ key, slots: [] });
    groups.at(-1).slots.push(slot);
  }
  return groups;
}

// The offset of a timezone from UTC at an instant, in minutes, e.g. -360 for America/El_Salvador.
export function offsetMinutes(date, timeZone) {
  const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(date).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const match = name.match(/^GMT([+-])(\d{2}):(\d{2})$/);
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === "-" ? -minutes : minutes;
}

// A datetime-local value ("2026-12-10T08:00"), read as wall-clock time in timeZone, -> the instant as ISO 8601 UTC.
// null when the value is not a complete date and time.
export function localInputToIso(value, timeZone) {
  const match = String(value ?? "").match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) return null;
  const [y, mo, d, h, mi] = match.slice(1).map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  // Two passes, so a timezone whose offset changes between the guess and the answer still lands on the wall time.
  let instant = wall - offsetMinutes(new Date(wall), timeZone) * 60_000;
  instant = wall - offsetMinutes(new Date(instant), timeZone) * 60_000;
  return new Date(instant).toISOString();
}

// An instant -> a datetime-local value in timeZone, e.g. for the min attribute.
export function isoToLocalInput(iso, timeZone) {
  const date = asDate(iso);
  if (!date) return "";
  const local = new Date(date.getTime() + offsetMinutes(date, timeZone) * 60_000).toISOString();
  return local.slice(0, 16);
}

// The wall-clock time an API timestamp carries, e.g. "2026-11-03T09:00:00-06:00" -> martes, 3 de noviembre de 2026,
// 9:00. Booking responses name no timezone, but give local times with the API's offset, so the digits are shown as sent.
export function formatWallClock(iso, options = { dateStyle: "full", timeStyle: "short" }) {
  const match = String(iso ?? "").match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!match) return String(iso ?? "");
  const [y, mo, d, h, mi] = match.slice(1).map(Number);
  return formatter("UTC", options).format(new Date(Date.UTC(y, mo - 1, d, h, mi)));
}
