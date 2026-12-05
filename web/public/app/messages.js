// Spanish messages for the API's error codes. No DOM access, so the tests import this module directly.
// The server's `detail` is never shown: api.js does not keep it, and every message here is written for the user.

// The text of each code where its meaning does not depend on the view.
export const CODE_MESSAGES = {
  INVALID_CREDENTIALS: "El correo o la contraseña no son correctos.",
  UNAUTHENTICATED: "Tu sesión terminó. Ingresá de nuevo.",
  EMAIL_TAKEN: "Ya existe una cuenta con ese correo. Ingresá con él o usá otro.",
  RATE_LIMITED: "Hiciste demasiados intentos.",
  MFA_ALREADY_ENABLED: "La verificación en dos pasos ya está activada.",
  MFA_NOT_ENABLED: "La verificación en dos pasos no está activada.",
  MFA_ENROLLMENT_REQUIRED: "La activación venció o no empezó. Tocá de nuevo «Activar verificación en dos pasos».",
  FORBIDDEN: "Tu tipo de cuenta no puede usar esta parte.",
  NOT_FOUND: "No encontramos lo que buscabas.",
  INVALID_CURSOR: "La lista cambió mientras la mirabas. Volvé a cargarla desde el principio.",
  PROFILE_NOT_FOUND: "Todavía no tenés un perfil de proveedor.",
  PROFILE_REQUIRED: "Primero creá tu perfil de proveedor, en «Perfil».",
  INVALID_RANGE: "El final tiene que ser después del inicio.",
  INVALID_RULE: "Cada horario tiene que terminar después de empezar.",
  OVERLAPPING_RULES: "Hay horarios del mismo día que se cruzan.",
  START_MISALIGNED: "Ese horario no empieza en punto ni a la media hora. Elegí otro de la lista.",
  OUTSIDE_HORIZON: "Solo se puede reservar desde una hora antes hasta 60 días adelante. Elegí otro horario.",
  OUTSIDE_AVAILABILITY: "El proveedor ya no atiende en ese horario. Elegí otro.",
  TIME_OFF: "El proveedor no está disponible en ese horario. Elegí otro.",
  SLOT_TAKEN: "Alguien acaba de reservar ese horario. Elegí otro de la lista actualizada.",
  INVALID_TRANSITION: "La cita cambió de estado y ya no permite esa acción. Te mostramos cómo está ahora.",
};

// Codes whose meaning depends on what the user just did. The key is the context a view passes to messageFor.
export const CONTEXT_MESSAGES = {
  login: { INVALID_CREDENTIALS: CODE_MESSAGES.INVALID_CREDENTIALS },
  mfa: { INVALID_CREDENTIALS: "El código no es válido. Revisá que sea el más reciente, o volvé a ingresar si ya intentaste varias veces." },
  enroll: { INVALID_CREDENTIALS: "El código no es válido. Revisá que la hora de tu teléfono esté bien y probá con el código nuevo." },
  disable: { INVALID_CREDENTIALS: "La contraseña o el código no son correctos." },
  provider: { NOT_FOUND: "No encontramos a este proveedor. Puede que haya dejado de ofrecer servicios." },
  slots: {
    NOT_FOUND: "Este servicio ya no está disponible con este proveedor.",
    INVALID_RANGE: "No pudimos pedir los horarios de esas fechas. Volvé a la primera semana.",
  },
  book: {
    NOT_FOUND: "Este servicio ya no está disponible. Buscá otro en el catálogo.",
    FORBIDDEN: "Solo una cuenta de cliente puede reservar.",
  },
  booking: { NOT_FOUND: "No encontramos esta cita entre las tuyas." },
  transition: {
    NOT_FOUND: "No encontramos esta cita entre las tuyas.",
    FORBIDDEN: "Solo el proveedor de la cita puede hacer eso.",
  },
  services: { NOT_FOUND: "Ese servicio ya no existe entre los tuyos. Te mostramos la lista actualizada." },
  "time-off": {
    NOT_FOUND: "Ese tiempo libre ya no existe. Te mostramos la lista actualizada.",
    INVALID_RANGE: "El tiempo libre tiene que terminar después de empezar.",
  },
};

