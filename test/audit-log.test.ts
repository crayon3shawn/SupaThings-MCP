import { mkdtempSync, readFileSync, statSync, writeFileSync, chmodSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createAuditLogger, resolveAuditLogPath } from "../src/audit-log.js";
import { maskAuthToken, maskToolResultUrls, redactDeep, summarizeArgs } from "../src/redact.js";

const tmp = () => mkdtempSync(path.join(os.tmpdir(), "supathings-test-"));

describe("redaction", () => {
  it("masks auth-token in urls, errors and json snippets", () => {
    expect(maskAuthToken("things:///update?id=1&auth-token=abc123&title=x")).toBe(
      "things:///update?id=1&auth-token=***&title=x"
    );
    expect(maskAuthToken('Command failed: open -g \\"things:///update?auth-token=SECRET\\"')).not.toContain("SECRET");
    expect(maskAuthToken('{"auth-token":"SECRET"}')).not.toContain("SECRET");
  });
  it("masks consecutive tokens (global regex state does not skip a later match)", () => {
    expect(maskAuthToken("auth-token=A")).toBe("auth-token=***");
    expect(maskAuthToken("auth-token=B&x=1")).toBe("auth-token=***&x=1");
  });
  it("masks only the top-level url in a stdio-style result", () => {
    const data = {
      url: "things:///update?auth-token=SECRET&id=1",
      notes: "password stays",
      id: "1",
    };
    const out = maskToolResultUrls(data);
    expect(out.url).not.toContain("SECRET");
    expect(out.notes).toBe("password stays");
    expect(data.url).toContain("SECRET");
    expect(maskToolResultUrls({ areas: [{ title: "Home" }] })).toEqual({ areas: [{ title: "Home" }] });
  });
  it("masks nested results without mutating input", () => {
    const input = { content: [{ text: "ok" }], data: { url: "things:///x?auth-token=S&a=1", apiToken: "S", client_secret: "S" } };
    const out = JSON.stringify(redactDeep(input));
    expect(out).not.toContain('"S"');
    expect(out).not.toContain("auth-token=S&");
    expect(input.data.url).toContain("auth-token=S");
  });
  it("summarizes args: truncates and masks", () => {
    const s = summarizeArgs({ notes: "x".repeat(500), "auth-token": "TOP", list: Array.from({ length: 50 }, (_, i) => i) }) as any;
    expect(s.notes.length).toBeLessThan(260);
    expect(s["auth-token"]).toBe("***");
    expect(s.list.length).toBe(21);
  });
});

describe("audit logger", () => {
  it("creates the directory, writes JSON lines with mode 0600", () => {
    const file = path.join(tmp(), "nested", "dir", "audit.log");
    const log = createAuditLogger(file);
    log.log({ event: "tool_call", tool: "x", url: "things:///u?auth-token=SECRET" });
    log.log({ event: "auth_failed" });
    const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(new Date(lines[0].ts).toISOString()).toBe(lines[0].ts);
    expect(JSON.stringify(lines)).not.toContain("SECRET");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
  it("tightens permissions of an existing file", () => {
    const file = path.join(tmp(), "audit.log");
    writeFileSync(file, "");
    chmodSync(file, 0o644);
    createAuditLogger(file).log({ event: "e" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
  it("does not throw on write failure and reports to stderr callback", () => {
    const dir = tmp();
    const errors: string[] = [];
    const log = createAuditLogger(dir, (m) => errors.push(m)); // a directory, not a file
    expect(() => log.log({ event: "e" })).not.toThrow();
    expect(errors.length).toBe(1);
  });
  it("resolves default and overridden paths", () => {
    expect(resolveAuditLogPath(undefined)).toBe(path.join(os.homedir(), "Library", "Logs", "SupaThings", "audit.log"));
    expect(resolveAuditLogPath("~/a.log")).toBe(path.join(os.homedir(), "a.log"));
    expect(resolveAuditLogPath("/tmp/z.log")).toBe("/tmp/z.log");
  });
});
