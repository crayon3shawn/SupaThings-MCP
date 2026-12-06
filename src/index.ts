#!/usr/bin/env node

import os from "os";
import path from "path";
import { access, readdir } from "fs/promises";
import { execFile } from "child_process";
import { promisify } from "util";
import { DatabaseSync } from "node:sqlite";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import {
  applyLimit,
  toCompactArea,
  toCompactTag,
  toTaskView,
  type DetailLevel,
} from "./views.js";
import {
  buildHeadingCreationPrompt,
  buildNewProjectStructurePrompt,
  inferHeadingTemplate,
  normalizeHeadingName,
  uniqueHeadingNames,
} from "./headings.js";
import { buildProjectStructure } from "./project-structure.js";
import { summarizeProject } from "./project-summary.js";
import { suggestTaskPlacement } from "./task-placement.js";
import { createAuditLogger, resolveAuditLogPath } from "./audit-log.js";
import { createHttpServer, createToolGuard } from "./http-server.js";
import { createCfVerifier, HttpConfigError, loadHttpConfig } from "./http-security.js";
import {
  buildLogCompletedScript,
  buildOsascriptArgs,
  THINGS_ID_PATTERN,
} from "./applescript.js";

const execFileAsync = promisify(execFile);
const THINGS_APP_NAME = "Things3";
const THINGS_APP_PATH = "/Applications/Things3.app";
const THINGS_APP_SCRIPT_TARGET = THINGS_APP_PATH;
const THINGS_GROUP_CONTAINER = path.join(
  os.homedir(),
  "Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac"
);
const LEGACY_DATABASE_PATH = path.join(
  THINGS_GROUP_CONTAINER,
  "Things Database.thingsdatabase",
  "main.sqlite"
);
const SETTINGS_UUID = "RhAzEf6qDxCD5PmnZVtBZR";

type ItemType = "to-do" | "project" | "heading";
type ItemStatus = "incomplete" | "canceled" | "completed";
type StartBucket = "Inbox" | "Anytime" | "Someday" | "";

type ChecklistItem = {
  id: string;
  title: string;
  status: ItemStatus;
  stopDate: string | null;
};

type TaskRecord = {
  id: string;
  type: ItemType;
  title: string;
  status: ItemStatus;
  trashed: boolean;
  notes: string;
  start: StartBucket;
  startDate: string | null;
  deadline: string | null;
  deadlineSuppressed: boolean;
  stopDate: string | null;
  created: string | null;
  modified: string | null;
  areaId: string | null;
  areaTitle: string | null;
  projectId: string | null;
  projectTitle: string | null;
  headingId: string | null;
  headingTitle: string | null;
  tags: string[];
  checklist: ChecklistItem[];
  index: number;
  todayIndex: number;
};

type AreaRecord = {
  id: string;
  title: string;
  tags: string[];
  projects?: TaskRecord[];
  todos?: TaskRecord[];
};

type TagRecord = {
  id: string;
  title: string;
  shortcut: string | null;
};

const server = new McpServer({
  name: "supathings-mcp",
  version: "0.4.0",
});

const transportMode = process.env.THINGS_MCP_TRANSPORT ?? "stdio";
const httpHost = process.env.THINGS_MCP_HOST ?? "127.0.0.1";
const httpPort = parseInt(process.env.THINGS_MCP_PORT ?? "8051", 10);

// HTTP mode: validate security config first (fail closed), then gate/wrap tool registration.
// stdio mode is left completely untouched.
let httpRuntime: ReturnType<typeof loadHttpConfig> | null = null;
let httpAudit: ReturnType<typeof createAuditLogger> | null = null;
if (transportMode === "http") {
  try {
    httpRuntime = loadHttpConfig(process.env);
  } catch (error) {
    if (error instanceof HttpConfigError) {
      process.stderr.write(`SupaThings MCP: ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
  httpAudit = createAuditLogger(resolveAuditLogPath(httpRuntime.auditLogPath));
  const guard = createToolGuard({ config: httpRuntime, audit: httpAudit });
  const registerTool = server.tool.bind(server) as (...args: unknown[]) => unknown;
  (server as { tool: unknown }).tool = (name: string, ...rest: unknown[]) => {
    if (!guard.isEnabled(name)) return undefined;
    const last = rest.length - 1;
    rest[last] = guard.wrap(name, rest[last] as never);
    return registerTool(name, ...rest);
  };
}

function text(value: unknown): string {
  return String(value ?? "");
}

function mapType(value: unknown): ItemType {
  switch (Number(value)) {
    case 1:
      return "project";
    case 2:
      return "heading";
    default:
      return "to-do";
  }
}

function mapStatus(value: unknown): ItemStatus {
  switch (Number(value)) {
    case 2:
      return "canceled";
    case 3:
      return "completed";
    default:
      return "incomplete";
  }
}

function mapStart(value: unknown): StartBucket {
  switch (Number(value)) {
    case 0:
      return "Inbox";
    case 1:
      return "Anytime";
    case 2:
      return "Someday";
    default:
      return "";
  }
}

function parseUnixTimestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return new Date(numeric * 1000).toISOString();
}

function parseThingsDate(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;

  // Things stores date-only values as a packed day code left-shifted by 7 bits.
  // Older assumptions that decoded the raw integer directly produced years like 8104.
  const dayCode = (numeric & 0x7f) === 0 ? numeric >> 7 : numeric;
  const year = dayCode >> 9;
  const month = (dayCode >> 5) & 0x0f;
  const day = dayCode & 0x1f;

  if (!year || !month || !day) return null;
  return `${year.toString().padStart(4, "0")}-${month
    .toString()
    .padStart(2, "0")}-${day.toString().padStart(2, "0")}`;
}

function toDateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function daysFromNow(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return toDateOnly(date);
}

function parseRelativePeriod(period: string): Date {
  const match = /^(\d+)([dwmy])$/i.exec(period.trim());
  if (!match) {
    throw new Error(`Invalid period "${period}". Use forms like 3d, 1w, 2m, 1y.`);
  }

  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const date = new Date();

  switch (unit) {
    case "d":
      date.setDate(date.getDate() - amount);
      break;
    case "w":
      date.setDate(date.getDate() - amount * 7);
      break;
    case "m":
      date.setMonth(date.getMonth() - amount);
      break;
    case "y":
      date.setFullYear(date.getFullYear() - amount);
      break;
  }

  return date;
}

function buildTextResponse(message: string, data?: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: message,
      },
    ],
    structuredContent: data ? { data } : undefined,
  };
}

async function runCommand(command: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync(command, args);
    return stdout.trim();
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown command error";
    throw new Error(`${command} failed: ${message}`);
  }
}

async function assertThingsInstalled(): Promise<void> {
  const candidates = [THINGS_APP_PATH, THINGS_APP_NAME, "Things"];

  for (const candidate of candidates) {
    try {
      await runCommand("open", ["-Ra", candidate]);
      return;
    } catch {
      continue;
    }
  }

  throw new Error("Unable to find Things 3 in /Applications or by app name");
}

async function runAppleScript(script: string, argv: readonly string[] = []): Promise<string> {
  await assertThingsInstalled();
  return runCommand("osascript", buildOsascriptArgs(script, argv));
}

async function tryAppleScript(
  script: string,
  argv: readonly string[] = []
): Promise<{ ok: true; output: string } | { ok: false; error: string }> {
  try {
    return { ok: true, output: await runAppleScript(script, argv) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function getAppleScriptOperationalStatus(): Promise<{
  available: boolean;
  operational: boolean;
  appVersion: string | null;
  availabilityError: string | null;
  operationalError: string | null;
}> {
  const versionResult = await tryAppleScript(
    `tell application "${THINGS_APP_SCRIPT_TARGET}" to return version`
  );
  const operationalResult = await tryAppleScript(
    `tell application "${THINGS_APP_SCRIPT_TARGET}" to count lists`
  );

  return {
    available: versionResult.ok,
    operational: versionResult.ok && operationalResult.ok,
    appVersion: versionResult.ok ? versionResult.output : null,
    availabilityError: versionResult.ok ? null : versionResult.error,
    operationalError: operationalResult.ok ? null : operationalResult.error,
  };
}

async function openThingsURL(command: string, params?: string): Promise<string> {
  await assertThingsInstalled();
  const query = params ? `?${params}` : "";
  const url = `things:///${command}${query}`;

  try {
    await runAppleScript(`do shell script "open -g \\"${url}\\""`);
  } catch {
    await runCommand("open", ["-g", url]);
  }

  return url;
}

async function findDatabasePath(): Promise<string> {
  if (process.env.THINGSDB) {
    return process.env.THINGSDB;
  }

  const entries = await readdir(THINGS_GROUP_CONTAINER, { withFileTypes: true }).catch(
    () => []
  );
  const candidates = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("ThingsData-"))
    .sort((a, b) => b.name.localeCompare(a.name))
    .map((entry) =>
      path.join(
        THINGS_GROUP_CONTAINER,
        entry.name,
        "Things Database.thingsdatabase",
        "main.sqlite"
      )
    );

  for (const candidate of [...candidates, LEGACY_DATABASE_PATH]) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      continue;
    }
  }

  throw new Error(
    "Things database not found. Open Things 3 at least once on this Mac, or set THINGSDB."
  );
}

