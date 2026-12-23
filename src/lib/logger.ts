type LogLevel = "debug" | "info" | "warn" | "error";

const LOG_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const REDACTED_KEYS = new Set([
  "phone",
  "phone_e164",
  "phonee164",
  "customerphone",
  "customer_phone",
  "customer_phone_snapshot",
  "address",
  "line1",
  "line2",
  "landmark",
  "deliveryaddress",
  "delivery_address",
  "delivery_address_snapshot",
  "delivery_addr",
  "street",
  "password",
  "token",
  "access_token",
  "accesstoken",
  "refresh_token",
  "refreshtoken",
  "secret",
  "authorization",
  "cookie",
  "set-cookie",
  "api_key",
  "apikey",
]);

const INLINE_PHONE_RE = /(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}|\+[1-9]\d{7,14}/g;
const INLINE_BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;
const INLINE_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const INLINE_SECRET_RE = /\b(?:sb_secret_|sbp_|sk-)[A-Za-z0-9_-]{6,}\b/g;
const INLINE_ADDRESS_RE =
  /(?:delivery\s+)?address\s*[:=]\s*[^;\n|]+/gi;

export function redactLogData(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value
      .replace(INLINE_BEARER_RE, "Bearer [REDACTED_TOKEN]")
      .replace(INLINE_JWT_RE, "[REDACTED_TOKEN]")
      .replace(INLINE_SECRET_RE, "[REDACTED_TOKEN]")
      .replace(INLINE_ADDRESS_RE, "address=[REDACTED_ADDRESS]")
      .replace(INLINE_PHONE_RE, "[REDACTED_PHONE]");
  }
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map(redactLogData);
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    out[key] = REDACTED_KEYS.has(key.toLowerCase()) ? "[REDACTED]" : redactLogData(val);
  }
  return out;
}

function activeLogLevel(): LogLevel {
  const raw = process.env.LOG_LEVEL;
  if (raw === "debug" || raw === "info" || raw === "warn" || raw === "error") {
    return raw;
  }
  return "info";
}

function emit(level: LogLevel, event: string, context?: Record<string, unknown>) {
  if (LOG_PRIORITY[level] < LOG_PRIORITY[activeLogLevel()]) {
    return;
  }

  const sanitizedContext = context
    ? (redactLogData(context) as Record<string, unknown>)
    : undefined;

  const record = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    event,
    ...(sanitizedContext ?? {}),
  });

  if (level === "error") {
    console.error(record);
  } else if (level === "warn") {
    console.warn(record);
  } else {
    console.log(record);
  }
}

export const logger = {
  debug: (event: string, context?: Record<string, unknown>) => emit("debug", event, context),
  info: (event: string, context?: Record<string, unknown>) => emit("info", event, context),
  warn: (event: string, context?: Record<string, unknown>) => emit("warn", event, context),
  error: (event: string, context?: Record<string, unknown>) => emit("error", event, context),
};
