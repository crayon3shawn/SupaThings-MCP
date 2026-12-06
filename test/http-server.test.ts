import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { generateKeyPair, SignJWT, exportJWK, createLocalJWKSet } from "jose";
import { afterEach, describe, expect, it } from "vitest";
import type { AuditEvent } from "../src/audit-log.js";
import { createHttpServer, createToolGuard } from "../src/http-server.js";
import { createCfVerifier, loadHttpConfig, type HttpConfig } from "../src/http-security.js";

const TOKEN = "s3cret-token";
const servers: import("node:http").Server[] = [];
afterEach(() => { servers.splice(0).forEach((s) => s.close()); });

function memoryAudit() {
  const events: AuditEvent[] = [];
  return { events, audit: { path: "", log: (e: AuditEvent) => { events.push(e); } } };
}

async function start(overrides: Record<string, string> = {}, cf?: ReturnType<typeof createCfVerifier>) {
  const config: HttpConfig = loadHttpConfig({ THINGS_MCP_TOKEN: TOKEN, ...overrides });
  const { events, audit } = memoryAudit();
  const handled: unknown[] = [];
  const server = createHttpServer({
    config, audit, cfVerify: cf ?? null,
    handleMcp: async (_req, res, body) => {
      handled.push(body);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const post = (headers: Record<string, string> = {}, body: BodyInit = "{}") =>
    fetch(base, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body });
  return { base, post, events, handled, server };
}

describe("http server", () => {
  it("401 without or with wrong token, without leaking details", async () => {
    const { post, events, handled } = await start();
    for (const headers of [{}, { Authorization: "Bearer wrong" }, { Authorization: "Basic abc" }]) {
      const r = await post(headers);
      expect(r.status).toBe(401);
      expect(await r.text()).toBe('{"error":"unauthorized"}');
    }
    expect(handled).toHaveLength(0);
    expect(events.filter((e) => e.event === "auth_failed")).toHaveLength(3);
    expect(JSON.stringify(events)).not.toContain("wrong");
  });

  it("passes with the correct token", async () => {
    const { post, handled } = await start();
    const r = await post({ Authorization: `Bearer ${TOKEN}` }, '{"jsonrpc":"2.0"}');
    expect(r.status).toBe(200);
    expect(handled).toEqual([{ jsonrpc: "2.0" }]);
  });

  it("403 for a disallowed Host header, even with a valid token", async () => {
    const { base, events } = await start();
    const url = new URL(base);
    // fetch() forbids overriding Host, so use node:http directly
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        { host: url.hostname, port: url.port, path: url.pathname, method: "POST",
          headers: { Host: "evil.example.com", Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" } },
        (res) => { res.resume(); resolve(res.statusCode ?? 0); }
      );
      req.on("error", reject);
      req.end("{}");
    });
    expect(status).toBe(403);
    expect(events[0].event).toBe("host_rejected");
  });

  it("405 for non-POST (authenticated), 401 when unauthenticated", async () => {
    const { base } = await start();
    expect((await fetch(base, { headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(405);
    expect((await fetch(base)).status).toBe(401);
  });

  it("400 on invalid JSON", async () => {
    const { post } = await start();
    expect((await post({ Authorization: `Bearer ${TOKEN}` }, "{nope")).status).toBe(400);
  });

  it("413 when the body exceeds the limit (declared and streamed)", async () => {
    const { post, events, handled } = await start({ THINGS_MCP_MAX_BODY_BYTES: "100" });
    const auth = { Authorization: `Bearer ${TOKEN}` };
    expect((await post(auth, JSON.stringify({ a: "x".repeat(500) }))).status).toBe(413);
    const stream = new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode('{"a":"' + "x".repeat(300))); c.enqueue(new TextEncoder().encode('"}')); c.close(); },
    });
    const r = await fetch((await start({ THINGS_MCP_MAX_BODY_BYTES: "100" })).base, {
      method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: stream, duplex: "half",
    } as RequestInit);
    expect(r.status).toBe(413);
    expect(handled).toHaveLength(0);
    expect(events.some((e) => e.event === "body_too_large")).toBe(true);
  });

  it("requires BOTH bearer and Cloudflare Access JWT when configured", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "k", alg: "RS256" };
    const cf = createCfVerifier({ teamDomain: "t.cloudflareaccess.com", aud: "A" }, createLocalJWKSet({ keys: [jwk] }));
    const jwt = await new SignJWT({}).setProtectedHeader({ alg: "RS256", kid: "k" })
      .setIssuer("https://t.cloudflareaccess.com").setAudience("A").setExpirationTime("5m").sign(privateKey);
    const { post } = await start({}, cf);
    const bearer = { Authorization: `Bearer ${TOKEN}` };
    expect((await post(bearer)).status).toBe(401); // bearer only
    expect((await post({ "Cf-Access-Jwt-Assertion": jwt })).status).toBe(401); // jwt only
    expect((await post({ Authorization: "Bearer x", "Cf-Access-Jwt-Assertion": jwt })).status).toBe(401);
    expect((await post({ ...bearer, "Cf-Access-Jwt-Assertion": jwt })).status).toBe(200);
  });

  it("sets request timeouts against slowloris", async () => {
    const { server } = await start();
    expect(server.headersTimeout).toBeGreaterThan(0);
    expect(server.headersTimeout).toBeLessThanOrEqual(30_000);
    expect(server.requestTimeout).toBeGreaterThan(0);
    expect(server.requestTimeout).toBeLessThanOrEqual(60_000);
  });
});

