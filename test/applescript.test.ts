import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildLogCompletedScript,
  buildOsascriptArgs,
  isValidThingsId,
  THINGS_ID_PATTERN,
  toAppleScriptString,
} from "../src/applescript.js";

const APP = "/Applications/Things3.app";

const injectionPayloads = [
  'abc"} \ndo shell script "touch /tmp/pwned"\n{"',
  'x" & (do shell script "id") & "',
  "abc\\",
  "-e",
  "--",
  "-l JavaScript",
  "abc def",
  "abc;rm -rf ~",
  "",
  "a".repeat(129),
  "abc\r",
  "ab\u0000c",
];

describe("toAppleScriptString", () => {
  it("quotes plain strings", () => {
    expect(toAppleScriptString(APP)).toBe('"/Applications/Things3.app"');
  });

  it("escapes double quotes and backslashes", () => {
    expect(toAppleScriptString('a"b')).toBe('"a\\"b"');
    expect(toAppleScriptString("a\\b")).toBe('"a\\\\b"');
    // A trailing backslash must not be able to escape the closing quote.
    expect(toAppleScriptString('x\\" & (do shell script "id") & "')).toBe(
      '"x\\\\\\" & (do shell script \\"id\\") & \\""'
    );
  });

  it("rejects control characters (newlines would split -e statements)", () => {
    for (const value of ["a\nb", "a\rb", "a\u0000b", "a\tb", "a\u007fb"]) {
      expect(() => toAppleScriptString(value)).toThrow(/control characters/);
    }
  });
});

describe("Things ID validation", () => {
  it("accepts real-looking Things IDs", () => {
    for (const id of ["4HWwRGYHEvBNPf8MFQpGdg", "A1", "0F6C3E7A-1B2C-4D5E-8F90-ABCDEF012345", "abc_def"]) {
      expect(isValidThingsId(id)).toBe(true);
    }
  });

  it("rejects injection payloads and option-like values", () => {
    for (const payload of injectionPayloads) {
      expect(isValidThingsId(payload)).toBe(false);
    }
  });
});

describe("buildOsascriptArgs", () => {
  it("turns each line into a -e statement and appends argv", () => {
    expect(buildOsascriptArgs("line1\nline2", ["id1", "id2"])).toEqual([
      "-e",
      "line1",
      "-e",
      "line2",
      "id1",
      "id2",
    ]);
  });

  it("refuses argv values that osascript could parse as options", () => {
    expect(() => buildOsascriptArgs("return 1", ["-e"])).toThrow(/must not start with '-'/);
    expect(() => buildOsascriptArgs("return 1", ["ok", "-l"])).toThrow();
  });
});

describe("log-completed script", () => {
  it("receives IDs via argv and contains no user data", () => {
    const script = buildLogCompletedScript(APP);
    expect(script.split("\n")[0]).toBe("on run argv");
    expect(script).toContain("repeat with itemID in argv");
    expect(script.trimEnd().endsWith("end run")).toBe(true);
    expect(script).toContain(`tell application "${APP}"`);
  });

  it("keeps a hostile ID out of the script source entirely", () => {
    const hostile = 'abc"}\ndo shell script "touch /tmp/pwned"\n{"';
    const script = buildLogCompletedScript(APP);
    // Even if a hostile value bypassed validation, it would only be data in argv.
    const args = buildOsascriptArgs(script, [hostile]);
    const statements = args.filter((_, i) => args[i - 1] === "-e");
    expect(statements.join("\n")).toBe(script);
    expect(statements.join("\n")).not.toContain("do shell script");
    expect(args[args.length - 1]).toBe(hostile);
  });

  it("escapes the application target", () => {
    expect(buildLogCompletedScript('Things"3')).toContain('tell application "Things\\"3"');
  });
});

describe("index.ts log-completed wiring", () => {
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const start = source.indexOf('"log-completed"');
  const block = source.slice(start, source.indexOf("server.tool(", start));

  it("validates ids with THINGS_ID_PATTERN", () => {
    expect(block).toContain("THINGS_ID_PATTERN");
    expect(THINGS_ID_PATTERN.source.startsWith("^")).toBe(true);
  });

  it("passes ids as osascript arguments instead of interpolating them", () => {
    expect(block).toContain("tryAppleScript(script, ids)");
    expect(block).not.toMatch(/ids\.map\(/);
    expect(block).not.toMatch(/\$\{\s*id/);
  });
});
