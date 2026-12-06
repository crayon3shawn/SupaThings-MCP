import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AuditLogger } from "./audit-log.js";
import {
  BodyTooLargeError,
  isHostAllowed,
  isLoopbackAddress,
  readBodyLimited,
  SlidingWindowLimiter,
  verifyBearer,
  type CfVerifier,
  type HttpConfig,
} from "./http-security.js";
import { summarizeArgs, redactDeep, maskAuthToken } from "./redact.js";
import { findForbiddenParam, isToolEnabled, isWriteTool } from "./tool-tiers.js";

export type HttpServerDeps = {
  config: HttpConfig;
  audit: AuditLogger;
  cfVerify?: CfVerifier | null;
  /** Hands an authenticated, size-checked, parsed JSON-RPC body to the MCP layer. */
  handleMcp: (req: IncomingMessage, res: ServerResponse, body: unknown) => Promise<void>;
};

const HEADERS_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30_000;

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) {
  if (res.headersSent) return;
  res.writeHead(status, { "Content-Type": "application/json", ...extra });
  res.end(JSON.stringify(body));
}

function closeAfter(req: IncomingMessage, res: ServerResponse) {
  const drop = () => {
    if (!req.destroyed) req.destroy();
  };
  // writableFinished, not writableEnded: end() sets writableEnded before the
  // bytes are flushed, and destroying then truncates the response.
  if (res.writableFinished || res.destroyed) drop();
  else {
    res.once("finish", drop);
    res.once("close", drop);
  }
}

const rpcError = (code: number, message: string) => ({
  jsonrpc: "2.0",
  error: { code, message },
  id: null,
});

export function createHttpServer(deps: HttpServerDeps): Server {
  const { config, audit, cfVerify, handleMcp } = deps;

  const server = createServer(async (req, res) => {
    const deny = (status: number, event: string, body: unknown, extra: Record<string, string> = {}) => {
      audit.log({ event, status, method: req.method, url: (req.url ?? "").split("?")[0] });
      sendJson(res, status, body, extra);
      closeAfter(req, res);
    };

    try {
      // 1. Loopback peer, then Host allowlist. A non-loopback client that sends
      //    Host: localhost would otherwise skip the rebinding check whenever the
      //    process is bound beyond 127.0.0.1. cloudflared on this Mac connects
      //    from 127.0.0.1 and still passes.
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        deny(403, "peer_rejected", { error: "forbidden" });
        return;
      }
      if (!isHostAllowed(req.headers.host, config.allowedHosts)) {
        deny(403, "host_rejected", { error: "forbidden" });
        return;
      }

      // 2. Bearer + optional Cloudflare Access JWT: both must pass
      const bearerOk = verifyBearer(req.headers.authorization, config.token);
      const cfJwt = req.headers["cf-access-jwt-assertion"];
      const cfOk = cfVerify ? await cfVerify(Array.isArray(cfJwt) ? cfJwt[0] : cfJwt) : true;
      if (!bearerOk || !cfOk) {
        deny(401, "auth_failed", { error: "unauthorized" }, { "WWW-Authenticate": "Bearer" });
        return;
      }

      // 3. Method
      if (req.method !== "POST") {
        res.setHeader("Allow", "POST");
        sendJson(res, 405, rpcError(-32000, "Method not allowed"));
        // Drop the unread body so a keep-alive connection cannot treat it as the next request.
        closeAfter(req, res);
        return;
      }

      // 4. Body (size-limited)
      let raw: Buffer;
      try {
        raw = await readBodyLimited(req, config.maxBodyBytes);
      } catch (error) {
        if (error instanceof BodyTooLargeError) {
          audit.log({ event: "body_too_large", status: 413, limit: config.maxBodyBytes });
          sendJson(res, 413, rpcError(-32000, "Payload too large"), { Connection: "close" });
          closeAfter(req, res);
          return;
        }
        throw error;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString("utf8"));
      } catch {
        sendJson(res, 400, rpcError(-32700, "Parse error"));
        return;
      }

      // 5. Log calls to tools that are not enabled in this mode
      for (const msg of Array.isArray(parsed) ? parsed : [parsed]) {
        const m = msg as { method?: unknown; params?: { name?: unknown; arguments?: unknown } } | null;
        if (m?.method === "tools/call" && typeof m.params?.name === "string") {
          if (!isToolEnabled(m.params.name, "http", config.enableTools)) {
            audit.log({ event: "tool_not_enabled", tool: m.params.name });
          }
        }
      }

      await handleMcp(req, res, parsed);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`MCP request error: ${maskAuthToken(message)}\n`);
      sendJson(res, 500, rpcError(-32603, "Internal server error"));
    }
  });

  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.keepAliveTimeout = 5_000;
  return server;
}

// ---- Tool guard: audit + rate limit + redaction around each tool handler -----

type ToolHandler = (...args: any[]) => unknown | Promise<unknown>;

export function createToolGuard(opts: {
  config: HttpConfig;
  audit: AuditLogger;
  limiter?: SlidingWindowLimiter;
}) {
  const { config, audit } = opts;
  const limiter = opts.limiter ?? new SlidingWindowLimiter(config.writeRateLimitPerMin);

  return {
    isEnabled: (name: string) => isToolEnabled(name, "http", config.enableTools),

    wrap(name: string, handler: ToolHandler): ToolHandler {
      return async (...handlerArgs: unknown[]) => {
        // McpServer passes (args, extra) for tools with a schema, (extra) otherwise.
        const args = handlerArgs.length > 1 ? handlerArgs[0] : undefined;
        const started = Date.now();
        const base = { tool: name, args: summarizeArgs(args) };
        const finish = (ok: boolean, extra: Record<string, unknown> = {}) =>
          audit.log({ event: "tool_call", ...base, ok, ms: Date.now() - started, ...extra });

        const forbidden = findForbiddenParam(name, args);
        if (forbidden) {
          finish(false, { error: `forbidden param: ${forbidden}` });
          throw new Error(`Parameter "${forbidden}" is not allowed in HTTP mode`);
        }
        if (isWriteTool(name) && !limiter.tryAcquire()) {
          audit.log({ event: "rate_limited", ...base });
          throw new Error("Rate limit exceeded for write tools; retry later");
        }

        try {
          const result = await handler(...handlerArgs);
          const failed = (result as { isError?: boolean } | null)?.isError === true;
          finish(!failed);
          return redactDeep(result);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const safe = String(summarizeArgs(message));
          finish(false, { error: safe });
          throw new Error(safe);
        }
      };
    },
  };
}
