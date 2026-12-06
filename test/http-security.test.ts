import { generateKeyPair, SignJWT, exportJWK, createLocalJWKSet } from "jose";
import { describe, expect, it } from "vitest";
import {
  createCfVerifier,
  HttpConfigError,
  isHostAllowed,
  isLoopbackAddress,
  isLoopbackBindHost,
  loadHttpConfig,
  MAX_BODY_BYTES_CAP,
  normalizeTeamDomain,
  SlidingWindowLimiter,
  verifyBearer,
} from "../src/http-security.js";

describe("loadHttpConfig", () => {
  it("refuses to start without THINGS_MCP_TOKEN", () => {
    expect(() => loadHttpConfig({})).toThrow(HttpConfigError);
    expect(() => loadHttpConfig({ THINGS_MCP_TOKEN: "   " })).toThrow(/THINGS_MCP_TOKEN/);
  });

  it("applies defaults", () => {
    const c = loadHttpConfig({ THINGS_MCP_TOKEN: "t" });
    expect(c.allowedHosts).toEqual(["localhost", "127.0.0.1"]);
    expect(c.writeRateLimitPerMin).toBe(30);
    expect(c.maxBodyBytes).toBe(1024 * 1024);
    expect(c.cfAccess).toBeNull();
    expect(c.enableTools.size).toBe(0);
  });

  it("rejects only one of the Cloudflare Access variables", () => {
    expect(() => loadHttpConfig({ THINGS_MCP_TOKEN: "t", CF_ACCESS_TEAM_DOMAIN: "team" })).toThrow(/together/);
    expect(() => loadHttpConfig({ THINGS_MCP_TOKEN: "t", CF_ACCESS_AUD: "aud" })).toThrow(/together/);
    const c = loadHttpConfig({ THINGS_MCP_TOKEN: "t", CF_ACCESS_TEAM_DOMAIN: "team", CF_ACCESS_AUD: "aud" });
    expect(c.cfAccess).toEqual({ teamDomain: "team.cloudflareaccess.com", aud: "aud" });
  });

  it("rejects invalid numbers and unknown tools", () => {
    expect(() => loadHttpConfig({ THINGS_MCP_TOKEN: "t", THINGS_MCP_MAX_BODY_BYTES: "abc" })).toThrow(HttpConfigError);
    expect(() => loadHttpConfig({ THINGS_MCP_TOKEN: "t", THINGS_MCP_WRITE_RATE_LIMIT_PER_MIN: "0" })).toThrow(HttpConfigError);
    expect(() => loadHttpConfig({ THINGS_MCP_TOKEN: "t", THINGS_MCP_ENABLE_TOOLS: "nope" })).toThrow(/unknown tool/);
    expect(() => loadHttpConfig({ THINGS_MCP_TOKEN: "t", THINGS_MCP_ENABLE_TOOLS: "constructor" })).toThrow(/unknown tool/);
  });

  it("trims the bearer token and still rejects a blank one", () => {
    expect(loadHttpConfig({ THINGS_MCP_TOKEN: "  secret \n" }).token).toBe("secret");
    expect(() => loadHttpConfig({ THINGS_MCP_TOKEN: " \n " })).toThrow(HttpConfigError);
  });

  it("rejects non-finite and oversized body limits", () => {
    expect(() => loadHttpConfig({ THINGS_MCP_TOKEN: "t", THINGS_MCP_MAX_BODY_BYTES: "9".repeat(400) })).toThrow(
      HttpConfigError
    );
    expect(() =>
      loadHttpConfig({ THINGS_MCP_TOKEN: "t", THINGS_MCP_MAX_BODY_BYTES: String(MAX_BODY_BYTES_CAP + 1) })
    ).toThrow(/<=/);
    expect(loadHttpConfig({ THINGS_MCP_TOKEN: "t", THINGS_MCP_MAX_BODY_BYTES: String(MAX_BODY_BYTES_CAP) }).maxBodyBytes).toBe(
      MAX_BODY_BYTES_CAP
    );
  });

  it("normalizes the team domain and blocks non-cloudflare hosts", () => {
    expect(normalizeTeamDomain("https://Team.cloudflareaccess.com/")).toBe("team.cloudflareaccess.com");
    expect(() => normalizeTeamDomain("evil.example.com")).toThrow(HttpConfigError);
    expect(() => normalizeTeamDomain("team.cloudflareaccess.com.evil.com")).toThrow(HttpConfigError);
    expect(() => normalizeTeamDomain("https://evil.com/team.cloudflareaccess.com")).toThrow(HttpConfigError);
    expect(() => normalizeTeamDomain("team.cloudflareaccess.com:443")).toThrow(HttpConfigError);
  });
});

