// Helpers for masking secrets in strings and objects (audit log, tool results, errors).

const SENSITIVE_KEY = /token|secret|password|passwd|authorization|cookie|api[-_]?key/i;
const AUTH_TOKEN_PATTERN = /(auth-token["']?\s*[=:]\s*["']?)[^&\s"'\\]+/gi;

export const MASK = "***";

/** Mask `auth-token=...` occurrences (URLs, error messages, JSON snippets). */
export function maskAuthToken(value: string): string {
  // Reset in case a previous global match left lastIndex mid-string.
  AUTH_TOKEN_PATTERN.lastIndex = 0;
  return value.replace(AUTH_TOKEN_PATTERN, `$1${MASK}`);
}

/**
 * Masks a tool result's top-level `url` (the Things URL we hand back to the
 * client). Other fields, including notes, are left as-is so stdio read results
 * stay unchanged. Returns the same object when there is nothing to mask.
 */
export function maskToolResultUrls<T>(data: T): T {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const record = data as Record<string, unknown>;
  if (typeof record.url !== "string") return data;
  const masked = maskAuthToken(record.url);
  if (masked === record.url) return data;
  return { ...record, url: masked } as T;
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

/** Deep copy with masked strings and sensitive-key values; does not mutate input. */
export function redactDeep(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return maskAuthToken(value);
  if (value === null || typeof value !== "object") return value;
  if (depth > 12) return "[depth-limit]";
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = isSensitiveKey(key) && item != null ? MASK : redactDeep(item, depth + 1);
  }
  return out;
}

/** Redact for the audit log: also truncates long strings and large collections. */
export function summarizeArgs(
  value: unknown,
  opts: { maxString?: number; maxItems?: number; depth?: number } = {}
): unknown {
  const maxString = opts.maxString ?? 200;
  const maxItems = opts.maxItems ?? 20;
  const depth = opts.depth ?? 0;
  if (typeof value === "string") {
    const masked = maskAuthToken(value);
    return masked.length > maxString
      ? `${masked.slice(0, maxString)}…(+${masked.length - maxString} chars)`
      : masked;
  }
  if (value === null || typeof value !== "object") return value;
  if (depth > 4) return "[depth-limit]";
  if (Array.isArray(value)) {
    const items = value.slice(0, maxItems).map((v) => summarizeArgs(v, { ...opts, depth: depth + 1 }));
    if (value.length > maxItems) items.push(`…(+${value.length - maxItems} items)`);
    return items;
  }
  const out: Record<string, unknown> = {};
  const entries = Object.entries(value as Record<string, unknown>);
  for (const [key, item] of entries.slice(0, maxItems * 2)) {
    out[key] = isSensitiveKey(key) && item != null ? MASK : summarizeArgs(item, { ...opts, depth: depth + 1 });
  }
  if (entries.length > maxItems * 2) out["…"] = `+${entries.length - maxItems * 2} keys`;
  return out;
}