async function withDatabase<T>(operation: (db: DatabaseSync) => T): Promise<T> {
  const databasePath = await findDatabasePath();
  const db = new DatabaseSync(databasePath, { readOnly: true });

  try {
    db.exec("PRAGMA query_only = ON");
    return operation(db);
  } finally {
    db.close();
  }
}

function getTagsByTask(db: DatabaseSync): Map<string, string[]> {
  const rows = db
    .prepare(
      `
      SELECT TASK_TAG.tasks AS task_id, TAG.title AS tag_title
      FROM TMTaskTag AS TASK_TAG
      LEFT JOIN TMTag AS TAG ON TAG.uuid = TASK_TAG.tags
      ORDER BY TAG."index"
      `
    )
    .all() as Array<{ task_id: string; tag_title: string | null }>;

  const result = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.tag_title) continue;
    const current = result.get(row.task_id) ?? [];
    current.push(row.tag_title);
    result.set(row.task_id, current);
  }
  return result;
}

function getChecklistByTask(db: DatabaseSync): Map<string, ChecklistItem[]> {
  const rows = db
    .prepare(
      `
      SELECT
        task AS task_id,
        uuid,
        title,
        status,
        stopDate
      FROM TMChecklistItem
      ORDER BY "index"
      `
    )
    .all() as Array<{
      task_id: string;
      uuid: string;
      title: string;
      status: number;
      stopDate: number | null;
    }>;

  const result = new Map<string, ChecklistItem[]>();
  for (const row of rows) {
    const current = result.get(row.task_id) ?? [];
    current.push({
      id: row.uuid,
      title: row.title,
      status: mapStatus(row.status),
      stopDate: parseUnixTimestamp(row.stopDate),
    });
    result.set(row.task_id, current);
  }
  return result;
}

function getTaskBaseRows(db: DatabaseSync) {
  return db
    .prepare(
      `
      SELECT DISTINCT
        TASK.uuid,
        TASK.type,
        TASK.trashed,
        TASK.title,
        TASK.status,
        TASK.notes,
        TASK.start,
        TASK.startDate,
        TASK.deadline,
        TASK.deadlineSuppressionDate,
        TASK.stopDate,
        TASK.creationDate,
        TASK.userModificationDate,
        TASK.todayIndex,
        TASK."index" AS itemIndex,
        AREA.uuid AS area,
        AREA.title AS area_title,
        PROJECT.uuid AS project,
        PROJECT.title AS project_title,
        HEADING.uuid AS heading,
        HEADING.title AS heading_title,
        PROJECT_OF_HEADING.uuid AS project_of_heading,
        PROJECT_OF_HEADING.title AS project_of_heading_title
      FROM TMTask AS TASK
      LEFT JOIN TMTask AS PROJECT ON TASK.project = PROJECT.uuid
      LEFT JOIN TMArea AS AREA ON TASK.area = AREA.uuid
      LEFT JOIN TMTask AS HEADING ON TASK.heading = HEADING.uuid
      LEFT JOIN TMTask AS PROJECT_OF_HEADING ON HEADING.project = PROJECT_OF_HEADING.uuid
      WHERE TASK.rt1_recurrenceRule IS NULL
      ORDER BY TASK."index"
      `
    )
    .all() as Array<Record<string, unknown>>;
}

function getAllTasks(db: DatabaseSync): TaskRecord[] {
  const tagsByTask = getTagsByTask(db);
  const checklistByTask = getChecklistByTask(db);
  const rows = getTaskBaseRows(db);

  return rows.map((row) => {
    const directProjectId = text(row.project) || null;
    const directProjectTitle = text(row.project_title) || null;
    const projectOfHeadingId = text(row.project_of_heading) || null;
    const projectOfHeadingTitle = text(row.project_of_heading_title) || null;
    const projectId = directProjectId ?? projectOfHeadingId;
    const projectTitle = directProjectTitle ?? projectOfHeadingTitle;
    const id = text(row.uuid);

    return {
      id,
      type: mapType(row.type),
      title: text(row.title),
      status: mapStatus(row.status),
      trashed: Boolean(row.trashed),
      notes: text(row.notes),
      start: mapStart(row.start),
      startDate: parseThingsDate(row.startDate),
      deadline: parseThingsDate(row.deadline),
      deadlineSuppressed: row.deadlineSuppressionDate !== null && row.deadlineSuppressionDate !== undefined,
      stopDate: parseUnixTimestamp(row.stopDate),
      created: parseUnixTimestamp(row.creationDate),
      modified: parseUnixTimestamp(row.userModificationDate),
      areaId: text(row.area) || null,
      areaTitle: text(row.area_title) || null,
      projectId,
      projectTitle,
      headingId: text(row.heading) || null,
      headingTitle: text(row.heading_title) || null,
      tags: tagsByTask.get(id) ?? [],
      checklist: checklistByTask.get(id) ?? [],
      index: Number(row.itemIndex) || 0,
      todayIndex: Number(row.todayIndex) || 0,
    };
  });
}

