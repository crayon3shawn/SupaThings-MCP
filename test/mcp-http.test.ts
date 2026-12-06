import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createHttpServer } from "../src/http-server.js";
import { loadHttpConfig } from "../src/http-security.js";
import { createExclusiveQueue, createStatelessMcpHandler } from "../src/mcp-http.js";

const TOKEN = "s3cret-token";
const servers: import("node:http").Server[] = [];
afterEach(() => {
  servers.splice(0).forEach((s) => s.close());
});

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("exclusive queue", () => {
  it("runs tasks one at a time and continues after a rejection", async () => {
    const enqueue = createExclusiveQueue();
    const order: string[] = [];
    const results = await Promise.allSettled([
      enqueue(async () => {
        order.push("a");
        await sleep(40);
        order.push("a-done");
      }),
      enqueue(async () => {
        order.push("b");
        throw new Error("nope");
      }),
      enqueue(async () => {
        order.push("c");
      }),
    ]);
    expect(order).toEqual(["a", "a-done", "b", "c"]);
    expect(results[1].status).toBe("rejected");
    expect(results[2].status).toBe("fulfilled");
  });
});

describe("stateless MCP handler", () => {
  it("serializes concurrent requests so tool results are not crossed", async () => {
    const server = new McpServer({ name: "test", version: "0.0.0" });
    let active = 0;
    let max = 0;
    server.tool("echo", { v: z.string() }, async ({ v }) => {
      active += 1;
      max = Math.max(max, active);
      await sleep(80);
      active -= 1;
      return { content: [{ type: "text" as const, text: v }] };
    });

    const config = loadHttpConfig({ THINGS_MCP_TOKEN: TOKEN });
    const httpServer = createHttpServer({
      config,
      audit: { path: "", log() {} },
      handleMcp: createStatelessMcpHandler(server),
    });
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    servers.push(httpServer);
    const base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`;

    const call = (id: number, v: string) =>
      fetch(base, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name: "echo", arguments: { v } },
        }),
      });

    const [first, second] = await Promise.all([call(1, "one"), call(2, "two")]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const bodies = [await first.text(), await second.text()];
    const messages = bodies.flatMap((body) =>
      [...body.matchAll(/^data: (.*)$/gm)].map((match) => JSON.parse(match[1]) as {
        id: number;
        result?: { content?: Array<{ text?: string }> };
      })
    );
    const byId = new Map(messages.map((message) => [message.id, message.result?.content?.[0]?.text]));
    expect(byId.get(1)).toBe("one");
    expect(byId.get(2)).toBe("two");
    expect(max).toBe(1);
  });
});

describe("non-loopback peers", () => {
  it("rejects a TCP client that is not on loopback, even with a valid token and Host", async () => {
    const lan = Object.values(networkInterfaces())
      .flat()
      .find((entry) => entry && entry.family === "IPv4" && !entry.internal)?.address;
    if (!lan) return;

    const config = loadHttpConfig({ THINGS_MCP_TOKEN: TOKEN });
    const httpServer = createHttpServer({
      config,
      audit: { path: "", log() {} },
      handleMcp: async (_req, res) => {
        res.writeHead(200).end('{"ok":true}');
      },
    });
    await new Promise<void>((resolve) => httpServer.listen(0, "0.0.0.0", resolve));
    servers.push(httpServer);
    const port = (httpServer.address() as AddressInfo).port;

    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          host: lan,
          port,
          path: "/mcp",
          method: "POST",
          headers: {
            Host: "localhost",
            Authorization: `Bearer ${TOKEN}`,
            "Content-Type": "application/json",
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on("error", reject);
      req.end("{}");
    });
    expect(status).toBe(403);
  });
});
