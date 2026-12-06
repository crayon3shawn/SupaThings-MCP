// Things URL-scheme builder. User data is percent-encoded and the result is
// checked against a strict pattern before it is handed to `open` as one argv
// element. It is never interpolated into a shell command or AppleScript source.

/** Commands this server actually opens. Anything else is refused. */
export const THINGS_URL_COMMANDS = new Set([
  "add",
  "add-project",
  "update",
  "update-project",
  "json",
  "show",
  "search",
]);

// encodeURIComponent's unreserved set, plus `%` and the query separators we add.
const THINGS_URL_PATTERN =
  /^things:\/\/\/[a-z0-9-]+(?:\?[A-Za-z0-9\-._~%!*'()=&]+)?$/;

function encodeQueryValue(value: string): string {
  return encodeURIComponent(value);
}

export function buildURLParams(
  params: Record<string, string | boolean | string[] | undefined>,
  newlineKeys = new Set<string>()
) {
  const entries: string[] = [];

  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      const joined = newlineKeys.has(key) ? value.join("\n") : value.join(",");
      entries.push(`${encodeQueryValue(key)}=${encodeQueryValue(joined)}`);
      continue;
    }
    if (typeof value === "boolean") {
      entries.push(`${encodeQueryValue(key)}=${encodeQueryValue(value.toString())}`);
      continue;
    }
    entries.push(`${encodeQueryValue(key)}=${encodeQueryValue(value)}`);
  }

  return entries.join("&");
}

/**
 * Builds a `things:///` URL. Throws if `command` is not one this server uses
 * or if the result contains anything that was not percent-encoded (quotes,
 * backslashes, whitespace, shell metacharacters other than the unreserved set).
 */
export function buildThingsUrl(command: string, params?: string): string {
  if (!THINGS_URL_COMMANDS.has(command)) {
    throw new Error("Refusing to open a malformed Things URL");
  }
  const query = params ? `?${params}` : "";
  const url = `things:///${command}${query}`;
  if (!THINGS_URL_PATTERN.test(url)) {
    throw new Error("Refusing to open a malformed Things URL");
  }
  return url;
}

/** Argument vector for `execFile("open", ...)`. Never a shell string. */
export function openThingsArgv(url: string): [string, string] {
  if (!THINGS_URL_PATTERN.test(url) || !url.startsWith("things:///")) {
    throw new Error("Refusing to open a non-Things URL");
  }
  return ["-g", url];
}
