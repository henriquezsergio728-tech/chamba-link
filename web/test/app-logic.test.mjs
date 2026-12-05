// Unit tests for the app's pure modules. They run in Node with no DOM; none of these modules touches document.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BOOKING_HORIZON_DAYS, CATEGORIES, CURRENCY as API_CURRENCY, DEPARTMENTS, SERVICE_DURATION_MAX_MINUTES, SERVICE_DURATION_MIN_MINUTES, SLOTS_MAX_RANGE_DAYS, SLOT_STEP_MINUTES } from "../../api/src/domain.ts";
import { CATEGORY_STYLES, STATUS_LABELS as BRAND_STATUS_LABELS } from "../src/brand/categories.ts";
import { DURATIONS, PRICE_MAX_CENTS, centsToInput, formatPrice, groupSlotsByDay, httpsUrl, isoToLocalInput, localInputToIso, normalizePhone, E164, formatWallClock } from "../public/app/format.js";
import { CATEGORY_LABELS, CURRENCY, DEPARTMENT_LABELS, STATUS_LABELS } from "../public/app/labels.js";
import { buildHash, buildQuery, fillPath, isUuid, matchRoute, parseHash } from "../public/app/router.js";
import { END_TIMES, HORIZON_DAYS, NOTE_MAX, SLOT_WINDOW_DAYS, START_TIMES, bookingActions, ruleProblems, slotWindow } from "../public/app/rules.js";
import { parsePriceToCents } from "../public/app/format.js";

const TZ = "America/El_Salvador";

test("labels mirror the API's enumerations and the brand labels", () => {
  assert.deepEqual(Object.keys(CATEGORY_LABELS).sort(), [...CATEGORIES].sort());
  for (const [category, style] of Object.entries(CATEGORY_STYLES)) assert.equal(CATEGORY_LABELS[category], style.label);
  assert.deepEqual(Object.keys(DEPARTMENT_LABELS), [...DEPARTMENTS]);
  assert.deepEqual(STATUS_LABELS, BRAND_STATUS_LABELS);
  assert.equal(CURRENCY, API_CURRENCY);
});

test("rule constants mirror api/src/domain.ts", () => {
  assert.equal(SLOT_WINDOW_DAYS, SLOTS_MAX_RANGE_DAYS);
  assert.equal(HORIZON_DAYS, BOOKING_HORIZON_DAYS);
  assert.deepEqual(DURATIONS, Array.from({ length: (SERVICE_DURATION_MAX_MINUTES - SERVICE_DURATION_MIN_MINUTES) / SLOT_STEP_MINUTES + 1 }, (_, i) => SERVICE_DURATION_MIN_MINUTES + i * SLOT_STEP_MINUTES));
  assert.equal(NOTE_MAX, 500);
});

test("price text to cents uses the digits only, with no floating-point error", () => {
  const ok = (text, cents) => assert.deepEqual(parsePriceToCents(text), { ok: true, cents }, text);
  ok("", null);
  ok("   ", null);
  ok("25", 2500);
  ok("25.5", 2550);
  ok("25.50", 2550);
  ok("25,05", 2505);
  ok("0.29", 29); // 0.29 * 100 is 28.999999999999996 in floating point
  ok("1.15", 115); // 1.15 * 100 is 114.99999999999999
  ok("0", 0);
  ok(" 7 ", 700);
  ok("21474836.47", PRICE_MAX_CENTS);
  for (const bad of ["abc", "-5", "1.234", "1e3", "12.", ".5", "1 000", "$5", "5.5.5"]) assert.deepEqual(parsePriceToCents(bad), { ok: false, reason: "format" }, bad);
  assert.deepEqual(parsePriceToCents("21474836.48"), { ok: false, reason: "range" });
  assert.deepEqual(parsePriceToCents("9999999999"), { ok: false, reason: "range" });
});

