// Spanish labels for the API's enumerations. No DOM access, so the tests import this module.

// The labels of CATEGORY_STYLES in web/src/brand/categories.ts, for the values of CATEGORIES in api/src/domain.ts.
// The browser cannot import a .ts file without a build step, so they are copied here; a test keeps them equal.
export const CATEGORY_LABELS = {
  electrical: "Electricidad",
  plumbing: "Fontanería",
  mechanics: "Mecánica",
  cleaning: "Limpieza",
  gardening: "Jardinería",
  construction: "Construcción",
  beauty: "Belleza",
  tutoring: "Clases",
  other: "Otro",
};

// The values of DEPARTMENTS in api/src/domain.ts, in that order.
export const DEPARTMENT_LABELS = {
  ahuachapan: "Ahuachapán",
  "santa-ana": "Santa Ana",
  sonsonate: "Sonsonate",
  chalatenango: "Chalatenango",
  "la-libertad": "La Libertad",
  "san-salvador": "San Salvador",
  cuscatlan: "Cuscatlán",
  "la-paz": "La Paz",
  cabanas: "Cabañas",
  "san-vicente": "San Vicente",
  usulutan: "Usulután",
  "san-miguel": "San Miguel",
  morazan: "Morazán",
  "la-union": "La Unión",
};

// STATUS_LABELS of web/src/brand/categories.ts; each status also has --status-<status>-bg/-fg tokens.
export const STATUS_LABELS = {
  pending: "Pendiente",
  confirmed: "Confirmada",
  declined: "Rechazada",
  cancelled: "Cancelada",
  expired: "Vencida",
  completed: "Completada",
};

// CURRENCY of api/src/domain.ts, for a price label before any service has been loaded. Responses carry their own.
export const CURRENCY = "USD";

export const ROLE_LABELS = { client: "Cliente", provider: "Proveedor" };

// Index = the API's weekday, 0 = Sunday.
export const WEEKDAY_LABELS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
// The order the weekly editor shows them in: Monday first.
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

export const label = (labels, value) => (Object.hasOwn(labels, value) ? labels[value] : String(value));
