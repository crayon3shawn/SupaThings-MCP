import { appendFileSync, chmodSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { maskAuthToken } from "./redact.js";

export type AuditEvent = { event: string; [key: string]: unknown };
export type AuditLogger = { log(event: AuditEvent): void; readonly path: string };

export function defaultAuditLogPath(): string {
  return path.join(os.homedir(), "Library", "Logs", "SupaThings", "audit.log");
}

export function resolveAuditLogPath(raw: string | undefined): string {
  const value = raw?.trim();
  if (!value) return defaultAuditLogPath();
  if (value === "~" || value.startsWith("~/")) return path.join(os.homedir(), value.slice(1));
  return path.resolve(value);
}

/** JSON Lines audit logger. Never throws; failures go to stderr. */
export function createAuditLogger(
  filePath: string,
  onError: (message: string) => void = (m) => process.stderr.write(m)
): AuditLogger {
  let ready = false;
  let warned = false;

  const fail = (error: unknown) => {
    if (warned) return;
    warned = true; // avoid flooding stderr; first failure is enough
    onError(`audit log write failed (${filePath}): ${error instanceof Error ? error.message : String(error)}\n`);
  };

  const prepare = () => {
    mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    appendFileSync(filePath, "", { mode: 0o600 });
    chmodSync(filePath, 0o600);
    ready = true;
  };

  return {
    path: filePath,
    log(event) {
      try {
        if (!ready) prepare();
        const line = JSON.stringify({ ts: new Date().toISOString(), ...event });
        appendFileSync(filePath, `${maskAuthToken(line)}\n`, { mode: 0o600 });
        warned = false;
      } catch (error) {
        ready = false;
        fail(error);
      }
    },
  };
}

export const noopAuditLogger: AuditLogger = { path: "", log() {} };
