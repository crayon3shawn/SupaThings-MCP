#!/usr/bin/env node

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  CallToolResultSchema,
  ListToolsResultSchema,
} from "@modelcontextprotocol/sdk/types.js";

function textFromResult(result) {
  return (result.content ?? [])
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

async function main() {
  const client = new Client({
    name: "things-mcp-smoke",
    version: "0.1.0",
  });

  const transport = new StdioClientTransport({
    command: "node",
    args: ["dist/index.js"],
    cwd: process.cwd(),
    stderr: "pipe",
  });

  if (transport.stderr) {
    transport.stderr.on("data", (chunk) => {
      const text = String(chunk).trim();
      if (text) {
        process.stderr.write(`[server-stderr] ${text}\n`);
      }
    });
  }

  try {
    await client.connect(transport);

    const tools = await client.request(
      { method: "tools/list", params: {} },
      ListToolsResultSchema
    );

    const toolNames = new Set(tools.tools.map((tool) => tool.name));
    console.log(`PASS tools/list: ${tools.tools.length} tools`);

    for (const required of [
      "get-headings",
      "get-projects",
      "get-project-structure",
      "get-tagged-items",
      "suggest-headings",
      "suggest-task-placement",
      "summarize-project",
      "validate-headings",
      "get-today",
      "app-status",
      "version",
    ]) {
      if (!toolNames.has(required)) {
        throw new Error(`Missing MCP tool: ${required}`);
      }
    }

    const calls = [
      { name: "app-status", arguments: {} },
      { name: "version", arguments: {} },
      { name: "get-headings", arguments: { include_items: false } },
      {
        name: "suggest-headings",
        arguments: {
          project_title: "Portafolio UX",
          goal: "Organizar el proyecto antes de crear tareas",
          work_type: "design",
        },
      },
      { name: "get-projects", arguments: { include_items: true, detail: "compact", limit: 5 } },
      { name: "get-today", arguments: { detail: "compact", limit: 10 } },
      { name: "get-tags", arguments: {} },
    ];

    let firstTag = null;
    let firstProject = null;

    for (const call of calls) {
      const result = await client.request(
        {
          method: "tools/call",
          params: {
            name: call.name,
            arguments: call.arguments,
          },
        },
        CallToolResultSchema
      );

      const text = textFromResult(result);
      console.log(`PASS tools/call ${call.name}: ${text.split("\n")[0] ?? "(no text)"}`);

      const payload = result.structuredContent?.data;
      if (call.name === "get-tags") {
        const tags = payload?.tags;
        if (Array.isArray(tags) && tags.length > 0 && tags[0].title) {
          firstTag = tags[0].title;
        }
      }
      if (call.name === "get-projects") {
        const projects = payload?.projects;
        if (Array.isArray(projects) && projects.length > 0 && projects[0].id) {
          firstProject = projects[0];
        }
      }
    }

    if (firstProject?.id) {
      const structureResult = await client.request(
        {
          method: "tools/call",
          params: {
            name: "get-project-structure",
            arguments: { project_uuid: firstProject.id },
          },
        },
        CallToolResultSchema
      );
      console.log(
        `PASS tools/call get-project-structure: ${textFromResult(structureResult).split("\n")[0] ?? "(no text)"}`
      );

      const placementResult = await client.request(
        {
          method: "tools/call",
          params: {
            name: "suggest-task-placement",
            arguments: {
              project_uuid: firstProject.id,
              task_titles: [
                "Definir siguiente tarea clave del proyecto",
                "Revisar entregables pendientes",
              ],
            },
          },
        },
        CallToolResultSchema
      );
      console.log(
        `PASS tools/call suggest-task-placement: ${textFromResult(placementResult).split("\n")[0] ?? "(no text)"}`
      );

      const summaryResult = await client.request(
        {
          method: "tools/call",
          params: {
            name: "summarize-project",
            arguments: { project_uuid: firstProject.id },
          },
        },
        CallToolResultSchema
      );
      console.log(
        `PASS tools/call summarize-project: ${textFromResult(summaryResult).split("\n")[0] ?? "(no text)"}`
      );
    } else {
      console.log("SKIP tools/call get-project-structure: no projects available in database");
      console.log("SKIP tools/call suggest-task-placement: no projects available in database");
    }

    if (firstTag) {
      const result = await client.request(
        {
          method: "tools/call",
          params: {
            name: "get-tagged-items",
            arguments: { tag: firstTag },
          },
        },
        CallToolResultSchema
      );
      console.log(
        `PASS tools/call get-tagged-items: ${textFromResult(result).split("\n")[0] ?? "(no text)"}`
      );
    } else {
      console.log("SKIP tools/call get-tagged-items: no tags available in database");
    }
  } finally {
    await transport.close().catch(() => {});
  }
}

main().catch((error) => {
  console.error(`FAIL mcp smoke: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
