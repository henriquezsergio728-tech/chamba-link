// Calls to the ChambaLink API. The session is the httpOnly cookie the API sets, so requests send it with
// credentials "same-origin" and this code never sees or stores it.

export class ApiError extends Error {
  constructor(status, problem) {
    super(problem?.detail ?? `HTTP ${status}`);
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

async function request(method, path, body) {
  let response;
  try {
    response = await fetch(path, {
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
  me: () => request("GET", "/v1/me"),
  register: (fields) => request("POST", "/v1/auth/register", fields),
  // Answers {account}, or {mfaRequired: true, mfaToken} for an account with an active second factor.
  login: (email, password) => request("POST", "/v1/auth/login", { email, password }),
  mfaLogin: (mfaToken, factor) => request("POST", "/v1/auth/mfa/login", { mfaToken, ...factor }),
  logout: () => request("POST", "/v1/auth/logout"),
  enroll: () => request("POST", "/v1/auth/mfa/enroll"),
  enrollVerify: (code) => request("POST", "/v1/auth/mfa/enroll/verify", { code }),
  disableMfa: (password, code) => request("POST", "/v1/auth/mfa/disable", { password, code }),
  providerProfile: () => request("GET", "/v1/providers/me/profile"),
};
