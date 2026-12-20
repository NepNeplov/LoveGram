const SENSITIVE_KEY_RE = /(?:^|[_-])(api[_-]?key|authorization|bearer|client[_-]?secret|cookie|password|refresh[_-]?token|secret|session|token)(?:$|[_-])/i;

const SENSITIVE_TEXT_PATTERNS = [
  [/sk-or-v1-[A-Za-z0-9_-]{20,}/g, "sk-or-v1-[redacted]"],
  [/sk-[A-Za-z0-9_-]{20,}/g, "sk-[redacted]"],
  [/gsk_[A-Za-z0-9_-]{20,}/g, "gsk_[redacted]"],
  [/AIza[0-9A-Za-z_-]{20,}/g, "AIza[redacted]"],
  [/gh[pousr]_[0-9A-Za-z_]{20,}/g, "gh_[redacted]"],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, "$1[redacted]"],
  [/(Basic\s+)[A-Za-z0-9+/=]{16,}/gi, "$1[redacted]"],
  [/([?&](?:access[_-]?token|api[_-]?key|client[_-]?secret|key|password|refresh[_-]?token|session|token)=)[^&#\s]+/gi, "$1[redacted]"],
  [/((?:access[_-]?token|api[_-]?key|authorization|client[_-]?secret|password|refresh[_-]?token|secret|session|token)\s*[:=]\s*)["']?[^"',\s}]{8,}/gi, "$1[redacted]"],
];

export function isSensitiveKey(key = "") {
  return SENSITIVE_KEY_RE.test(String(key || ""));
}

export function redactSensitiveText(value = "") {
  let text = String(value ?? "");
  for (const [pattern, replacement] of SENSITIVE_TEXT_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

export function redactSensitiveObject(value, seen = new WeakSet()) {
  if (value == null) return value;
  if (typeof value === "string") return redactSensitiveText(value);
  if (typeof value !== "object") return value;
  if (seen.has(value)) return "[circular]";
  seen.add(value);

  if (Array.isArray(value)) return value.map((item) => redactSensitiveObject(item, seen));

  const output = {};
  for (const [key, item] of Object.entries(value)) {
    output[key] = isSensitiveKey(key) ? "[redacted]" : redactSensitiveObject(item, seen);
  }
  return output;
}

export function safeErrorCode(code = "ERROR") {
  const clean = redactSensitiveText(String(code || "ERROR")).trim();
  return /^[A-Z0-9_:-]{1,64}$/i.test(clean) ? clean : "ERROR";
}

export function publicErrorMessage(error, { status = 500, fallback = "Внутренняя ошибка сервера" } = {}) {
  if (status >= 500) return fallback;
  const raw = error?.publicMessage || error?.message || fallback;
  const clean = redactSensitiveText(raw).replace(/\s+/g, " ").trim();
  return clean.slice(0, 500) || fallback;
}

export function loggableError(error) {
  const plain = {
    name: error?.name || "Error",
    code: safeErrorCode(error?.code || "ERROR"),
    status: Number(error?.status || error?.statusCode || 500),
    message: redactSensitiveText(error?.message || String(error || "")),
  };
  if (process.env.NODE_ENV !== "production" && error?.stack) {
    plain.stack = redactSensitiveText(error.stack).split("\n").slice(0, 8).join("\n");
  }
  if (error?.cause) plain.cause = redactSensitiveObject(error.cause);
  return plain;
}