function getAreas(db: DatabaseSync, tasks: TaskRecord[], includeItems = false): AreaRecord[] {
  const rows = db
    .prepare(
      `
      SELECT AREA.uuid, AREA.title
      FROM TMArea AS AREA
      ORDER BY AREA."index"
      `
    )
    .all() as Array<{ uuid: string; title: string }>;

  const areaTags = db
    .prepare(
      `
      SELECT AREA_TAG.areas AS area_id, TAG.title AS tag_title
      FROM TMAreaTag AS AREA_TAG
      LEFT JOIN TMTag AS TAG ON TAG.uuid = AREA_TAG.tags
      ORDER BY TAG."index"
      `
    )
    .all() as Array<{ area_id: string; tag_title: string | null }>;

  const tagsByArea = new Map<string, string[]>();
  for (const row of areaTags) {
    if (!row.tag_title) continue;
    const current = tagsByArea.get(row.area_id) ?? [];
    current.push(row.tag_title);
    tagsByArea.set(row.area_id, current);
  }

  return rows.map((row) => {
    const area: AreaRecord = {
      id: row.uuid,
      title: row.title,
      tags: tagsByArea.get(row.uuid) ?? [],
    };

    if (includeItems) {
      area.projects = tasks.filter(
        (task) =>
          task.type === "project" &&
          task.areaId === row.uuid &&
          !task.trashed
      );
      area.todos = tasks.filter(
        (task) =>
          task.type === "to-do" &&
          task.areaId === row.uuid &&
          !task.trashed &&
          !task.projectId
      );
    }

    return area;
  });
}

function getTags(db: DatabaseSync): TagRecord[] {
  return db
    .prepare(
      `
      SELECT uuid, title, shortcut
      FROM TMTag
      ORDER BY "index"
      `
    )
    .all() as Array<TagRecord>;
}

function getDatabaseVersion(db: DatabaseSync): string {
  const row = db
    .prepare(`SELECT value FROM Meta WHERE key = 'databaseVersion'`)
    .get() as { value?: string } | undefined;
  return row?.value ?? "";
}

function getAuthToken(db: DatabaseSync): string | null {
  const row = db
    .prepare(
      `
      SELECT uriSchemeAuthenticationToken
      FROM TMSettings
      WHERE uuid = ?
      `
    )
    .get(SETTINGS_UUID) as { uriSchemeAuthenticationToken?: string } | undefined;
  return row?.uriSchemeAuthenticationToken ?? null;
}

function filterNonTrashedIncompleteTodos(tasks: TaskRecord[]) {
  return tasks.filter(
    (task) => task.type === "to-do" && !task.trashed && task.status === "incomplete"
  );
}

function getSomedayContext(tasks: TaskRecord[]) {
  const somedayProjectIds = new Set(
    tasks
      .filter(
        (task) =>
          task.type === "project" &&
          !task.trashed &&
          task.start === "Someday"
      )
      .map((task) => task.id)
  );
  const headingToProject = new Map<string, string>();

  for (const task of tasks) {
    if (
      task.type === "heading" &&
      !task.trashed &&
      task.projectId &&
      somedayProjectIds.has(task.projectId)
    ) {
      headingToProject.set(task.id, task.projectId);
    }
  }

  return { somedayProjectIds, headingToProject };
}

function isTaskInSomedayProject(
  task: TaskRecord,
  somedayProjectIds: Set<string>,
  headingToProject: Map<string, string>
) {
  if (task.projectId && somedayProjectIds.has(task.projectId)) return true;
  if (!task.projectId && task.headingId && headingToProject.has(task.headingId)) return true;
  return false;
}

function filterOutSomedayProjectTasks(tasks: TaskRecord[]) {
  const { somedayProjectIds, headingToProject } = getSomedayContext(tasks);
  return tasks.filter(
    (task) => !isTaskInSomedayProject(task, somedayProjectIds, headingToProject)
  );
}

function sortByStopDateDescending(tasks: TaskRecord[]) {
  return [...tasks].sort((a, b) => (b.stopDate ?? "").localeCompare(a.stopDate ?? ""));
}

function getTodayTodos(tasks: TaskRecord[]) {
  const today = toDateOnly(new Date());
  const incomplete = filterOutSomedayProjectTasks(filterNonTrashedIncompleteTodos(tasks));

  const regularToday = incomplete.filter(
    (task) =>
      task.start === "Anytime" &&
      task.startDate !== null &&
      task.startDate <= today
  );

  const unconfirmedScheduled = incomplete.filter(
    (task) =>
      task.start === "Someday" &&
      task.startDate !== null &&
      task.startDate < today
  );

  const overdue = incomplete.filter(
    (task) =>
      task.deadline !== null &&
      task.deadline < today &&
      !task.deadlineSuppressed
  );

  const byId = new Map<string, TaskRecord>();
  for (const task of [...regularToday, ...unconfirmedScheduled, ...overdue]) {
    byId.set(task.id, task);
  }

  return [...byId.values()].sort((a, b) => {
    if (a.todayIndex !== b.todayIndex) return a.todayIndex - b.todayIndex;
    return (a.startDate ?? "").localeCompare(b.startDate ?? "");
  });
}

function getUpcomingTodos(tasks: TaskRecord[]) {
  const today = toDateOnly(new Date());
  return filterOutSomedayProjectTasks(filterNonTrashedIncompleteTodos(tasks)).filter(
    (task) =>
      task.start === "Someday" &&
      task.startDate !== null &&
      task.startDate > today
  );
}

function getAnytimeTodos(tasks: TaskRecord[]) {
  return filterOutSomedayProjectTasks(filterNonTrashedIncompleteTodos(tasks)).filter(
    (task) => task.start === "Anytime"
  );
}

function getSomedayTodos(tasks: TaskRecord[]) {
  const incomplete = filterNonTrashedIncompleteTodos(tasks);
  const { somedayProjectIds, headingToProject } = getSomedayContext(tasks);
  const byId = new Map<string, TaskRecord>();

  for (const task of incomplete) {
    if (task.start === "Someday" && task.startDate === null) {
      byId.set(task.id, task);
      continue;
    }

    if (isTaskInSomedayProject(task, somedayProjectIds, headingToProject)) {
      byId.set(task.id, task);
    }
  }

  return [...byId.values()];
}

function getInboxTodos(tasks: TaskRecord[]) {
  return filterNonTrashedIncompleteTodos(tasks).filter((task) => task.start === "Inbox");
}

function getLogbookTodos(tasks: TaskRecord[]) {
  return sortByStopDateDescending(
    tasks.filter(
      (task) =>
        !task.trashed &&
        task.type === "to-do" &&
        (task.status === "completed" || task.status === "canceled")
    )
  );
}

function getTrashItems(tasks: TaskRecord[]) {
  return tasks.filter((task) => task.trashed);
}

function matchesQuery(task: TaskRecord | AreaRecord | TagRecord, query: string) {
  const lower = query.toLowerCase();
  const values: string[] = [];

  if ("title" in task) values.push(task.title);
  if ("notes" in task) values.push(task.notes);
  if ("tags" in task && Array.isArray(task.tags)) values.push(...task.tags);
  if ("projectTitle" in task && task.projectTitle) values.push(task.projectTitle);
  if ("headingTitle" in task && task.headingTitle) values.push(task.headingTitle);
  if ("areaTitle" in task && task.areaTitle) values.push(task.areaTitle);
  if ("shortcut" in task && task.shortcut) values.push(task.shortcut);

  return values.some((value) => value.toLowerCase().includes(lower));
}

type StructuredProjectInput = {
  title: string;
  notes?: string;
  when?: string;
  deadline?: string;
  tags?: string[];
  areaId?: string;
  area?: string;
  headings: string[];
  todosByHeading?: Record<string, string[]>;
  todos?: string[];
};