test("cents back to text and to a price", () => {
  assert.equal(centsToInput(2550), "25.50");
  assert.equal(centsToInput(5), "0.05");
  assert.equal(centsToInput(null), "");
  for (const cents of [0, 1, 29, 115, 2550, 999999, PRICE_MAX_CENTS]) assert.equal(parsePriceToCents(centsToInput(cents)).cents, cents);
  assert.equal(formatPrice(null, "USD"), "A convenir");
  assert.match(formatPrice(2550, "USD"), /25\.50/);
  assert.match(formatPrice(115, "USD"), /1\.15/);
  assert.match(formatPrice(2550, "not a currency"), /25\.50/);
});

test("slots are grouped by their day in the API's timezone, in order", () => {
  const slots = [
    { start: "2026-12-08T09:00:00-06:00", end: "2026-12-08T10:00:00-06:00" },
    { start: "2026-12-07T23:30:00-06:00", end: "2026-12-08T00:30:00-06:00" }, // 05:30Z on the 8th, but the 7th locally
    { start: "2026-12-07T08:00:00-06:00", end: "2026-12-07T09:00:00-06:00" },
    { start: "2026-12-08T00:00:00-06:00", end: "2026-12-08T01:00:00-06:00" },
  ];
  const groups = groupSlotsByDay(slots, TZ);
  assert.deepEqual(
    groups.map((g) => [g.key, g.slots.map((s) => s.start.slice(11, 16))]),
    [
      ["2026-12-07", ["08:00", "23:30"]],
      ["2026-12-08", ["00:00", "09:00"]],
    ],
  );
  // The same instants grouped in UTC fall on other days.
  assert.deepEqual(
    groupSlotsByDay(slots, "UTC").map((g) => g.key),
    ["2026-12-07", "2026-12-08"],
  );
  assert.equal(groupSlotsByDay(slots, "UTC")[1].slots.length, 3);
  assert.deepEqual(groupSlotsByDay([], TZ), []);
});

test("availability: rules that end before they start, and overlaps within a weekday, are found", () => {
  assert.deepEqual(ruleProblems([]), []);
  assert.deepEqual(ruleProblems([{ weekday: 1, start: "08:00", end: "12:00" }, { weekday: 1, start: "12:00", end: "24:00" }]), [], "touching rules do not overlap");
  assert.deepEqual(ruleProblems([{ weekday: 1, start: "08:00", end: "12:00" }, { weekday: 2, start: "09:00", end: "10:00" }]), [], "other weekday");
  assert.deepEqual(ruleProblems([{ weekday: 1, start: "08:00", end: "08:00" }]), [{ index: 0, kind: "order" }]);
  assert.deepEqual(ruleProblems([{ weekday: 1, start: "10:00", end: "09:30" }]), [{ index: 0, kind: "order" }]);
  assert.deepEqual(ruleProblems([{ weekday: 3, start: "08:00", end: "12:00" }, { weekday: 3, start: "11:30", end: "13:00" }]), [{ index: 1, kind: "overlap" }]);
  // Listed out of order: the later-starting rule is reported.
  assert.deepEqual(ruleProblems([{ weekday: 3, start: "11:30", end: "13:00" }, { weekday: 3, start: "08:00", end: "12:00" }]), [{ index: 0, kind: "overlap" }]);
  // A rule inside a long one is caught even with a short rule between them.
  assert.deepEqual(
    ruleProblems([{ weekday: 0, start: "08:00", end: "18:00" }, { weekday: 0, start: "09:00", end: "10:00" }, { weekday: 0, start: "11:00", end: "12:00" }]).map((p) => p.index),
    [1, 2],
  );
  assert.equal(START_TIMES.length, 48);
  assert.equal(START_TIMES[0], "00:00");
  assert.equal(START_TIMES.at(-1), "23:30");
  assert.equal(END_TIMES[0], "00:30");
  assert.equal(END_TIMES.at(-1), "24:00");
  for (const t of START_TIMES) assert.match(t, /^([01][0-9]|2[0-3]):(00|30)$/);
  for (const t of END_TIMES) assert.match(t, /^(([01][0-9]|2[0-3]):(00|30)|24:00)$/);
});

