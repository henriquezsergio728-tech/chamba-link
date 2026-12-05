// Spanish messages for the API's error codes. No DOM access, so the tests import this module directly.

// INVALID_CREDENTIALS means a different thing on each route, so its text depends on what the user just sent.
export const INVALID_CREDENTIALS_BY_CONTEXT = {
  login: "El correo o la contraseña no son correctos.",
  mfa: "El código no es válido. Revisá que sea el más reciente, o volvé a ingresar si ya intentaste varias veces.",
  enroll: "El código no es válido. Revisá que la hora de tu teléfono esté bien y probá con el código nuevo.",
  disable: "La contraseña o el código no son correctos.",
};

export const CODE_MESSAGES = {
  INVALID_CREDENTIALS: INVALID_CREDENTIALS_BY_CONTEXT.login,
  UNAUTHENTICATED: "Tu sesión terminó. Ingresá de nuevo.",
  EMAIL_TAKEN: "Ya existe una cuenta con ese correo. Ingresá con él o usá otro.",
  RATE_LIMITED: "Hiciste demasiados intentos.",
  MFA_ALREADY_ENABLED: "La verificación en dos pasos ya está activada.",
  MFA_NOT_ENABLED: "La verificación en dos pasos no está activada.",
  MFA_ENROLLMENT_REQUIRED: "La activación venció o no empezó. Tocá de nuevo «Activar verificación en dos pasos».",
  PROFILE_NOT_FOUND: "Todavía no tenés un perfil de proveedor.",
  FORBIDDEN: "Tu tipo de cuenta no puede usar esta parte.",
};

export const GENERIC_MESSAGE = "Algo salió mal. Probá de nuevo en un momento.";
export const NETWORK_MESSAGE = "No pudimos conectar con ChambaLink. Revisá tu conexión y probá de nuevo.";

// Validation errors (400) carry errors[] with paths such as body/email instead of a code.
const FIELD_LABELS = {
  "body/email": "el correo",
  "body/password": "la contraseña",
  "body/displayName": "el nombre",
  "body/role": "el tipo de cuenta",
  "body/code": "el código",
  "body/recoveryCode": "el código de recuperación",
  "body/mfaToken": "la verificación",
};

export function retryText(seconds) {
  if (seconds < 60) return `Esperá ${seconds} ${seconds === 1 ? "segundo" : "segundos"} y probá de nuevo.`;
  const minutes = Math.ceil(seconds / 60);
  return `Esperá ${minutes} ${minutes === 1 ? "minuto" : "minutos"} y probá de nuevo.`;
}

// The text for an error from api.js. context picks the meaning of INVALID_CREDENTIALS.
export function messageFor(error, context = "login") {
  if (error?.name === "NetworkError") return NETWORK_MESSAGE;
  if (error?.name !== "ApiError") return GENERIC_MESSAGE;
  if (error.code === "INVALID_CREDENTIALS") return INVALID_CREDENTIALS_BY_CONTEXT[context] ?? CODE_MESSAGES.INVALID_CREDENTIALS;
  if (error.code === "RATE_LIMITED") {
    return error.retryAfterSeconds ? `${CODE_MESSAGES.RATE_LIMITED} ${retryText(error.retryAfterSeconds)}` : CODE_MESSAGES.RATE_LIMITED;
  }
  if (error.code && Object.hasOwn(CODE_MESSAGES, error.code)) return CODE_MESSAGES[error.code];
  if (error.status === 400 && error.fieldErrors.length > 0) {
    const fields = [...new Set(error.fieldErrors.map((e) => FIELD_LABELS[e.path]).filter(Boolean))];
    return fields.length > 0 ? `Revisá ${fields.join(", ")}.` : "Revisá los datos e intentá de nuevo.";
  }
  return GENERIC_MESSAGE;
}