function buildStructuredProjectPayload(input: StructuredProjectInput) {
  const normalizedTodosByHeading = new Map<string, string[]>();

  for (const [heading, todos] of Object.entries(input.todosByHeading ?? {})) {
    normalizedTodosByHeading.set(normalizeHeadingName(heading), todos.filter(Boolean));
  }

  const items: Array<Record<string, unknown>> = [];

  for (const heading of input.headings) {
    items.push({
      type: "heading",
      attributes: {
        title: heading,
      },
    });

    for (const todoTitle of normalizedTodosByHeading.get(normalizeHeadingName(heading)) ?? []) {
      items.push({
        type: "to-do",
        attributes: {
          title: todoTitle,
        },
      });
    }
  }

  for (const todoTitle of input.todos ?? []) {
    items.push({
      type: "to-do",
      attributes: {
        title: todoTitle,
      },
    });
  }

  const attributes: Record<string, unknown> = {
    title: input.title,
    items,
  };

  if (input.notes) attributes.notes = input.notes;
  if (input.when) attributes.when = input.when;
  if (input.deadline) attributes.deadline = input.deadline;
  if (input.tags?.length) attributes.tags = input.tags;
  if (input.areaId) attributes["area-id"] = input.areaId;
  else if (input.area) attributes.area = input.area;

  return [
    {
      type: "project",
      attributes,
    },
  ];
}

function encodeQueryValue(value: string): string {
  return encodeURIComponent(value);
}

function buildURLParams(
  params: Record<string, string | boolean | string[] | undefined>,
  newlineKeys = new Set<string>()
) {
  const entries: string[] = [];

  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      const joined = newlineKeys.has(key) ? value.join("\n") : value.join(",");
      entries.push(`${encodeQueryValue(key)}=${encodeQueryValue(joined)}`);
      continue;
    }
    if (typeof value === "boolean") {
      entries.push(`${encodeQueryValue(key)}=${encodeQueryValue(value.toString())}`);
      continue;
    }
    entries.push(`${encodeQueryValue(key)}=${encodeQueryValue(value)}`);
  }

  return entries.join("&");
}

async function enrichWriteParams(
  command: string,
  params: Record<string, string | boolean | string[] | undefined>
) {
  if (
    (command === "update" || command === "update-project" || command === "json") &&
    !params["auth-token"]
  ) {
    const token = await withDatabase((db) => getAuthToken(db)).catch(() => null);
    if (token) {
      params["auth-token"] = token;
    }
  }

  return params;
}

server.tool("app-status", {}, async () => {
  await assertThingsInstalled();
  const databasePath = await findDatabasePath().catch(() => null);
  const appleScriptStatus = await getAppleScriptOperationalStatus();
  const isRunning = await tryAppleScript(`
tell application "System Events"
	return (exists process "${THINGS_APP_NAME}") as text
end tell
  `.trim());

  return buildTextResponse("Checked Things availability", {
    application: THINGS_APP_NAME,
    installed: true,
    running: isRunning.ok ? isRunning.output.toLowerCase() === "true" : null,
    appleScriptAvailable: appleScriptStatus.available,
    appleScriptOperational: appleScriptStatus.operational,
    appleScriptError: appleScriptStatus.availabilityError,
    appleScriptOperationalError: appleScriptStatus.operationalError,
    appVersion: appleScriptStatus.appVersion,
    databasePath,
  });
});

server.tool(
  "get-areas",
  {
    include_items: z.boolean().optional().describe("Include projects and tasks within areas"),
  },
  async ({ include_items }) => {
    const data = await withDatabase((db) => {
      const tasks = getAllTasks(db);
      return getAreas(db, tasks, include_items ?? false);
    });
    return buildTextResponse(`Found ${data.length} areas`, { areas: data });
  }
);

server.tool(
  "get-tags",
  {
    include_items: z.boolean().optional().describe("Include items tagged with each tag"),
  },
  async ({ include_items }) => {
    const data = await withDatabase((db) => {
      const tags = getTags(db);
      if (!include_items) return tags;

      const tasks = getAllTasks(db);
      return tags.map((tag) => ({
        ...tag,
        items: tasks.filter((task) => task.tags.includes(tag.title)),
      }));
    });
    return buildTextResponse(`Found ${data.length} tags`, { tags: data });
  }
);

