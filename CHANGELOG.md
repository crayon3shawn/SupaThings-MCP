# Changelog

All notable changes to **SupaThings MCP** will be documented in this file.

The format is loosely based on Keep a Changelog and grouped by release themes.

## [Unreleased]

### Security
- HTTP mode hardening for remote (cloudflared) use: required `THINGS_MCP_TOKEN` bearer auth (constant-time), optional Cloudflare Access JWT verification (`CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD`, via `jose`), Host header allowlist (`THINGS_MCP_ALLOWED_HOSTS`), explicit tool tier allowlist (`THINGS_MCP_ENABLE_TOOLS`), `auth-token` masking in tool output/errors, JSON Lines audit log (`THINGS_MCP_AUDIT_LOG`), write rate limit, body size limit (413), and request timeouts.
- HTTP mode now rejects `add-todo` `use-clipboard`/`titles` and `add-project` `to-dos`.
- Fixed AppleScript injection in `log-completed`: to-do IDs are now validated (`THINGS_ID_PATTERN`) and passed to `osascript` as `on run argv` arguments instead of being interpolated into the script source.
- Things URLs are opened with `open -g <url>` as an `execFile` argument. User data is percent-encoded and the URL must match a strict `things:///` pattern; it is no longer interpolated into `do shell script`.
- Tool results mask `auth-token` in returned Things URLs in both HTTP and stdio. The URL actually opened still contains the token, so Things updates keep working. Other stdio fields (including notes) are unchanged.
- HTTP requests are serialized on the shared MCP server so overlapping calls cannot swap transports or responses.
- Non-loopback TCP clients are rejected. Binding `0.0.0.0` does not make the server reachable off-box; the tunnel must connect from this Mac to `127.0.0.1`.
- `THINGS_MCP_MAX_BODY_BYTES` rejects non-integers and values above 8 MiB, so a huge number cannot turn the limit into `Infinity`. Early 401/403/405/413 responses close the socket after the response is flushed.

### Added
- README section on remote (HTTP) deployment (launchd, cloudflared, Cloudflare Access).
- vitest suites for the HTTP security modules.

## [0.4.0] - 2026-03-16

### Added
- Added an explicit scope alignment pass across code and documentation for the public `0.4.0` release.
- Added clearer scope boundaries in README to describe what SupaThings does today and where Things platform limits still apply.
- Added client installation helpers:
  - `scripts/install-clients.sh` (Codex, Claude Code, Gemini CLI)
  - `scripts/uninstall-clients.sh`
- Added a detailed publication guide in `docs/PUBLISHING_GUIDE.md` for GitHub + npm release flow.

### Changed
- Bumped package version to `0.4.0` in `package.json`.
- Bumped MCP server runtime version metadata to `0.4.0` in `src/index.ts`.
- Updated README to reflect the real shipped scope, including:
  - currently exposed tool surface (37 tools)
  - practical workflow boundaries for existing vs new projects
  - data access model and operational constraints
- Added npm scripts for client onboarding:
  - `npm run clients:install`
  - `npm run clients:uninstall`

### Notes
- This release is focused on **release consistency and scope clarity**, so docs and runtime metadata now match the intended `0.4.0` launch.

## [0.3.0] - 2026-03-13

### Added
- Added `create-project-with-headings` for creating a brand-new Things project with:
  - inferred or explicit headings
  - optional top-level todos
  - optional todos nested under headings
- Added `suggest-headings` to infer initial project structure from title, goal, and work type.
- Added `validate-headings` to confirm whether an existing project already contains the headings needed before placing tasks.
- Added `get-project-structure` to return a lightweight structural view of a project:
  - project metadata
  - headings
  - todo counts per heading
  - tasks without heading
- Added `suggest-task-placement` to propose where new tasks belong inside an existing project's headings.
- Added `summarize-project` to provide planning-oriented project summaries with:
  - heading distribution
  - busiest heading
  - empty headings
  - overdue and upcoming tasks
  - planning signals
  - suggested next actions
- Added new domain modules to start modularizing the codebase:
  - `src/views.ts`
  - `src/headings.ts`
  - `src/project-structure.ts`
  - `src/task-placement.ts`
  - `src/project-summary.ts`

### Changed
- Reworked heading semantics to be more **Things-native** and less Jira/Kanban-like.
- Updated heading inference to prefer semantic grouping over workflow states.
  - Example: software projects now favor headings like `Alcance`, `Producto`, `Implementación`, `Integraciones`, `Validación`, `Lanzamiento`
  - instead of `Backlog`, `En progreso`, `Bloqueos`, etc.
- Optimized read tools for lower context usage in AI workflows.
- Most major read/search tools now support:
  - `detail: "compact" | "full"`
  - `limit`
- Compact responses are now the default for the main read tools.
- `buildTextResponse()` now returns concise human text without embedding the full JSON payload in `content.text`.
- Structured data is preserved in `structuredContent`, reducing duplicated token usage.
- Improved MCP smoke coverage to validate newer semantic tools.

### Improved
- Better support for the real Things workflow:
  - new projects can be created with headings automatically
  - existing projects can be inspected and validated before task placement
  - existing headings can now be reused more intelligently
- Improved project understanding for AI clients through lightweight structural and summary tools.
- Improved maintainability by separating view serialization and semantic domain logic from the main entrypoint.

### Notes
- The project is now in a much better position for public sharing and iteration.
- The next likely improvements are:
  - safer application of suggested task placement
  - further semantic refinement of heading inference
  - continued modularization of the main entrypoint
  - README and publishing polish
