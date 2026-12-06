import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { parseEnableTools } from "./tool-tiers.js";

export class HttpConfigError extends Error {}

export type CloudflareAccessConfig = { teamDomain: string; aud: string };

export type HttpConfig = {
  token: string;
  allowedHosts: string[];
  cfAccess: CloudflareAccessConfig | null;
  enableTools: Set<string>;
  writeRateLimitPerMin: number;
  maxBodyBytes: number;
  auditLogPath: string | undefined;
};

const DEFAULT_ALLOWED_HOSTS = "localhost,127.0.0.1";
const CF_DOMAIN_SUFFIX = ".cloudflareaccess.com";

/** Hard ceiling so a huge THINGS_MCP_MAX_BODY_BYTES cannot disable the limit or buffer unbounded input. */
export const MAX_BODY_BYTES_CAP = 8 * 1024 * 1024;

function parsePositiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new HttpConfigError(`${name} must be a positive integer (got "${raw}")`);
  }
  const value = Number(raw);
  // Number("9".repeat(400)) is Infinity, which would make `size > max` never true.
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new HttpConfigError(`${name} must be a positive integer (got "${raw}")`);
  }
  if (name === "THINGS_MCP_MAX_BODY_BYTES" && value > MAX_BODY_BYTES_CAP) {
    throw new HttpConfigError(
      `${name} must be <= ${MAX_BODY_BYTES_CAP} (got "${raw}")`
    );
  }
  return value;
}

/** Accepts "team", "team.cloudflareaccess.com" or "https://team.cloudflareaccess.com/". */
export function normalizeTeamDomain(raw: string): string {
  let value = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (value && !value.includes(".")) value += CF_DOMAIN_SUFFIX;
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(value)) {
    throw new HttpConfigError(
      "CF_ACCESS_TEAM_DOMAIN must be <team> or <team>.cloudflareaccess.com"
    );
  }
  return value;
}

export function loadHttpConfig(env: NodeJS.ProcessEnv): HttpConfig {
  // Trim so a trailing newline from a plist or env file does not make every request 401.
  const token = (env.THINGS_MCP_TOKEN ?? "").trim();
  if (!token) {
    throw new HttpConfigError(
      "THINGS_MCP_TOKEN is required when THINGS_MCP_TRANSPORT=http (refusing to start without authentication)"
    );
  }

  const team = env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const aud = env.CF_ACCESS_AUD?.trim();
  if (Boolean(team) !== Boolean(aud)) {
    throw new HttpConfigError(
      "CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD must be set together (or both left unset)"
    );
  }

  const allowedHosts = (env.THINGS_MCP_ALLOWED_HOSTS?.trim() || DEFAULT_ALLOWED_HOSTS)
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (allowedHosts.length === 0) {
    throw new HttpConfigError("THINGS_MCP_ALLOWED_HOSTS must contain at least one host");
  }

  let enableTools: Set<string>;
  try {
    enableTools = parseEnableTools(env.THINGS_MCP_ENABLE_TOOLS);
  } catch (error) {
    throw new HttpConfigError(error instanceof Error ? error.message : String(error));
  }

  return {
    token,
    allowedHosts,
    cfAccess: team && aud ? { teamDomain: normalizeTeamDomain(team), aud } : null,
    enableTools,
    writeRateLimitPerMin: parsePositiveInt(env, "THINGS_MCP_WRITE_RATE_LIMIT_PER_MIN", 30),
    maxBodyBytes: parsePositiveInt(env, "THINGS_MCP_MAX_BODY_BYTES", 1024 * 1024),
    auditLogPath: env.THINGS_MCP_AUDIT_LOG,
  };
}

// ---- Peer address ---------------------------------------------------------

/**
 * True for loopback peers. Node may report IPv4 clients as `::ffff:127.0.0.1`
 * and the whole 127.0.0.0/8 is loopback. Non-loopback TCP clients are rejected
 * so binding `0.0.0.0` cannot skip the Host allowlist by sending `Host: localhost`.
 */