test("hash routes parse into a path, segments and a query", () => {
  assert.deepEqual(parseHash(""), { path: "/", segments: [], query: {} });
  assert.deepEqual(parseHash("#/"), { path: "/", segments: [], query: {} });
  assert.deepEqual(parseHash("#/bookings?status=pending"), { path: "/bookings", segments: ["bookings"], query: { status: "pending" } });
  assert.deepEqual(parseHash("#/?q=tubo%20roto&category=plumbing"), { path: "/", segments: [], query: { q: "tubo roto", category: "plumbing" } });
  assert.deepEqual(parseHash("#//provider//abc/").segments, ["provider", "abc"]);
  assert.deepEqual(parseHash("#/a?x=1&x=2").query, { x: "1" });
  assert.equal(parseHash("#/%E0%A4%A").path, "/%E0%A4%A", "a malformed escape is kept as written");
  const odd = parseHash("#/?constructor=1&__proto__=2").query;
  assert.deepEqual(odd, { constructor: "1" });
  assert.equal(Object.getPrototypeOf(odd), Object.prototype);
});

test("routes match literal segments before parameters, by list order", () => {
  const routes = [{ pattern: "/" }, { pattern: "/provider/profile" }, { pattern: "/provider/:id" }, { pattern: "/book/:providerId/:serviceId" }];
  assert.equal(matchRoute(routes, "/").route.pattern, "/");
  assert.equal(matchRoute(routes, "/provider/profile").route.pattern, "/provider/profile");
  assert.deepEqual(matchRoute(routes, "/provider/abc").params, { id: "abc" });
  assert.deepEqual(matchRoute(routes, "/book/a/b").params, { providerId: "a", serviceId: "b" });
  assert.equal(matchRoute(routes, "/book/a"), null);
  assert.equal(matchRoute(routes, "/nope"), null);
  assert.ok(isUuid("0b6c3a52-5f0e-4c1e-9d1a-2f3b4c5d6e7f"));
  assert.ok(!isUuid("profile"));
  assert.ok(!isUuid("0b6c3a52-5f0e-4c1e-9d1a-2f3b4c5d6e7f/x"));
});

test("query strings leave out empty values and encode the rest", () => {
  assert.equal(buildQuery({}), "");
  assert.equal(buildQuery({ category: "", department: undefined, q: null }), "");
  assert.equal(buildQuery({ category: "plumbing", q: "tubo roto & más" }), "?category=plumbing&q=tubo+roto+%26+m%C3%A1s");
  assert.equal(buildQuery({ limit: 0 }), "?limit=0");
  assert.equal(buildHash("/bookings", { status: "pending" }), "#/bookings?status=pending");
  assert.equal(buildHash("/", {}), "#/");
  // A built hash parses back to the same values.
  assert.deepEqual(parseHash(buildHash("/", { q: "a/b?c=d#e" })).query, { q: "a/b?c=d#e" });
});

test("path templates are filled with encoded values, and a missing value throws", () => {
  assert.equal(fillPath("/v1/bookings/:id/confirm", { id: "abc" }), "/v1/bookings/abc/confirm");
  assert.equal(fillPath("/v1/providers/:id", { id: "../me" }), "/v1/providers/..%2Fme");
  assert.equal(fillPath("/v1/services"), "/v1/services");
  assert.throws(() => fillPath("/v1/bookings/:id", {}));
});

