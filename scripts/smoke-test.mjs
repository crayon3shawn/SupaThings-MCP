#!/usr/bin/env node

import os from "os";
import path from "path";
import { access, readdir } from "fs/promises";
import { execFile } from "child_process";
import { promisify } from "util";
import { DatabaseSync } from "node:sqlite";

const execFileAsync = promisify(execFile);
const THINGS_APP_NAME = "Things3";
const THINGS_APP_PATH = "/Applications/Things3.app";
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

async function run(command, args) {
  const { stdout } = await execFileAsync(command, args);
  return stdout.trim();
}

async function findDatabasePath() {
  if (process.env.THINGSDB) return process.env.THINGSDB;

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
    } catch {}
  }

  throw new Error(
    "Things database not found. Open Things 3 once first, or set THINGSDB."
  );
}

function pass(label, detail = "") {
  console.log(`PASS ${label}${detail ? `: ${detail}` : ""}`);
}

function fail(label, error) {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`FAIL ${label}: ${detail}`);
}

async function checkThingsInstalled() {
  for (const candidate of [THINGS_APP_PATH, THINGS_APP_NAME, "Things"]) {
    try {
      await run("open", ["-Ra", candidate]);
      pass("Things app installed", candidate);
      return;
    } catch {}
  }

  throw new Error("Unable to find Things 3 in /Applications or by app name.");
}

async function checkThingsVersion() {
  try {
    const version = await run("osascript", [
      "-e",
      `tell application "${THINGS_APP_PATH}" to return version`,
    ]);
    pass("AppleScript app version", version || "(empty)");
  } catch (error) {
    fail("AppleScript app version", error);
  }
}

async function checkAppleScriptActions() {
  const checks = [
    {
      label: "AppleScript quick entry probe",
      args: [
        "-e",
        `tell application "${THINGS_APP_PATH}" to show quick entry panel`,
      ],
    },
    {
      label: "AppleScript lists probe",
      args: ["-e", `tell application "${THINGS_APP_PATH}" to return count of lists`],
    },
  ];

  for (const check of checks) {
    try {
      await run("osascript", check.args);
      pass(check.label, "ok");
    } catch (error) {
      fail(check.label, error);
    }
  }
}

async function main() {
  let failures = 0;

  try {
    await checkThingsInstalled();
  } catch (error) {
    fail("Things app installed", error);
    process.exit(1);
  }

  await checkThingsVersion();
  await checkAppleScriptActions();

  let databasePath;
  try {
    databasePath = await findDatabasePath();
    pass("Database discovery", databasePath);
  } catch (error) {
    fail("Database discovery", error);
    process.exit(1);
  }

  let db;
  try {
    db = new DatabaseSync(databasePath, { readOnly: true });
    db.exec("PRAGMA query_only = ON");
    pass("SQLite open", "read-only");
  } catch (error) {
    fail("SQLite open", error);
    process.exit(1);
  }

  const checks = [
    {
      label: "Task counts by type",
      run() {
        const rows = db
          .prepare(
            `
            SELECT type, COUNT(*) AS count
            FROM TMTask
            WHERE rt1_recurrenceRule IS NULL
            GROUP BY type
            ORDER BY type
            `
          )
          .all();
        return JSON.stringify(rows);
      },
    },
    {
      label: "Heading samples",
      run() {
        const rows = db
          .prepare(
            `
            SELECT
              H.uuid,
              H.title,
              P.uuid AS project_uuid,
              P.title AS project_title
            FROM TMTask AS H
            LEFT JOIN TMTask AS P ON H.project = P.uuid
            WHERE H.type = 2
            ORDER BY H."index"
            LIMIT 5
            `
          )
          .all();
        return rows.length
          ? JSON.stringify(rows)
          : "No headings found in this database";
      },
    },
    {
      label: "Todo under heading samples",
      run() {
        const rows = db
          .prepare(
            `
            SELECT
              T.uuid,
              T.title,
              H.title AS heading_title,
              P.title AS project_title
            FROM TMTask AS T
            LEFT JOIN TMTask AS H ON T.heading = H.uuid
            LEFT JOIN TMTask AS P ON H.project = P.uuid
            WHERE T.type = 0 AND T.heading IS NOT NULL
            ORDER BY T."index"
            LIMIT 5
            `
          )
          .all();
        return rows.length
          ? JSON.stringify(rows)
          : "No heading-linked todos found";
      },
    },
    {
      label: "Checklist items sample",
      run() {
        const rows = db
          .prepare(
            `
            SELECT task, title, status
            FROM TMChecklistItem
            ORDER BY "index"
            LIMIT 5
            `
          )
          .all();
        return rows.length
          ? JSON.stringify(rows)
          : "No checklist items found";
      },
    },
    {
      label: "URL auth token available",
      run() {
        const row = db
          .prepare(
            `
            SELECT uriSchemeAuthenticationToken AS token
            FROM TMSettings
            WHERE uuid = ?
            `
          )
          .get(SETTINGS_UUID);
        return row?.token ? "present" : "missing";
      },
    },
    {
      label: "Today query shape",
      run() {
        const today = new Date().toISOString().slice(0, 10);
        const rows = db
          .prepare(
            `
            SELECT uuid, title, todayIndex, start, startDate, deadline
            FROM TMTask
            WHERE type = 0 AND trashed = 0
            ORDER BY todayIndex, "index"
            LIMIT 10
            `
          )
          .all();
        return `${today} ${JSON.stringify(rows)}`;
      },
    },
  ];

  for (const check of checks) {
    try {
      pass(check.label, check.run());
    } catch (error) {
      failures += 1;
      fail(check.label, error);
    }
  }

  try {
    db.close();
  } catch {}

  if (failures > 0) {
    console.error(`\nSmoke test finished with ${failures} failure(s).`);
    process.exit(1);
  }

  console.log("\nSmoke test finished without structural failures.");
}

main().catch((error) => {
  fail("Unexpected error", error);
  process.exit(1);
});