export function isLoopbackAddress(address: string | undefined | null): boolean {
  if (!address) return false;
  const value = address.trim().toLowerCase();
  if (value === "::1" || value === "[::1]") return true;
  const v4 = value.startsWith("::ffff:") ? value.slice("::ffff:".length) : value;
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v4);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => n > 255)) return false;
  return octets[0] === 127;
}

export function isLoopbackBindHost(host: string): boolean {
  const value = host.trim().toLowerCase();
  return value === "localhost" || isLoopbackAddress(value);
}

// ---- Host allowlist -------------------------------------------------------

function splitHostPort(value: string): { host: string; port: string | null } {
  const v = value.trim().toLowerCase();
  if (v.startsWith("[")) {
    const end = v.indexOf("]");
    if (end === -1) return { host: v, port: null };
    const rest = v.slice(end + 1);
    return { host: v.slice(0, end + 1), port: rest.startsWith(":") ? rest.slice(1) : null };
  }
  const idx = v.lastIndexOf(":");
  if (idx !== -1 && v.indexOf(":") === idx) return { host: v.slice(0, idx), port: v.slice(idx + 1) };
  return { host: v, port: null };
}

/**
 * Host header check. An allowlist entry without a port ("example.com") matches that
 * host on any port; an entry with a port ("example.com:8051") must match exactly.
 */
export function isHostAllowed(hostHeader: string | undefined, allowed: readonly string[]): boolean {
  if (!hostHeader) return false;
  const actual = splitHostPort(hostHeader);
  if (!actual.host) return false;
  return allowed.some((entry) => {
    const want = splitHostPort(entry);
    return want.host === actual.host && (want.port === null || want.port === actual.port);
  });
}

// ---- Bearer ---------------------------------------------------------------

const sha256 = (value: string) => createHash("sha256").update(value).digest();

export function verifyBearer(authorization: string | undefined, expectedToken: string): boolean {
  const match = /^Bearer[ \t]+(.+)$/i.exec(authorization ?? "");
  const presented = match ? match[1].trim() : "";
  // Hash first so lengths are equal and comparison is constant-time.
  const ok = timingSafeEqual(sha256(presented), sha256(expectedToken));
  return ok && presented.length > 0;
}

// ---- Cloudflare Access ----------------------------------------------------

export type CfVerifier = (jwt: string | undefined) => Promise<boolean>;

export function createCfVerifier(
  cfg: CloudflareAccessConfig,
  keyResolver?: JWTVerifyGetKey
): CfVerifier {
  const issuer = `https://${cfg.teamDomain}`;
  const getKey =
    keyResolver ?? createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  return async (jwt) => {
    if (!jwt) return false;
    try {
      await jwtVerify(jwt, getKey, {
        issuer,
        audience: cfg.aud,
        algorithms: ["RS256"],
        requiredClaims: ["exp"],
      });
      return true;
    } catch {
      return false;
    }
  };
}

// ---- Rate limiting --------------------------------------------------------

export class SlidingWindowLimiter {
  private hits: number[] = [];
  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now
  ) {}

  /** Returns true if the action is allowed (and records it). */
  tryAcquire(): boolean {
    const t = this.now();
    this.hits = this.hits.filter((h) => t - h < this.windowMs);
    if (this.hits.length >= this.limit) return false;
    this.hits.push(t);
    return true;
  }
}

// ---- Body reading ---------------------------------------------------------

export class BodyTooLargeError extends Error {}

export function readBodyLimited(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > maxBytes) {
      reject(new BodyTooLargeError());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      req.removeListener("data", onData);
      fn();
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        finish(() => reject(new BodyTooLargeError()));
        return;
      }
      chunks.push(chunk);
    };
    req.on("data", onData);
    req.on("end", () => finish(() => resolve(Buffer.concat(chunks))));
    req.on("error", (err) => finish(() => reject(err)));
    req.on("aborted", () => finish(() => reject(new Error("request aborted"))));
  });
}