describe("tool guard", () => {
  const config = loadHttpConfig({ THINGS_MCP_TOKEN: TOKEN, THINGS_MCP_WRITE_RATE_LIMIT_PER_MIN: "2" });

  it("gates by tier", () => {
    const { audit } = memoryAudit();
    const g = createToolGuard({ config, audit });
    expect(g.isEnabled("get-todos")).toBe(true);
    expect(g.isEnabled("empty-trash")).toBe(false);
    const g2 = createToolGuard({ config: { ...config, enableTools: new Set(["empty-trash"]) }, audit });
    expect(g2.isEnabled("empty-trash")).toBe(true);
  });

  it("rate limits write tools only, and logs the event", async () => {
    const { audit, events } = memoryAudit();
    const g = createToolGuard({ config, audit });
    const write = g.wrap("update", async () => ({ content: [] }));
    const read = g.wrap("get-todos", async () => ({ content: [] }));
    await write({ id: "1" }, {}); await write({ id: "2" }, {});
    await expect(write({ id: "3" }, {})).rejects.toThrow(/Rate limit/);
    for (let i = 0; i < 5; i++) await read({}, {});
    expect(events.some((e) => e.event === "rate_limited")).toBe(true);
  });

  it("masks auth-token in results and errors, and audits redacted args", async () => {
    const { audit, events } = memoryAudit();
    const g = createToolGuard({ config, audit });
    const ok = g.wrap("update", async () => ({
      content: [{ type: "text", text: "Updated" }],
      structuredContent: { data: { url: "things:///update?id=1&auth-token=LEAK&title=x" } },
    }));
    const res = JSON.stringify(await ok({ id: "1", "auth-token": "LEAK2", notes: "n".repeat(1000) }, {}));
    expect(res).toContain("auth-token=***");
    expect(res).not.toContain("LEAK");

    const bad = g.wrap("update", async () => { throw new Error('open failed: "things:///update?auth-token=LEAK3"'); });
    const err = await bad({ id: "1" }, {}).catch((e: Error) => e.message);
    expect(err).not.toContain("LEAK3");

    const log = JSON.stringify(events);
    expect(log).not.toContain("LEAK");
    expect(events.filter((e) => e.event === "tool_call").map((e) => e.ok)).toEqual([true, false]);
    expect(log.length).toBeLessThan(2000);
  });

  it("rejects clipboard and batch params in HTTP mode", async () => {
    const { audit } = memoryAudit();
    const g = createToolGuard({ config, audit });
    const addTodo = g.wrap("add-todo", async () => ({ content: [] }));
    await expect(addTodo({ title: "x", "use-clipboard": "replace-title" }, {})).rejects.toThrow(/not allowed/);
    await expect(addTodo({ titles: "a\nb" }, {})).rejects.toThrow(/not allowed/);
    await expect(addTodo({ title: "x" }, {})).resolves.toBeDefined();
  });
});
