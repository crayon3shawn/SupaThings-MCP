import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

/**
 * Runs async tasks one at a time. A rejection does not stall the queue.
 * The MCP SDK's Server keeps a single transport: connecting a second one
 * replaces it, and closing either calls the shared onclose, which drops the
 * other request's response. HTTP requests must therefore be serialized.
 */
export function createExclusiveQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = tail.then(fn, fn) as Promise<T>;
    tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };
}

function waitUntilSettled(res: ServerResponse): Promise<void> {
  if (res.writableEnded || res.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => resolve();
    res.once("finish", done);
    res.once("close", done);
  });
}

/**
 * Stateless Streamable HTTP handler. One transport per request, and the next
 * request does not connect until this response has finished and the transport
 * has closed. Tool handlers inside a single JSON-RPC batch still run together
 * on that one transport, which is what the SDK's send() expects.
 */
export function createStatelessMcpHandler(server: McpServer) {
  const enqueue = createExclusiveQueue();
  return (req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> =>
    enqueue(async () => {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await server.connect(transport);
      try {
        await transport.handleRequest(req, res, body);
        await waitUntilSettled(res);
      } finally {
        try {
          await transport.close();
        } catch {
          // The response may already be finished.
        }
      }
    });
}
