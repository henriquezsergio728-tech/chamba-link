// Calls to the ChambaLink API: the only module with /v1 paths. Each call is written as request("METHOD", "/v1/...")
// with a literal path template, so the tests can list every call and match it against the routes in api/src.
// The session is the httpOnly cookie the API sets, so requests send it with credentials "same-origin" and this code
// never sees or stores it.

import { buildQuery, fillPath } from "./router.js";

export class ApiError extends Error {
  constructor(status, problem) {
    // The problem's detail is English text for developers and is not kept, so it cannot reach the page.
    super(`HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    // RFC 9457 problem details: code is absent on validation errors, which carry errors[] instead.
    this.code = typeof problem?.code === "string" ? problem.code : null;
    this.retryAfterSeconds = Number.isInteger(problem?.retryAfterSeconds) ? problem.retryAfterSeconds : null;
    this.fieldErrors = Array.isArray(problem?.errors) ? problem.errors : [];
  }
}

// Thrown when the request never got an HTTP answer.
export class NetworkError extends Error {
  constructor() {
    super("network");
    this.name = "NetworkError";
  }
}

// path is a template such as "/v1/bookings/:id"; params fill its :names, query becomes the query string.
async function request(method, path, { params, query, body } = {}) {
  let response;
  try {
    response = await fetch(fillPath(path, params) + buildQuery(query), {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: body === undefined ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new NetworkError();
  }
  if (response.status === 204) return null;
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) throw new ApiError(response.status, data);
  return data;
}

export const api = {
  // Account
  me: () => request("GET", "/v1/me"),
  register: (fields) => request("POST", "/v1/auth/register", { body: fields }),
  // Answers {account}, or {mfaRequired: true, mfaToken} for an account with an active second factor.
  login: (email, password) => request("POST", "/v1/auth/login", { body: { email, password } }),
  mfaLogin: (mfaToken, factor) => request("POST", "/v1/auth/mfa/login", { body: { mfaToken, ...factor } }),
  logout: () => request("POST", "/v1/auth/logout"),
  enroll: () => request("POST", "/v1/auth/mfa/enroll"),
  enrollVerify: (code) => request("POST", "/v1/auth/mfa/enroll/verify", { body: { code } }),
  disableMfa: (password, code) => request("POST", "/v1/auth/mfa/disable", { body: { password, code } }),

  // Catalog (public)
  services: (query) => request("GET", "/v1/services", { query }),
  provider: (id) => request("GET", "/v1/providers/:id", { params: { id } }),
  slots: (id, query) => request("GET", "/v1/providers/:id/slots", { params: { id }, query }),

  // Bookings
  createBooking: (fields) => request("POST", "/v1/bookings", { body: fields }),
  bookings: (query) => request("GET", "/v1/bookings", { query }),
  booking: (id) => request("GET", "/v1/bookings/:id", { params: { id } }),
  confirmBooking: (id) => request("POST", "/v1/bookings/:id/confirm", { params: { id } }),
  declineBooking: (id) => request("POST", "/v1/bookings/:id/decline", { params: { id } }),
  cancelBooking: (id) => request("POST", "/v1/bookings/:id/cancel", { params: { id } }),
  completeBooking: (id) => request("POST", "/v1/bookings/:id/complete", { params: { id } }),

  // Provider's own data
  providerProfile: () => request("GET", "/v1/providers/me/profile"),
  saveProviderProfile: (fields) => request("PUT", "/v1/providers/me/profile", { body: fields }),
  myServices: () => request("GET", "/v1/providers/me/services"),
  createService: (fields) => request("POST", "/v1/providers/me/services", { body: fields }),
  updateService: (id, fields) => request("PATCH", "/v1/providers/me/services/:id", { params: { id }, body: fields }),
  deactivateService: (id) => request("DELETE", "/v1/providers/me/services/:id", { params: { id } }),
  availability: () => request("GET", "/v1/providers/me/availability"),
  saveAvailability: (rules) => request("PUT", "/v1/providers/me/availability", { body: { rules } }),
  timeOff: () => request("GET", "/v1/providers/me/time-off"),
  addTimeOff: (start, end) => request("POST", "/v1/providers/me/time-off", { body: { start, end } }),
  deleteTimeOff: (id) => request("DELETE", "/v1/providers/me/time-off/:id", { params: { id } }),
};
