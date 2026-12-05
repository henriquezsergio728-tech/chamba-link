// Rules the API enforces, checked in the page first so the user sees the problem before sending. The API checks them
// again and stays the authority. Pure functions with no DOM access, so the tests import this module.

// Availability: half-hour times, "HH:MM". A rule starts at 00:00 to 23:30 and ends at 00:30 to 24:00 (end of day).
const clock = (minute) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
export const START_TIMES = Array.from({ length: 48 }, (_, i) => clock(i * 30));
export const END_TIMES = Array.from({ length: 48 }, (_, i) => clock((i + 1) * 30));
export const RULES_MAX = 100;

export function clockMinutes(value) {
  const match = String(value).match(/^(\d{2}):(\d{2})$/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : Number.NaN;
}

// Problems in a list of {weekday, start, end}, as [{ index, kind }] where index is the position in the list and kind
// is "order" (does not end after it starts) or "overlap" (overlaps an earlier rule of its weekday). Rules that touch,
// one ending when the next starts, do not overlap, as the API checks when the weekly hours are saved.
export function ruleProblems(rules) {
  const problems = [];
  const valid = [];
  for (const [index, rule] of rules.entries()) {
    const start = clockMinutes(rule.start);
    const end = clockMinutes(rule.end);
    if (!(end > start)) problems.push({ index, kind: "order" });
    else valid.push({ index, weekday: rule.weekday, start, end });
  }
  valid.sort((a, b) => a.weekday - b.weekday || a.start - b.start || a.index - b.index);
  // The latest end so far on the weekday, so a rule inside a long one is caught even after a short one between them.
  let weekday = null;
  let latestEnd = 0;
  for (const cur of valid) {
    if (cur.weekday !== weekday) [weekday, latestEnd] = [cur.weekday, 0];
    if (cur.start < latestEnd) problems.push({ index: cur.index, kind: "overlap" });
    latestEnd = Math.max(latestEnd, cur.end);
  }
  return problems.sort((a, b) => a.index - b.index);
}

// The transitions a party may ask for, mirroring check() in api/src/bookings/routes.ts: confirm and decline by the
// provider from pending; cancel by either party from pending or confirmed, by the client only before the start;
// complete by the provider from confirmed, from the start time on.
export function bookingActions(booking, accountId, now = new Date()) {
  const isProvider = booking.providerId === accountId;
  const isClient = booking.clientId === accountId;
  const started = now.getTime() >= new Date(booking.start).getTime();
  const actions = [];
  if (isProvider && booking.status === "pending") actions.push("confirm", "decline");
  if ((booking.status === "pending" || booking.status === "confirmed") && (isProvider || (isClient && !started))) actions.push("cancel");
  if (isProvider && booking.status === "confirmed" && started) actions.push("complete");
  return actions;
}

// Booking windows for api.slots: at most 14 days each (SLOTS_MAX_RANGE_DAYS), and no further out
// than the 60-day horizon (BOOKING_HORIZON_DAYS), both from api/src/domain.ts.
export const SLOT_WINDOW_DAYS = 14;
export const HORIZON_DAYS = 60;
const DAY_MS = 86_400_000;

export function slotWindow(now, index) {
  const from = new Date(now.getTime() + index * SLOT_WINDOW_DAYS * DAY_MS);
  const limit = now.getTime() + HORIZON_DAYS * DAY_MS;
  const to = new Date(Math.min(from.getTime() + SLOT_WINDOW_DAYS * DAY_MS, limit));
  return { from: from.toISOString(), to: to.toISOString(), last: to.getTime() >= limit };
}

// Client note on a booking: at most 500 characters.
export const NOTE_MAX = 500;
