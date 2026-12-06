/**
 * Safe AppleScript construction helpers.
 *
 * User-supplied values must never be interpolated into AppleScript source.
 * Instead, scripts declare an `on run argv` handler and values are handed to
 * `osascript` as positional arguments, so AppleScript receives them as plain
 * strings that are never parsed as code. For the rare cases where a literal
 * has to be embedded (e.g. a constant app path), use `toAppleScriptString`.
 */

/**
 * Things 3 identifiers are base62-ish tokens (e.g. `4HWwRGYHEvBNPf8MFQpGdg`);
 * older/other IDs may contain hyphens or underscores. The first character must
 * be alphanumeric so an ID can never be mistaken for an `osascript` option.
 */
export const THINGS_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function isValidThingsId(value: string): boolean {
  return THINGS_ID_PATTERN.test(value);
}

/**
 * Returns a quoted AppleScript string literal for `value`. Backslashes and
 * double quotes are escaped; control characters (including CR/LF, which would
 * also break the line-by-line `-e` splitting) are rejected outright.
 */
export function toAppleScriptString(value: string): string {
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("AppleScript string literal must not contain control characters");
  }
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Builds the `osascript` argument vector: each script line becomes a `-e`
 * statement and `argv` values follow as positional arguments delivered to the
 * script's `on run argv` handler.
 */
export function buildOsascriptArgs(script: string, argv: readonly string[] = []): string[] {
  for (const arg of argv) {
    if (arg.startsWith("-")) {
      // osascript parses options with getopt; a leading dash could be read as
      // another `-e` statement instead of a data argument.
      throw new Error("osascript arguments must not start with '-'");
    }
  }
  const lines = script.split("\n").flatMap((line) => ["-e", line]);
  return [...lines, ...argv];
}

/**
 * Script for the `log-completed` tool. The to-do IDs are NOT part of the
 * source; they arrive through `argv`.
 */
export function buildLogCompletedScript(appTarget: string): string {
  return [
    "on run argv",
    `\ttell application ${toAppleScriptString(appTarget)}`,
    "\t\trepeat with itemID in argv",
    "\t\t\tlog completed to do id (itemID as text)",
    "\t\tend repeat",
    "\tend tell",
    "end run",
  ].join("\n");
}