// Each context's codes: the codes the routes that view calls can answer, from api/src. A test checks that each one
// has a message and appears in api/src.
export const VIEW_CODES = {
  login: ["INVALID_CREDENTIALS", "RATE_LIMITED"],
  register: ["EMAIL_TAKEN", "RATE_LIMITED"],
  mfa: ["INVALID_CREDENTIALS", "RATE_LIMITED"],
  account: ["UNAUTHENTICATED"],
  enroll: ["UNAUTHENTICATED", "MFA_ALREADY_ENABLED", "MFA_ENROLLMENT_REQUIRED", "INVALID_CREDENTIALS", "RATE_LIMITED"],
  disable: ["UNAUTHENTICATED", "MFA_NOT_ENABLED", "INVALID_CREDENTIALS", "RATE_LIMITED"],
  catalog: ["INVALID_CURSOR"],
  provider: ["NOT_FOUND"],
  slots: ["NOT_FOUND", "INVALID_RANGE"],
  book: ["UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "START_MISALIGNED", "OUTSIDE_HORIZON", "OUTSIDE_AVAILABILITY", "TIME_OFF", "SLOT_TAKEN", "RATE_LIMITED"],
  bookings: ["UNAUTHENTICATED", "INVALID_CURSOR"],
  booking: ["UNAUTHENTICATED", "NOT_FOUND"],
  transition: ["UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "INVALID_TRANSITION"],
  profile: ["UNAUTHENTICATED", "FORBIDDEN", "PROFILE_NOT_FOUND"],
  services: ["UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "PROFILE_REQUIRED"],
  availability: ["UNAUTHENTICATED", "FORBIDDEN", "PROFILE_REQUIRED", "INVALID_RULE", "OVERLAPPING_RULES"],
  "time-off": ["UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "INVALID_RANGE", "PROFILE_REQUIRED"],
};

// INVALID_CREDENTIALS means a different thing on each auth route.
export const INVALID_CREDENTIALS_BY_CONTEXT = Object.fromEntries(
  ["login", "mfa", "enroll", "disable"].map((context) => [context, CONTEXT_MESSAGES[context].INVALID_CREDENTIALS]),
);

export const GENERIC_MESSAGE = "Algo salió mal. Probá de nuevo en un momento.";
export const NETWORK_MESSAGE = "No pudimos conectar con ChambaLink. Revisá tu conexión y probá de nuevo.";

// Validation errors (400) carry errors[] with paths such as body/email or body/rules/3/start instead of a code.
// Array positions are dropped before the lookup.
const FIELD_LABELS = {
  "body/email": "el correo",
  "body/password": "la contraseña",
  "body/displayName": "el nombre",
  "body/role": "el tipo de cuenta",
  "body/code": "el código",
  "body/recoveryCode": "el código de recuperación",
  "body/mfaToken": "la verificación",
  "body/headline": "el titular",
  "body/bio": "la descripción",
  "body/department": "el departamento",
  "body/municipality": "el municipio",
  "body/whatsappE164": "el número de WhatsApp",
  "body/title": "el nombre del servicio",
  "body/description": "la descripción",
  "body/category": "la categoría",
  "body/priceFromCents": "el precio",
  "body/durationMinutes": "la duración",
  "body/rules": "los horarios",
  "body/rules/weekday": "el día",
  "body/rules/start": "la hora de inicio",
  "body/rules/end": "la hora de fin",
  "body/start": "el inicio",
  "body/end": "el fin",
  "body/serviceId": "el servicio",
  "body/clientNote": "la nota",
  "querystring/q": "la búsqueda",
  "querystring/category": "la categoría",
  "querystring/department": "el departamento",
  "querystring/status": "el estado",
  "querystring/from": "las fechas",
  "querystring/to": "las fechas",
  "querystring/serviceId": "el servicio",
  "params/id": "el enlace",
};

export function retryText(seconds) {
  if (seconds < 60) return `Esperá ${seconds} ${seconds === 1 ? "segundo" : "segundos"} y probá de nuevo.`;
  const minutes = Math.ceil(seconds / 60);
  return `Esperá ${minutes} ${minutes === 1 ? "minuto" : "minutos"} y probá de nuevo.`;
}

// The text for an error from api.js. context picks the meaning of codes listed in CONTEXT_MESSAGES.
export function messageFor(error, context) {
  if (error?.name === "NetworkError") return NETWORK_MESSAGE;
  if (error?.name !== "ApiError") return GENERIC_MESSAGE;
  const code = error.code;
  if (code === "RATE_LIMITED") {
    return error.retryAfterSeconds ? `${CODE_MESSAGES.RATE_LIMITED} ${retryText(error.retryAfterSeconds)}` : CODE_MESSAGES.RATE_LIMITED;
  }
  const specific = context && Object.hasOwn(CONTEXT_MESSAGES, context) ? CONTEXT_MESSAGES[context] : {};
  if (code && Object.hasOwn(specific, code)) return specific[code];
  if (code && Object.hasOwn(CODE_MESSAGES, code)) return CODE_MESSAGES[code];
  if (error.status === 400 && error.fieldErrors.length > 0) {
    const fields = [...new Set(error.fieldErrors.map((e) => FIELD_LABELS[String(e?.path ?? "").replace(/\/\d+(?=\/|$)/g, "")]).filter(Boolean))];
    return fields.length > 0 ? `Revisá ${fields.join(", ")}.` : "Revisá los datos e intentá de nuevo.";
  }
  if (error.status === 400) return "Revisá los datos e intentá de nuevo.";
  return GENERIC_MESSAGE;
}
