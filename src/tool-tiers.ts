// Explicit allowlist of tool tiers for HTTP mode. Tools not listed here are NEVER
// registered over HTTP (even with THINGS_MCP_ENABLE_TOOLS), so new tools default to off.

export type ToolTier = "read" | "safe-write" | "restricted";

export type ToolInfo = {
  tier: ToolTier;
  /** Mutates Things data (counts toward the write rate limit). */
  writes: boolean;
};

const read: ToolInfo = { tier: "read", writes: false };
const safeWrite: ToolInfo = { tier: "safe-write", writes: true };
const restrictedWrite: ToolInfo = { tier: "restricted", writes: true };
const restrictedOther: ToolInfo = { tier: "restricted", writes: false };

export const TOOL_CATALOG: Readonly<Record<string, ToolInfo>> = {
  // read-only (SQLite)
  "get-areas": read,
  "get-tags": read,
  "get-projects": read,
  "get-headings": read,
  "suggest-headings": read,
  "validate-headings": read,
  "get-todos": read,
  "get-inbox": read,
  "get-today": read,
  "get-upcoming": read,
  "get-anytime": read,
  "get-someday": read,
  "get-logbook": read,
  "get-trash": read,
  "get-tagged-items": read,
  "get-recent": read,
  "search-todos": read,
  "search-items": read,
  "search-advanced": read,
  "get-project-structure": read,
  "suggest-task-placement": read,
  "summarize-project": read,

  // safe single-item writes (URL scheme)
  "add-todo": safeWrite,
  "add-project": safeWrite,
  update: safeWrite,
  "update-todo": safeWrite,
  "update-project": safeWrite,

  // restricted: batch / destructive / AppleScript diagnostics / UI side effects
  "empty-trash": restrictedWrite,
  json: restrictedWrite,
  "create-project-with-headings": restrictedWrite,
  "log-completed": restrictedWrite,
  "app-status": restrictedOther,
  version: restrictedOther,
  "show-quick-entry": restrictedOther,
  show: restrictedOther,
  "show-item": restrictedOther,
  search: restrictedOther,
};

/** Params rejected in HTTP mode: clipboard reads and multi-item batch creation. */
export const HTTP_FORBIDDEN_PARAMS: Readonly<Record<string, readonly string[]>> = {
  "add-todo": ["use-clipboard", "titles"],
  "add-project": ["to-dos"],
};

const has = (name: string): boolean => Object.prototype.hasOwnProperty.call(TOOL_CATALOG, name);

export class ToolConfigError extends Error {}

export function parseEnableTools(raw: string | undefined): Set<string> {
  const names = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const unknown = names.filter((n) => !has(n));
  if (unknown.length > 0) {
    throw new ToolConfigError(
      `THINGS_MCP_ENABLE_TOOLS contains unknown tool(s): ${unknown.join(", ")}`
    );
  }
  return new Set(names);
}

export function isToolEnabled(
  name: string,
  mode: "stdio" | "http",
  extra: ReadonlySet<string> = new Set()
): boolean {
  if (mode === "stdio") return true;
  const info = has(name) ? TOOL_CATALOG[name] : undefined;
  if (!info) return false;
  return info.tier !== "restricted" || extra.has(name);
}

export function isWriteTool(name: string): boolean {
  return has(name) && TOOL_CATALOG[name].writes;
}

/** Returns the first forbidden param present in args, if any. */
export function findForbiddenParam(name: string, args: unknown): string | null {
  const forbidden = Object.prototype.hasOwnProperty.call(HTTP_FORBIDDEN_PARAMS, name)
    ? HTTP_FORBIDDEN_PARAMS[name]
    : undefined;
  if (!forbidden || args === null || typeof args !== "object") return null;
  for (const key of forbidden) {
    if ((args as Record<string, unknown>)[key] !== undefined) return key;
  }
  return null;
}
