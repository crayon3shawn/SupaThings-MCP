import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { maskAuthToken, maskToolResultUrls } from "../src/redact.js";
import {
  buildThingsUrl,
  buildURLParams,
  openThingsArgv,
  THINGS_URL_COMMANDS,
} from "../src/things-url.js";

const indexSource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

const injectionPayloads = [
  'abc"} \ndo shell script "id"\n{"',
  'x" & (do shell script "id") & "',
  "`id`",
  "$(id)",
  "a\nb",
  "a\rb",
  "a\\b",
  'say "hello"',
  "'; open -a Calculator",
  "-g",
  "--",
  "things:///add?title=pwned",
];

describe("Things URL builder", () => {
  it("percent-encodes hostile values and keeps them inside one query value", () => {
    for (const payload of injectionPayloads) {
      const url = buildThingsUrl(
        "add",
        buildURLParams({ title: payload, notes: payload }, new Set(["notes"]))
      );
      expect(url.startsWith("things:///add?")).toBe(true);
      // Characters a shell would treat specially inside double quotes. `(` `)` `'` `!` `*`
      // are left by encodeURIComponent and are safe here because `open` gets one argv and no shell.
      expect(url).not.toMatch(/["\\`$\r\n\s]/);
      expect(openThingsArgv(url)).toEqual(["-g", url]);
      if (/[^A-Za-z0-9\-_.!~*'()]/.test(payload)) {
        expect(url).not.toContain(payload);
      }
    }
  });

  it("keeps the auth token in the URL that is opened and masks only the client copy", () => {
    const url = buildThingsUrl(
      "update",
      buildURLParams({ id: "4HWwRGYHEvBNPf8MFQpGdg", "auth-token": "s3cret", title: "Hello" })
    );
    expect(url).toContain("auth-token=s3cret");
    expect(openThingsArgv(url)[1]).toContain("auth-token=s3cret");
    const client = maskToolResultUrls({ id: "4HWwRGYHEvBNPf8MFQpGdg", url, notes: "auth-token=s3cret stays in notes" });
    expect(client.url).toBe(maskAuthToken(url));
    expect(client.url).not.toContain("s3cret");
    expect(client.notes).toContain("auth-token=s3cret");
    expect(url).toContain("auth-token=s3cret");
  });

  it("returns the same object when the url has no token", () => {
    const data = { url: "things:///add?title=Hello", title: "Hello" };
    expect(maskToolResultUrls(data)).toBe(data);
  });

  it("refuses commands and queries that are not a Things URL", () => {
    expect(() => buildThingsUrl("add;id", "")).toThrow(/malformed/);
    expect(() => buildThingsUrl("../add", "")).toThrow(/malformed/);
    expect(() => buildThingsUrl("add", 'title=x"')).toThrow(/malformed/);
    expect(() => buildThingsUrl("add", "title=a b")).toThrow(/malformed/);
    expect(() => openThingsArgv("file:///etc/passwd")).toThrow(/non-Things/);
    expect(() => openThingsArgv('-g things:///add')).toThrow(/non-Things/);
  });

  it("opens only the commands index.ts actually calls", () => {
    const used = [...indexSource.matchAll(/openThingsURL\(\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    expect(new Set(used)).toEqual(THINGS_URL_COMMANDS);
  });
});

describe("index.ts URL and response wiring", () => {
  it("does not interpolate a URL into AppleScript or a shell string", () => {
    expect(indexSource).not.toContain("do shell script");
    expect(indexSource).toContain('runCommand("open", openThingsArgv(url))');
    expect(indexSource).toContain("maskToolResultUrls");
    expect(indexSource).toContain("maskAuthToken(");
    expect(indexSource).toContain("createStatelessMcpHandler");
  });
});
