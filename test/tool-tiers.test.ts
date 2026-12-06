import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  findForbiddenParam,
  isToolEnabled,
  isWriteTool,
  parseEnableTools,
  TOOL_CATALOG,
} from "../src/tool-tiers.js";

const indexSource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
const registered = [...indexSource.matchAll(/server\.tool\(\s*"([^"]+)"/g)].map((m) => m[1]);

describe("tool tiers", () => {
  it("classifies every tool registered in index.ts (and nothing stale)", () => {
    expect(registered.length).toBeGreaterThan(30);
    expect(registered.filter((n) => !(n in TOOL_CATALOG))).toEqual([]);
    expect(Object.keys(TOOL_CATALOG).filter((n) => !registered.includes(n))).toEqual([]);
  });

  it("stdio registers everything", () => {
    for (const name of registered) expect(isToolEnabled(name, "stdio")).toBe(true);
    expect(isToolEnabled("brand-new-tool", "stdio")).toBe(true);
  });

  it("HTTP default exposes read + safe writes only", () => {
    for (const name of ["get-todos", "add-todo", "update", "update-todo", "update-project", "add-project"]) {
      expect(isToolEnabled(name, "http")).toBe(true);
    }
    for (const name of ["empty-trash", "json", "create-project-with-headings", "log-completed", "app-status", "version", "show-quick-entry"]) {
      expect(isToolEnabled(name, "http")).toBe(false);
    }
  });

  it("unclassified tools are never enabled over HTTP", () => {
    expect(isToolEnabled("brand-new-tool", "http")).toBe(false);
    expect(isToolEnabled("brand-new-tool", "http", new Set(["brand-new-tool"]))).toBe(false);
    expect(isToolEnabled("constructor", "http")).toBe(false);
  });

  it("THINGS_MCP_ENABLE_TOOLS opts restricted tools in", () => {
    const extra = parseEnableTools(" empty-trash , json ");
    expect(isToolEnabled("empty-trash", "http", extra)).toBe(true);
    expect(isToolEnabled("json", "http", extra)).toBe(true);
    expect(isToolEnabled("log-completed", "http", extra)).toBe(false);
  });

  it("flags write tools and forbidden params", () => {
    expect(isWriteTool("update")).toBe(true);
    expect(isWriteTool("empty-trash")).toBe(true);
    expect(isWriteTool("get-todos")).toBe(false);
    expect(findForbiddenParam("add-todo", { title: "x", "use-clipboard": "replace-title" })).toBe("use-clipboard");
    expect(findForbiddenParam("add-todo", { titles: "a\nb" })).toBe("titles");
    expect(findForbiddenParam("add-todo", { title: "x" })).toBeNull();
    expect(findForbiddenParam("add-project", { "to-dos": ["a"] })).toBe("to-dos");
  });
});
