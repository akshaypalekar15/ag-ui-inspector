const SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "api-key",
  "x-auth-token"
]);

const SENSITIVE_KEY = /(^|[_-])(authorization|api[_-]?key|token|password|secret|cookie)($|[_-])/i;
const CAMEL_SENSITIVE_KEY = /[a-z](Token|Password|Secret|Authorization|ApiKey)$/;
const MAX_REDACTION_DEPTH = 12;

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key) || CAMEL_SENSITIVE_KEY.test(key);
}

export function redactHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const output: Record<string, string> = {};

  for (const [key, value] of Object.entries(headers ?? {})) {
    const safeValue = SENSITIVE_HEADERS.has(key.toLowerCase()) || isSensitiveKey(key)
      ? "[redacted]"
      : value;
    Object.defineProperty(output, key, { value: safeValue, enumerable: true, writable: true, configurable: true });
  }

  return output;
}

export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.username) parsed.username = "[redacted]";
    if (parsed.password) parsed.password = "[redacted]";
    if (parsed.search) parsed.search = "?[redacted]";
    if (parsed.hash) parsed.hash = "#[redacted]";
    return parsed.toString();
  } catch {
    return url;
  }
}

export function redactText(value: string): string {
  return value
    .replace(/(Bearer\s+)[^\s"',}]+/gi, "$1[redacted]")
    .replace(
      /(api[_-]?key|token|password|secret|cookie)(["':=]+)([^\s"',}&]+)/gi,
      "$1$2[redacted]"
    );
}

export function redactValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactText(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_REDACTION_DEPTH) return "[redacted]";

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }

  const output: Record<string, unknown> = {};
  const object = value as Record<string, unknown>;
  // JSON Patch stores the sensitive field name in its pointer, not its value key.
  const sensitivePatchValue = typeof object.op === "string" && typeof object.path === "string" &&
    object.path.split("/").slice(1).some(token => isSensitiveKey(token.replace(/~1/g, "/").replace(/~0/g, "~")));
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const safeValue = isSensitiveKey(key) || (key === "value" && sensitivePatchValue)
      ? "[redacted]" : redactValue(child, depth + 1);
    // Assignment to __proto__ would invoke the legacy prototype setter.
    Object.defineProperty(output, key, { value: safeValue, enumerable: true, writable: true, configurable: true });
  }
  return output;
}

export function redactRawFrame(raw: string): string {
  const data = raw.split(/\r\n?|\n/)
    .filter(line => line === "data" || line.startsWith("data:"))
    .map(line => line.slice(5).replace(/^ /, ""));
  try {
    const parsed: unknown = JSON.parse(data.length ? data.join("\n") : raw);
    const safe = JSON.stringify(redactValue(parsed));
    return data.length ? `data: ${safe}\n\n` : safe;
  } catch {
    return "[redacted]";
  }
}