server.tool(
  "get-projects",
  {
    include_items: z.boolean().optional().describe("Include headings and todos within projects"),
    status: z.string().optional().describe("Optional status filter"),
    area: z.string().optional().describe("Optional area UUID or title filter"),
    query: z.string().optional().describe("Optional text search"),
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of projects to return"),
  },
  async ({ include_items, status, area, query, detail, limit }) => {
    const requestedDetail = detail ?? "compact";
    const projects = await withDatabase((db) => {
      const tasks = getAllTasks(db);
      let result = tasks.filter((task) => task.type === "project" && !task.trashed);

      if (status) {
        result = result.filter((task) => task.status === status.toLowerCase());
      }

      if (area) {
        const lower = area.toLowerCase();
        result = result.filter(
          (task) =>
            task.areaId?.toLowerCase() === lower ||
            task.areaTitle?.toLowerCase() === lower
        );
      }

      if (query) {
        result = result.filter((task) => matchesQuery(task, query));
      }

      result = applyLimit(result, limit);

      if (!include_items) {
        return result.map((project) => toTaskView(project, requestedDetail));
      }

      return result.map((project) => ({
        ...toTaskView(project, requestedDetail),
        headings: tasks
          .filter(
            (task) =>
              task.type === "heading" &&
              task.projectId === project.id &&
              !task.trashed
          )
          .map((task) => toTaskView(task, requestedDetail)),
        items: tasks
          .filter(
            (task) =>
              task.type === "to-do" &&
              task.projectId === project.id &&
              !task.trashed
          )
          .map((task) => toTaskView(task, requestedDetail)),
      }));
    });

    return buildTextResponse(`Found ${projects.length} projects`, {
      projects,
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "get-headings",
  {
    project_uuid: z.string().optional().describe("Optional UUID of a specific project"),
    include_items: z.boolean().optional().describe("Include todos under each heading"),
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of headings to return"),
  },
  async ({ project_uuid, include_items, detail, limit }) => {
    const requestedDetail = detail ?? "compact";
    const headings = await withDatabase((db) => {
      const tasks = getAllTasks(db);
      let result = tasks.filter((task) => task.type === "heading" && !task.trashed);

      if (project_uuid) {
        result = result.filter((task) => task.projectId === project_uuid);
      }

      result = applyLimit(result, limit);

      if (!include_items) {
        return result.map((heading) => toTaskView(heading, requestedDetail));
      }

      return result.map((heading) => ({
        ...toTaskView(heading, requestedDetail),
        items: tasks
          .filter(
            (task) =>
              task.type === "to-do" &&
              task.headingId === heading.id &&
              !task.trashed
          )
          .map((task) => toTaskView(task, requestedDetail)),
      }));
    });

    return buildTextResponse(`Found ${headings.length} headings`, {
      headings,
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "suggest-headings",
  {
    project_uuid: z
      .string()
      .optional()
      .describe("Optional project UUID to inspect existing headings first"),
    project_title: z
      .string()
      .optional()
      .describe("Project title if project_uuid is not available"),
    goal: z
      .string()
      .optional()
      .describe("Short description of what the project is trying to achieve"),
    work_type: z
      .string()
      .optional()
      .describe("Optional category like design, software, content, workshop, personal"),
    preferred_count: z
      .number()
      .int()
      .min(3)
      .max(8)
      .optional()
      .describe("Preferred number of headings to suggest"),
  },
  async ({ project_uuid, project_title, goal, work_type, preferred_count }) => {
    const data = await withDatabase((db) => {
      const tasks = getAllTasks(db);
      const project = project_uuid
        ? tasks.find((task) => task.type === "project" && task.id === project_uuid)
        : undefined;
      const existingHeadings = project_uuid
        ? tasks
            .filter(
              (task) =>
                task.type === "heading" &&
                task.projectId === project_uuid &&
                !task.trashed
            )
            .map((task) => task.title)
        : [];

      return {
        projectTitle: project?.title ?? project_title ?? "",
        existingHeadings,
      };
    }).catch(() => ({
      projectTitle: project_title ?? "",
      existingHeadings: [] as string[],
    }));

    const baseSuggestions = inferHeadingTemplate({
      projectTitle: data.projectTitle,
      goal,
      workType: work_type,
    });
    const suggestedHeadings = uniqueHeadingNames(
      preferred_count ? baseSuggestions.slice(0, preferred_count) : baseSuggestions
    );
    const existingNormalized = new Set(
      data.existingHeadings.map((heading) => normalizeHeadingName(heading))
    );
    const missingHeadings = suggestedHeadings.filter(
      (heading) => !existingNormalized.has(normalizeHeadingName(heading))
    );

    const isExistingProject = Boolean(project_uuid);

    return buildTextResponse("Suggested heading structure for the project", {
      projectUuid: project_uuid ?? null,
      projectTitle: data.projectTitle || project_title || null,
      goal: goal ?? null,
      workType: work_type ?? null,
      existingHeadings: data.existingHeadings,
      suggestedHeadings,
      missingHeadings,
      creationMode: isExistingProject ? "existing-project" : "new-project",
      requiresManualCreation: isExistingProject && missingHeadings.length > 0,
      preferredCreationTool: isExistingProject ? null : "create-project-with-headings",
      userInstruction: isExistingProject
        ? (missingHeadings.length === 0
            ? "The existing project already has the suggested heading structure. You can continue creating or moving tasks into those headings."
            : buildHeadingCreationPrompt({
                projectTitle: data.projectTitle || project_title,
                suggestedHeadings,
                missingHeadings,
              }))
        : buildNewProjectStructurePrompt({
            projectTitle: data.projectTitle || project_title,
            suggestedHeadings,
          }),
      followUpInstruction: isExistingProject
        ? "If headings are missing in an existing project, ask the user to create them manually, then call get-headings or validate-headings before creating or moving tasks into them."
        : "For a new project, prefer create-project-with-headings or the JSON tool to create the project, headings, and optional to-dos in one operation.",
    });
  }
);

server.tool(
  "validate-headings",
  {
    project_uuid: z.string().describe("UUID of the project to inspect"),
    expected_headings: z
      .array(z.string())
      .min(1)
      .describe("Heading names that should already exist in the project"),
  },
  async ({ project_uuid, expected_headings }) => {
    const result = await withDatabase((db) => {
      const tasks = getAllTasks(db);
      const project = tasks.find(
        (task) => task.type === "project" && task.id === project_uuid && !task.trashed
      );
      const existingHeadings = tasks
        .filter(
          (task) =>
            task.type === "heading" &&
            task.projectId === project_uuid &&
            !task.trashed
        )
        .map((task) => task.title);

      return {
        projectTitle: project?.title ?? null,
        existingHeadings,
      };
    });

    const existingByNormalized = new Map(
      result.existingHeadings.map((heading) => [normalizeHeadingName(heading), heading])
    );
    const expected = uniqueHeadingNames(expected_headings);
    const presentHeadings = expected
      .filter((heading) => existingByNormalized.has(normalizeHeadingName(heading)))
      .map((heading) => existingByNormalized.get(normalizeHeadingName(heading)) ?? heading);
    const missingHeadings = expected.filter(
      (heading) => !existingByNormalized.has(normalizeHeadingName(heading))
    );

    return buildTextResponse("Validated project headings", {
      projectUuid: project_uuid,
      projectTitle: result.projectTitle,
      expectedHeadings: expected,
      existingHeadings: result.existingHeadings,
      presentHeadings,
      missingHeadings,
      isReady: missingHeadings.length === 0,
      userInstruction:
        missingHeadings.length === 0
          ? "All required headings exist. You can continue creating or moving tasks into those headings."
          : buildHeadingCreationPrompt({
              projectTitle: result.projectTitle ?? undefined,
              suggestedHeadings: expected,
              missingHeadings,
            }),
    });
  }
);

server.tool(
  "get-todos",
  {
    project_uuid: z.string().optional().describe("Optional UUID of a specific project"),
    include_items: z.boolean().optional().describe("Include checklist items"),
    list: z.string().optional().describe("Built-in list name like Inbox, Today, Anytime"),
    area: z.string().optional().describe("Optional area UUID or title filter"),
    status: z.string().optional().describe("Optional status filter"),
    query: z.string().optional().describe("Optional title/notes search"),
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of todos to return"),
  },
  async ({ project_uuid, include_items, list, area, status, query, detail, limit }) => {
    const requestedDetail = detail ?? "compact";
    const todos = await withDatabase((db) => {
      const tasks = getAllTasks(db);
      let result = tasks.filter((task) => task.type === "to-do" && !task.trashed);

      if (project_uuid) {
        result = result.filter((task) => task.projectId === project_uuid);
      }

      if (list) {
        const normalized = list.toLowerCase();
        if (normalized === "inbox") result = getInboxTodos(tasks);
        if (normalized === "today") result = getTodayTodos(tasks);
        if (normalized === "upcoming") result = getUpcomingTodos(tasks);
        if (normalized === "anytime") result = getAnytimeTodos(tasks);
        if (normalized === "someday") result = getSomedayTodos(tasks);
        if (normalized === "logbook") result = getLogbookTodos(tasks);
        if (normalized === "trash") result = getTrashItems(tasks).filter((task) => task.type === "to-do");
      }

      if (area) {
        const lower = area.toLowerCase();
        result = result.filter(
          (task) =>
            task.areaId?.toLowerCase() === lower ||
            task.areaTitle?.toLowerCase() === lower
        );
      }

      if (status) {
        result = result.filter((task) => task.status === status.toLowerCase());
      }

      if (query) {
        result = result.filter((task) => matchesQuery(task, query));
      }

      result = applyLimit(result, limit);
      return result.map((task) =>
        toTaskView(task, requestedDetail, {
          includeChecklist: include_items !== false,
        })
      );
    });

    return buildTextResponse(`Found ${todos.length} todos`, {
      todos,
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "get-inbox",
  {
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of todos to return"),
  },
  async ({ detail, limit }) => {
    const requestedDetail = detail ?? "compact";
    const todos = await withDatabase((db) =>
      applyLimit(getInboxTodos(getAllTasks(db)), limit).map((task) =>
        toTaskView(task, requestedDetail)
      )
    );
    return buildTextResponse(`Found ${todos.length} inbox todos`, {
      todos,
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "get-today",
  {
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of todos to return"),
  },
  async ({ detail, limit }) => {
    const requestedDetail = detail ?? "compact";
    const todos = await withDatabase((db) =>
      applyLimit(getTodayTodos(getAllTasks(db)), limit).map((task) =>
        toTaskView(task, requestedDetail)
      )
    );
    return buildTextResponse(`Found ${todos.length} today todos`, {
      todos,
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "get-upcoming",
  {
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of todos to return"),
  },
  async ({ detail, limit }) => {
    const requestedDetail = detail ?? "compact";
    const todos = await withDatabase((db) =>
      applyLimit(getUpcomingTodos(getAllTasks(db)), limit).map((task) =>
        toTaskView(task, requestedDetail)
      )
    );
    return buildTextResponse(`Found ${todos.length} upcoming todos`, {
      todos,
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "get-anytime",
  {
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of todos to return"),
  },
  async ({ detail, limit }) => {
    const requestedDetail = detail ?? "compact";
    const todos = await withDatabase((db) =>
      applyLimit(getAnytimeTodos(getAllTasks(db)), limit).map((task) =>
        toTaskView(task, requestedDetail)
      )
    );
    return buildTextResponse(`Found ${todos.length} anytime todos`, {
      todos,
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "get-someday",
  {
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of todos to return"),
  },
  async ({ detail, limit }) => {
    const requestedDetail = detail ?? "compact";
    const todos = await withDatabase((db) =>
      applyLimit(getSomedayTodos(getAllTasks(db)), limit).map((task) =>
        toTaskView(task, requestedDetail)
      )
    );
    return buildTextResponse(`Found ${todos.length} someday todos`, {
      todos,
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "get-logbook",
  {
    period: z.string().optional().describe("Time period to look back, e.g. 7d or 1w"),
    limit: z.number().int().positive().optional().describe("Maximum number of entries"),
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
  },
  async ({ period, limit, detail }) => {
    const requestedDetail = detail ?? "compact";
    let todos = await withDatabase((db) => getLogbookTodos(getAllTasks(db)));

    if (period) {
      const since = parseRelativePeriod(period);
      todos = todos.filter(
        (todo) => todo.stopDate && new Date(todo.stopDate) >= since
      );
    }

    todos = applyLimit(todos, limit);

    return buildTextResponse(`Found ${todos.length} logbook items`, {
      todos: todos.map((todo) => toTaskView(todo, requestedDetail)),
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "get-trash",
  {
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of items to return"),
  },
  async ({ detail, limit }) => {
    const requestedDetail = detail ?? "compact";
    const items = await withDatabase((db) =>
      applyLimit(getTrashItems(getAllTasks(db)), limit).map((item) =>
        toTaskView(item, requestedDetail)
      )
    );
    return buildTextResponse(`Found ${items.length} trashed items`, {
      items,
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "get-tagged-items",
  {
    tag: z.string().describe("Tag title to filter by"),
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of items to return"),
  },
  async ({ tag, detail, limit }) => {
    const requestedDetail = detail ?? "compact";
    const items = await withDatabase((db) =>
      applyLimit(
        getAllTasks(db).filter(
          (task) => !task.trashed && task.tags.includes(tag)
        ),
        limit
      ).map((task) => toTaskView(task, requestedDetail))
    );
    return buildTextResponse(`Found ${items.length} items tagged "${tag}"`, {
      items,
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "get-recent",
  {
    period: z.string().describe("Time period, e.g. 3d, 1w, 2m, 1y"),
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of items to return"),
  },
  async ({ period, detail, limit }) => {
    const requestedDetail = detail ?? "compact";
    const since = parseRelativePeriod(period);
    const items = await withDatabase((db) =>
      applyLimit(
        getAllTasks(db).filter(
          (task) => task.created && new Date(task.created) >= since && !task.trashed
        ),
        limit
      ).map((task) => toTaskView(task, requestedDetail))
    );
    return buildTextResponse(`Found ${items.length} recently created items`, {
      items,
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "search-todos",
  {
    query: z.string().describe("Search term"),
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of todos to return"),
  },
  async ({ query, detail, limit }) => {
    const requestedDetail = detail ?? "compact";
    const lower = query.toLowerCase();
    const todos = await withDatabase((db) =>
      applyLimit(
        getAllTasks(db).filter(
          (task) => task.type === "to-do" && !task.trashed && matchesQuery(task, lower)
        ),
        limit
      ).map((task) => toTaskView(task, requestedDetail))
    );
    return buildTextResponse(`Found ${todos.length} matching todos`, {
      todos,
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "search-items",
  {
    query: z.string().describe("Search term"),
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of items to return"),
  },
  async ({ query, detail, limit }) => {
    const requestedDetail = detail ?? "compact";
    const lower = query.toLowerCase();
    const results = await withDatabase((db) => {
      const tasks = getAllTasks(db).filter((task) => !task.trashed);
      const areas = getAreas(db, tasks);
      const tags = getTags(db);

      return applyLimit(
        [
          ...tasks.filter((task) => matchesQuery(task, lower)).map((task) => toTaskView(task, requestedDetail)),
          ...areas.filter((area) => matchesQuery(area, lower)).map((area) => toCompactArea(area)),
          ...tags.filter((tag) => matchesQuery(tag, lower)).map((tag) => toCompactTag(tag)),
        ],
        limit
      );
    });

    return buildTextResponse(`Found ${results.length} matching items`, {
      results,
      detail: requestedDetail,
      limit: limit ?? null,
    });
  }
);

server.tool(
  "search-advanced",
  {
    status: z.string().optional().describe("incomplete, completed, or canceled"),
    start_date: z.string().optional().describe("Start date in YYYY-MM-DD"),
    deadline: z.string().optional().describe("Deadline in YYYY-MM-DD"),
    tag: z.string().optional().describe("Tag title"),
    area: z.string().optional().describe("Area UUID or title"),
    type: z.string().optional().describe("to-do, project, or heading"),
    last: z.string().optional().describe("Created within period like 3d or 1w"),
    detail: z.enum(["compact", "full"]).optional().describe("Response detail level. Defaults to compact."),
    limit: z.number().int().positive().optional().describe("Maximum number of items to return"),
  },
  async (params) => {
    const requestedDetail = params.detail ?? "compact";
    const results = await withDatabase((db) => {
      let tasks = getAllTasks(db).filter((task) => !task.trashed);

      if (params.status) {
        tasks = tasks.filter((task) => task.status === params.status?.toLowerCase());
      }

      if (params.start_date) {
        tasks = tasks.filter((task) => task.startDate === params.start_date);
      }

      if (params.deadline) {
        tasks = tasks.filter((task) => task.deadline === params.deadline);
      }

      if (params.tag) {
        tasks = tasks.filter((task) => task.tags.includes(params.tag!));
      }

      if (params.area) {
        const lower = params.area.toLowerCase();
        tasks = tasks.filter(
          (task) =>
            task.areaId?.toLowerCase() === lower ||
            task.areaTitle?.toLowerCase() === lower
        );
      }

      if (params.type) {
        tasks = tasks.filter((task) => task.type === params.type);
      }

      if (params.last) {
        const since = parseRelativePeriod(params.last);
        tasks = tasks.filter(
          (task) => task.created && new Date(task.created) >= since
        );
      }

      return applyLimit(tasks, params.limit).map((task) =>
        toTaskView(task, requestedDetail)
      );
    });

    return buildTextResponse(`Found ${results.length} matching items`, {
      results,
      detail: requestedDetail,
      limit: params.limit ?? null,
    });
  }
);

server.tool(
  "get-project-structure",
  {
    project_uuid: z.string().describe("UUID of the project to inspect"),
  },
  async ({ project_uuid }) => {
    const structure = await withDatabase((db) =>
      buildProjectStructure(getAllTasks(db), project_uuid).compact
    );

    return buildTextResponse(`Read project structure for ${structure.project.title}`, structure);
  }
);

server.tool(
  "suggest-task-placement",
  {
    project_uuid: z.string().describe("UUID of the project whose existing headings should be reused"),
    task_titles: z.array(z.string()).min(1).describe("Task titles to classify into the project's existing headings"),
  },
  async ({ project_uuid, task_titles }) => {
    const placement = await withDatabase((db) => {
      const structure = buildProjectStructure(getAllTasks(db), project_uuid);
      return suggestTaskPlacement({
        projectTitle: structure.project.title,
        headings: structure.headings,
        todos: structure.todos,
        taskTitles: task_titles,
      });
    });

    return buildTextResponse(
      `Suggested placement for ${placement.summary.totalTasks} tasks in ${placement.projectTitle}`,
      placement
    );
  }
);

server.tool(
  "summarize-project",
  {
    project_uuid: z.string().describe("UUID of the project to summarize"),
  },
  async ({ project_uuid }) => {
    const summary = await withDatabase((db) =>
      summarizeProject(getAllTasks(db), project_uuid)
    );

    return buildTextResponse(`Summarized project ${summary.project.title}`, summary);
  }
);

server.tool(
  "version",
  {},
  async () => {
    const [appVersion, databaseVersion, databasePath] = await Promise.all([
      runAppleScript(`tell application "${THINGS_APP_SCRIPT_TARGET}" to return version`).catch(
        () => ""
      ),
      withDatabase((db) => getDatabaseVersion(db)).catch(() => ""),
      findDatabasePath().catch(() => ""),
    ]);

    return buildTextResponse("Retrieved Things version information", {
      application: THINGS_APP_NAME,
      appVersion,
      databaseVersion,
      databasePath,
    });
  }
);

server.tool(
  "show-quick-entry",
  {
    withAutofill: z.boolean().optional().describe("Open quick entry with autofill"),
  },
  async ({ withAutofill }) => {
    const appleScriptStatus = await getAppleScriptOperationalStatus();
    if (!appleScriptStatus.operational) {
      return buildTextResponse("Things quick entry unavailable", {
        success: false,
        available: appleScriptStatus.available,
        operational: appleScriptStatus.operational,
        error:
          appleScriptStatus.operationalError ?? appleScriptStatus.availabilityError,
      });
    }

    const script = withAutofill
      ? `tell application "${THINGS_APP_SCRIPT_TARGET}" to show quick entry panel with autofill`
      : `tell application "${THINGS_APP_SCRIPT_TARGET}" to show quick entry panel`;
    const result = await tryAppleScript(script);
    return buildTextResponse(
      result.ok ? "Opened Things quick entry" : "Things quick entry unavailable",
      result.ok ? { success: true } : { success: false, error: result.error }
    );
  }
);

server.tool(
  "log-completed",
  {
    ids: z
      .array(
        z.string().regex(THINGS_ID_PATTERN, "Invalid Things to-do ID")
      )
      .min(1)
      .max(500)
      .describe("IDs of todos to move to Logbook"),
  },
  async ({ ids }) => {
    const appleScriptStatus = await getAppleScriptOperationalStatus();
    if (!appleScriptStatus.operational) {
      return buildTextResponse("Unable to log completed todos", {
        success: false,
        ids,
        available: appleScriptStatus.available,
        operational: appleScriptStatus.operational,
        error:
          appleScriptStatus.operationalError ?? appleScriptStatus.availabilityError,
      });
    }

    // IDs are passed as osascript arguments (on run argv), never spliced into
    // the script source, so they cannot inject AppleScript.
    const script = buildLogCompletedScript(THINGS_APP_SCRIPT_TARGET);
    const result = await tryAppleScript(script, ids);
    return buildTextResponse(
      result.ok ? "Logged completed todos" : "Unable to log completed todos",
      result.ok ? { success: true, ids } : { success: false, ids, error: result.error }
    );
  }
);

server.tool("empty-trash", {}, async () => {
  const appleScriptStatus = await getAppleScriptOperationalStatus();
  if (!appleScriptStatus.operational) {
    return buildTextResponse("Unable to empty Things trash", {
      success: false,
      available: appleScriptStatus.available,
      operational: appleScriptStatus.operational,
      error:
        appleScriptStatus.operationalError ?? appleScriptStatus.availabilityError,
    });
  }

  const result = await tryAppleScript(
    `tell application "${THINGS_APP_SCRIPT_TARGET}" to empty trash`
  );
  return buildTextResponse(
    result.ok ? "Emptied Things trash" : "Unable to empty Things trash",
    result.ok ? { success: true } : { success: false, error: result.error }
  );
});

server.tool(
  "add-todo",
  {
    title: z.string().optional().describe("The title of the todo"),
    titles: z.string().optional().describe("Multiple todo titles separated by newlines"),
    notes: z.string().optional().describe("Notes for the todo"),
    when: z.string().optional().describe("today, tomorrow, anytime, someday, YYYY-MM-DD or YYYY-MM-DD@HH:MM"),
    deadline: z.string().optional().describe("Deadline date"),
    tags: z.array(z.string()).optional().describe("Tag names"),
    "checklist-items": z.array(z.string()).optional().describe("Checklist items"),
    "use-clipboard": z
      .enum(["replace-title", "replace-notes", "replace-checklist-items"])
      .optional(),
    "list-id": z.string().optional(),
    list: z.string().optional(),
    "heading-id": z.string().optional(),
    heading: z.string().optional(),
    completed: z.boolean().optional(),
    canceled: z.boolean().optional(),
    "show-quick-entry": z.boolean().optional(),
    reveal: z.boolean().optional(),
    "creation-date": z.string().optional(),
    "completion-date": z.string().optional(),
  },
  async (params) => {
    const url = await openThingsURL(
      "add",
      buildURLParams(
        params,
        new Set(["checklist-items"])
      )
    );
    return buildTextResponse("Created todo in Things", { url });
  }
);

server.tool(
  "create-project-with-headings",
  {
    title: z.string().describe("Title of the new project to create in Things"),
    goal: z
      .string()
      .optional()
      .describe("Short description of what the project is trying to achieve"),
    work_type: z
      .string()
      .optional()
      .describe("Optional category like design, software, content, workshop, personal"),
    methodology: z
      .string()
      .optional()
      .describe("Optional methodology or framework to reflect in the heading structure"),
    notes: z.string().optional().describe("Notes for the project"),
    when: z.string().optional().describe("today, tomorrow, anytime, someday, YYYY-MM-DD or YYYY-MM-DD@HH:MM"),
    deadline: z.string().optional().describe("Deadline date for the project"),
    tags: z.array(z.string()).optional().describe("Tag names to apply to the project"),
    "area-id": z.string().optional().describe("Area UUID to place the project into"),
    area: z.string().optional().describe("Area title to place the project into"),
    headings: z.array(z.string()).min(1).optional().describe("Explicit headings to create. If omitted, headings are inferred."),
    todos: z.array(z.string()).optional().describe("Top-level to-dos to create in the project after the headings"),
    todos_by_heading: z
      .record(z.array(z.string()))
      .optional()
      .describe("Map of heading title to to-do titles that should be created under that heading"),
    reveal: z.boolean().optional().describe("Reveal the newly created project in Things"),
  },
  async ({
    title,
    goal,
    work_type,
    methodology,
    notes,
    when,
    deadline,
    tags,
    area,
    "area-id": areaId,
    headings,
    todos,
    todos_by_heading,
    reveal,
  }) => {
    const inferredHeadings = uniqueHeadingNames(
      headings?.length
        ? headings
        : inferHeadingTemplate({
            projectTitle: `${title} ${methodology ?? ""}`.trim(),
            goal,
            workType: work_type,
          })
    );

    const payload = buildStructuredProjectPayload({
      title,
      notes,
      when,
      deadline,
      tags,
      area,
      areaId,
      headings: inferredHeadings,
      todosByHeading: todos_by_heading,
      todos,
    });
    const data = JSON.stringify(payload);
    const enriched = await enrichWriteParams("json", {
      data,
      reveal,
    });
    const url = await openThingsURL("json", buildURLParams(enriched));

    return buildTextResponse(`Created structured project "${title}" with headings`, {
      title,
      goal: goal ?? null,
      workType: work_type ?? null,
      methodology: methodology ?? null,
      headings: inferredHeadings,
      todosByHeading: todos_by_heading ?? {},
      todos: todos ?? [],
      payload,
      url,
      guidance:
        "Use this tool for brand-new projects that need headings. For existing projects, inspect headings first and ask the user to create missing headings manually.",
    });
  }
);

server.tool(
  "add-project",
  {
    title: z.string().describe("Simple project title. This command creates a project only and does not create headings."),
    notes: z.string().optional(),
    when: z.string().optional(),
    deadline: z.string().optional(),
    tags: z.array(z.string()).optional(),
    "area-id": z.string().optional(),
    area: z.string().optional(),
    "to-dos": z.array(z.string()).optional().describe("Optional simple to-dos to add to the project. If headings are needed, prefer create-project-with-headings or json."),
    completed: z.boolean().optional(),
    canceled: z.boolean().optional(),
    reveal: z.boolean().optional(),
    "creation-date": z.string().optional(),
    "completion-date": z.string().optional(),
  },
  async (params) => {
    const url = await openThingsURL(
      "add-project",
      buildURLParams(params, new Set(["to-dos"]))
    );
    return buildTextResponse(`Created simple project "${params.title}" without headings`, {
      url,
      guidance:
        "If this project needs headings, use create-project-with-headings or the json tool when creating a brand-new project.",
    });
  }
);

server.tool(
  "update",
  {
    id: z.string(),
    "auth-token": z.string().optional(),
    title: z.string().optional(),
    notes: z.string().optional(),
    "prepend-notes": z.string().optional(),
    "append-notes": z.string().optional(),
    when: z.string().optional(),
    deadline: z.string().optional(),
    tags: z.array(z.string()).optional(),
    "add-tags": z.array(z.string()).optional(),
    "checklist-items": z.array(z.string()).optional(),
    "prepend-checklist-items": z.array(z.string()).optional(),
    "append-checklist-items": z.array(z.string()).optional(),
    "list-id": z.string().optional(),
    list: z.string().optional(),
    "heading-id": z.string().optional(),
    heading: z.string().optional(),
    completed: z.boolean().optional(),
    canceled: z.boolean().optional(),
    reveal: z.boolean().optional(),
    duplicate: z.boolean().optional(),
    "creation-date": z.string().optional(),
    "completion-date": z.string().optional(),
  },
  async (params) => {
    const enriched = await enrichWriteParams("update", { ...params });
    const url = await openThingsURL(
      "update",
      buildURLParams(
        enriched,
        new Set([
          "checklist-items",
          "prepend-checklist-items",
          "append-checklist-items",
        ])
      )
    );
    return buildTextResponse("Updated todo in Things", { id: params.id, url });
  }
);

server.tool(
  "update-project",
  {
    id: z.string(),
    "auth-token": z.string().optional(),
    title: z.string().optional(),
    notes: z.string().optional(),
    "prepend-notes": z.string().optional(),
    "append-notes": z.string().optional(),
    when: z.string().optional(),
    deadline: z.string().optional(),
    tags: z.array(z.string()).optional(),
    "add-tags": z.array(z.string()).optional(),
    "area-id": z.string().optional(),
    area: z.string().optional(),
    completed: z.boolean().optional(),
    canceled: z.boolean().optional(),
    reveal: z.boolean().optional(),
    duplicate: z.boolean().optional(),
    "creation-date": z.string().optional(),
    "completion-date": z.string().optional(),
  },
  async (params) => {
    const enriched = await enrichWriteParams("update-project", { ...params });
    const url = await openThingsURL("update-project", buildURLParams(enriched));
    return buildTextResponse("Updated project in Things", { id: params.id, url });
  }
);

server.tool(
  "show",
  {
    id: z.string().optional(),
    query: z.string().optional(),
    filter: z.array(z.string()).optional(),
  },
  async (params) => {
    const url = await openThingsURL("show", buildURLParams(params));
    return buildTextResponse("Opened item in Things", { url });
  }
);

server.tool(
  "show-item",
  {
    id: z.string(),
    query: z.string().optional(),
    filter_tags: z.array(z.string()).optional(),
  },
  async ({ id, query, filter_tags }) => {
    const url = await openThingsURL(
      "show",
      buildURLParams({ id, query, filter: filter_tags })
    );
    return buildTextResponse("Opened item in Things", { id, url });
  }
);

server.tool(
  "search",
  {
    query: z.string().optional(),
  },
  async ({ query }) => {
    const url = await openThingsURL("search", buildURLParams({ query }));
    return buildTextResponse("Opened Things search", { query: query ?? "", url });
  }
);

server.tool(
  "json",
  {
    "auth-token": z.string().optional(),
    data: z.string().describe("Raw Things JSON payload. Prefer this tool for creating a brand-new project with headings and nested to-dos in one operation."),
    reveal: z.boolean().optional().describe("Reveal the first created item in Things after processing the JSON payload"),
  },
  async (params) => {
    const enriched = await enrichWriteParams("json", { ...params });
    const url = await openThingsURL("json", buildURLParams(enriched));
    return buildTextResponse("Processed JSON payload in Things", {
      url,
      guidance:
        "Use this tool for structured creation flows, especially brand-new projects that need headings. Do not rely on it to add new headings to an existing project unless the payload is creating the project itself.",
    });
  }
);

server.tool(
  "update-todo",
  {
    id: z.string(),
    "auth-token": z.string().optional(),
    title: z.string().optional(),
    notes: z.string().optional(),
    when: z.string().optional(),
    deadline: z.string().optional(),
    tags: z.array(z.string()).optional(),
    checklist_items: z.array(z.string()).optional(),
    list_id: z.string().optional(),
    list: z.string().optional(),
    heading_id: z.string().optional(),
    heading: z.string().optional(),
    completed: z.boolean().optional(),
    canceled: z.boolean().optional(),
  },
  async (params) => {
    const url = await openThingsURL(
      "update",
      buildURLParams(
        await enrichWriteParams("update", {
          id: params.id,
          "auth-token": params["auth-token"],
          title: params.title,
          notes: params.notes,
          when: params.when,
          deadline: params.deadline,
          tags: params.tags,
          "checklist-items": params.checklist_items,
          "list-id": params.list_id,
          list: params.list,
          "heading-id": params.heading_id,
          heading: params.heading,
          completed: params.completed,
          canceled: params.canceled,
        }),
        new Set(["checklist-items"])
      )
    );
    return buildTextResponse("Updated todo in Things", { id: params.id, url });
  }
);

if (transportMode === "http" && httpRuntime && httpAudit) {
  const config = httpRuntime;
  const httpServer = createHttpServer({
    config,
    audit: httpAudit,
    cfVerify: config.cfAccess ? createCfVerifier(config.cfAccess) : null,
    handleMcp: async (req, res, body) => {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
      res.on("close", () => { transport.close(); });
    },
  });

  httpServer.listen(httpPort, httpHost, () => {
    process.stderr.write(
      `SupaThings MCP listening on http://${httpHost}:${httpPort} (auth: bearer${config.cfAccess ? " + cloudflare-access" : ""}, audit log: ${httpAudit?.path})\n`
    );
  });

  const shutdown = () => httpServer.close(() => process.exit(0));
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
} else {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