describe("isHostAllowed", () => {
  const allowed = ["localhost", "127.0.0.1", "mcp.example.com", "pinned.example.com:8051"];
  it("matches hosts without port on any port, case-insensitively", () => {
    expect(isHostAllowed("localhost:8051", allowed)).toBe(true);
    expect(isHostAllowed("127.0.0.1", allowed)).toBe(true);
    expect(isHostAllowed("MCP.Example.com:443", allowed)).toBe(true);
  });
  it("requires exact port when the entry has one", () => {
    expect(isHostAllowed("pinned.example.com:8051", allowed)).toBe(true);
    expect(isHostAllowed("pinned.example.com:9999", allowed)).toBe(false);
    expect(isHostAllowed("pinned.example.com", allowed)).toBe(false);
  });
  it("rejects other, empty and lookalike hosts", () => {
    expect(isHostAllowed("evil.com", allowed)).toBe(false);
    expect(isHostAllowed("localhost.evil.com", allowed)).toBe(false);
    expect(isHostAllowed("mcp.example.com.evil.com", allowed)).toBe(false);
    expect(isHostAllowed(undefined, allowed)).toBe(false);
    expect(isHostAllowed("", allowed)).toBe(false);
  });
  it("handles IPv6 literals", () => {
    expect(isHostAllowed("[::1]:8051", ["[::1]"])).toBe(true);
    expect(isHostAllowed("[::2]:8051", ["[::1]"])).toBe(false);
  });
  it("does not treat lookalike or userinfo hosts as the allowed host", () => {
    expect(isHostAllowed("localhost.", allowed)).toBe(false);
    expect(isHostAllowed("localhost@evil.com", allowed)).toBe(false);
    expect(isHostAllowed("127.0.0.1.evil.com", allowed)).toBe(false);
  });
});

describe("isLoopbackAddress", () => {
  it("accepts loopback and rejects everything else", () => {
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("127.0.0.2")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::ffff:10.1.2.3")).toBe(false);
    expect(isLoopbackAddress("10.1.2.3")).toBe(false);
    expect(isLoopbackAddress("0.0.0.0")).toBe(false);
    expect(isLoopbackAddress("localhost")).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
    expect(isLoopbackBindHost("localhost")).toBe(true);
    expect(isLoopbackBindHost("0.0.0.0")).toBe(false);
    expect(isLoopbackBindHost("::1")).toBe(true);
  });
});

describe("verifyBearer", () => {
  it("accepts the right token only", () => {
    expect(verifyBearer("Bearer secret", "secret")).toBe(true);
    expect(verifyBearer("bearer secret", "secret")).toBe(true);
    expect(verifyBearer("Bearer wrong", "secret")).toBe(false);
    expect(verifyBearer("Bearer secre", "secret")).toBe(false);
    expect(verifyBearer("Bearer secretx", "secret")).toBe(false);
  });
  it("rejects missing or malformed headers without throwing", () => {
    expect(verifyBearer(undefined, "secret")).toBe(false);
    expect(verifyBearer("", "secret")).toBe(false);
    expect(verifyBearer("Basic secret", "secret")).toBe(false);
    expect(verifyBearer("Bearer ", "secret")).toBe(false);
    expect(verifyBearer("secret", "secret")).toBe(false);
  });
});

describe("Cloudflare Access JWT", () => {
  const team = "myteam.cloudflareaccess.com";
  const aud = "aud-tag-123";

  async function setup() {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
    const verify = createCfVerifier({ teamDomain: team, aud }, createLocalJWKSet({ keys: [jwk] }));
    const sign = (opts: { key?: CryptoKey; aud?: string; iss?: string; exp?: string | number } = {}) =>
      new SignJWT({})
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(opts.iss ?? `https://${team}`)
        .setAudience(opts.aud ?? aud)
        .setIssuedAt()
        .setExpirationTime(opts.exp ?? "5m")
        .sign(opts.key ?? privateKey);
    return { verify, sign };
  }

  it("accepts a valid token", async () => {
    const { verify, sign } = await setup();
    expect(await verify(await sign())).toBe(true);
  });
  it("rejects missing, garbage, wrong audience, wrong issuer, expired and badly signed tokens", async () => {
    const { verify, sign } = await setup();
    const other = await generateKeyPair("RS256");
    expect(await verify(undefined)).toBe(false);
    expect(await verify("not-a-jwt")).toBe(false);
    expect(await verify(await sign({ aud: "other" }))).toBe(false);
    expect(await verify(await sign({ iss: "https://evil.cloudflareaccess.com" }))).toBe(false);
    expect(await verify(await sign({ exp: Math.floor(Date.now() / 1000) - 120 }))).toBe(false);
    expect(await verify(await sign({ key: other.privateKey }))).toBe(false);
  });

  it("rejects an alg=none token", async () => {
    const { verify } = await setup();
    const b64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const none = `${b64url({ alg: "none", typ: "JWT" })}.${b64url({
      iss: `https://${team}`,
      aud,
      exp: Math.floor(Date.now() / 1000) + 300,
    })}.`;
    expect(await verify(none)).toBe(false);
  });
});

describe("SlidingWindowLimiter", () => {
  it("allows up to the limit per window then recovers", () => {
    let now = 0;
    const l = new SlidingWindowLimiter(2, 60_000, () => now);
    expect(l.tryAcquire()).toBe(true);
    expect(l.tryAcquire()).toBe(true);
    expect(l.tryAcquire()).toBe(false);
    now = 60_001;
    expect(l.tryAcquire()).toBe(true);
  });
});