test("booking actions follow the API's transition rules", () => {
  const now = new Date("2026-12-05T12:00:00-06:00");
  const future = "2026-12-06T09:00:00-06:00";
  const past = "2026-12-04T09:00:00-06:00";
  const b = (status, start) => ({ status, start, providerId: "p", clientId: "c" });
  assert.deepEqual(bookingActions(b("pending", future), "p", now), ["confirm", "decline", "cancel"]);
  assert.deepEqual(bookingActions(b("pending", future), "c", now), ["cancel"]);
  assert.deepEqual(bookingActions(b("pending", past), "c", now), [], "a client cancels only before the start");
  assert.deepEqual(bookingActions(b("confirmed", future), "p", now), ["cancel"]);
  assert.deepEqual(bookingActions(b("confirmed", past), "p", now), ["cancel", "complete"]);
  assert.deepEqual(bookingActions(b("confirmed", past), "c", now), []);
  for (const status of ["declined", "cancelled", "expired", "completed"]) {
    assert.deepEqual(bookingActions(b(status, past), "p", now), [], status);
    assert.deepEqual(bookingActions(b(status, future), "c", now), [], status);
  }
  assert.deepEqual(bookingActions(b("pending", future), "someone-else", now), []);
});

test("slot windows are 14 days at most and stop at the 60-day horizon", () => {
  const now = new Date("2026-12-05T12:00:00Z");
  const days = (w) => (Date.parse(w.to) - Date.parse(w.from)) / 86_400_000;
  assert.deepEqual(slotWindow(now, 0), { from: "2026-12-05T12:00:00.000Z", to: "2026-12-19T12:00:00.000Z", last: false });
  assert.equal(days(slotWindow(now, 3)), 14);
  assert.equal(slotWindow(now, 3).last, false);
  assert.equal(days(slotWindow(now, 4)), 4);
  assert.equal(slotWindow(now, 4).last, true);
  assert.equal(slotWindow(now, 4).to, "2027-02-03T12:00:00.000Z");
});

test("datetime-local values convert with the API's timezone, not the machine's", () => {
  assert.equal(localInputToIso("2026-12-10T08:00", TZ), "2026-12-10T14:00:00.000Z");
  assert.equal(localInputToIso("2026-12-31T23:30", TZ), "2027-01-01T05:30:00.000Z");
  // A timezone with daylight saving time: the offset of the date itself is used.
  assert.equal(localInputToIso("2026-07-01T08:00", "America/New_York"), "2026-07-01T12:00:00.000Z");
  assert.equal(localInputToIso("2026-12-01T08:00", "America/New_York"), "2026-12-01T13:00:00.000Z");
  assert.equal(localInputToIso("", TZ), null);
  assert.equal(localInputToIso("2026-12-10", TZ), null);
  assert.equal(isoToLocalInput("2026-12-10T14:00:00.000Z", TZ), "2026-12-10T08:00");
  assert.equal(isoToLocalInput(localInputToIso("2026-03-08T09:30", "America/New_York"), "America/New_York"), "2026-03-08T09:30");
});

test("API timestamps are shown with the wall-clock time they carry", () => {
  assert.match(formatWallClock("2026-11-03T09:00:00-06:00"), /3 de noviembre de 2026.*9:00/);
  assert.match(formatWallClock("2026-11-03T23:30:00-06:00"), /3 de noviembre.*23:30|3 de noviembre.*11:30/);
  assert.equal(formatWallClock("not a date"), "not a date");
});

test("links from the API are used only when they are https URLs; phone numbers normalize to E.164", () => {
  assert.equal(httpsUrl("https://wa.me/50370000000?text=Hola"), "https://wa.me/50370000000?text=Hola");
  for (const bad of ["http://wa.me/1", "javascript:alert(1)", "data:text/html,x", "//wa.me/1", "wa.me/1", "", null, 42]) assert.equal(httpsUrl(bad), null, String(bad));
  assert.equal(normalizePhone(" +503 7000-0000 "), "+50370000000");
  assert.match(normalizePhone("+503 7000-0000"), E164);
  assert.doesNotMatch(normalizePhone("7000-0000"), E164);
  assert.doesNotMatch(normalizePhone("+0 7000 0000"), E164);
});
