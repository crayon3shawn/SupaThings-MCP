# SupaThings MCP

[![npm version](https://img.shields.io/npm/v/supathings-mcp.svg)](https://www.npmjs.com/package/supathings-mcp)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](https://nodejs.org)

SupaThings MCP is a Things 3 MCP server for macOS.

It was built to solve a practical gap: AI agents can write to Things via `things:///`, but they cannot reliably understand your real project structure from URL commands alone.

SupaThings combines SQLite-based reads with official URL-scheme writes, so agents can both understand and act safely.

## Table of Contents

- [Quick Start](#quick-start)
- [What This MCP Server Does (and Why It Exists)](#what-this-mcp-server-does-and-why-it-exists)
- [Current Scope (v0.4.0)](#current-scope-v040)
- [How It Works](#how-it-works)
- [Things-Native Philosophy](#things-native-philosophy)
- [Recommended Workflows](#recommended-workflows)
- [Available Tools](#available-tools)
- [Token and Context Efficiency](#token-and-context-efficiency)
- [Requirements](#requirements)
- [Build and Smoke Tests](#build-and-smoke-tests)
- [Packaging and Release](#packaging-and-release)
- [Project Structure](#project-structure)
- [遠端（HTTP）部署](#遠端http部署)
- [Attribution](#attribution)
- [Support](#support)
- [License](#license)

## Quick Start

### 1) Run with npx (no install)

```bash
npx -y supathings-mcp
```

### 2) Global install from npm

```bash
npm install -g supathings-mcp
```

Alias also available:

```bash
things-mcp
```

### 3) Build from source

```bash
npm install
npm run build
node dist/index.js
```

### 4) MCP config example

```json
{
  "mcpServers": {
    "supathings": {
      "command": "npx",
      "args": ["-y", "supathings-mcp"]
    }
  }
}
```

### 5) Configure MCP in your client (copy/paste)

Codex:

```bash
codex mcp add supathings -- npx -y supathings-mcp
```

Claude Code:

```bash
claude mcp add --transport stdio supathings -- npx -y supathings-mcp
```

Gemini CLI:

```bash
gemini mcp add -s user supathings npx -y supathings-mcp
```

## What This MCP Server Does (and Why It Exists)

MCP servers expose tools over a standard protocol so AI clients can call them programmatically.

In Things, there are two realities:

- The `things:///` URL scheme is excellent for creating/updating/navigating items.
- URL commands alone do not expose full structural context (project hierarchy, headings, checklist relationships, planning summaries).

SupaThings was built to bridge that split.

Technical approach:

- Read path: query local Things SQLite data for structure and context.
- Write path: execute official `things:///` URL actions for safe interoperability.
- Planning path: add semantic tools for heading inference, validation, project summaries, and task placement.

Why this is useful in practice:

- Better decisions: agents can place tasks under the right heading.
- Lower token usage: compact structural answers instead of large raw dumps.
- Safer automation: writes stay on official Things-supported surfaces.
- More predictable workflows: clear split between data understanding and data mutation.

## Current Scope (v0.4.0)

Current release: `0.4.0`

Shipped scope today:

- Tool surface: `37` MCP tools
- Read model: local Things SQLite database (areas, projects, headings, todos, tags, checklist items)
- Write model: official `things:///` URL scheme
- Semantic layer: heading inference, heading validation, project structure summaries, task placement suggestions
- Optional AppleScript actions: runtime-gated

Current boundaries:

- macOS + local Things installation required
- recurring template rows are intentionally excluded from read queries
- headings are easiest to guarantee at project creation time
- adding missing headings to existing projects remains constrained by Things capabilities

## How It Works

Three-layer model:

- SQLite layer for rich reads of local Things data
- `things:///` layer for writes, updates, moves, and navigation
- AppleScript layer for optional lightweight app actions (`show-quick-entry`, `log-completed`, `empty-trash`)

This split is deliberate: read from local truth, write through supported Things APIs.

## Things-Native Philosophy

SupaThings is opinionated here: Things should be treated like Things.

Headings are modeled as semantic groupings (categories, work blocks, deliverables), not as a Jira-style workflow board by default.

That changes:

- how headings are inferred
- how project summaries are generated
- how task placement is suggested

## Recommended Workflows

### New project with headings

Use when the project does not exist yet:

1. `suggest-headings`
2. `create-project-with-headings`
3. optionally verify with `get-projects` or `get-project-structure`

### Existing project missing headings

Use when the project already exists but needs structure:

1. `get-headings` or `suggest-headings`
2. create missing headings manually in Things
3. `validate-headings`
4. create or move tasks into those headings

Why: creating headings is most reliable during brand-new project creation.

### Existing project with structure already in place

1. `get-project-structure`
2. `summarize-project`
3. `suggest-task-placement`
4. create or move tasks into the chosen headings

## Available Tools

Current exposed tools: `37`

| Category | Tools |
| --- | --- |
| Read and inspection | `app-status`, `version`, `get-areas`, `get-tags`, `get-projects`, `get-headings`, `get-project-structure`, `get-todos`, `get-inbox`, `get-today`, `get-upcoming`, `get-anytime`, `get-someday`, `get-logbook`, `get-trash`, `get-tagged-items`, `get-recent`, `search-todos`, `search-items`, `search-advanced` |
| Semantic planning | `suggest-headings`, `validate-headings`, `suggest-task-placement`, `summarize-project` |
| Write and navigation | `add-todo`, `add-project`, `create-project-with-headings`, `update`, `update-project`, `update-todo`, `show`, `show-item`, `search`, `json` |
| Optional AppleScript | `show-quick-entry`, `log-completed`, `empty-trash` |

If Apple Events are unavailable, these fail gracefully.

## Token and Context Efficiency

SupaThings is designed to reduce context burn in AI workflows.

Current efficiency features:

- concise text responses
- structured payloads without duplicating full JSON in text output
- `detail: "compact" | "full"` on major read/search tools
- `limit` on major list/search tools
- `get-project-structure` for lightweight structural inspection
- `summarize-project` for planning-focused summaries
- `suggest-task-placement` for semantic placement suggestions

## Requirements

- macOS
- Things 3 installed locally
- Node.js 22+
- npm 10+
- Apple Events permission only if you want optional AppleScript actions

## Build and Smoke Tests

```bash
npm run build
npm run smoke
npm run smoke:mcp
```

Smoke coverage includes:

- server startup over stdio
- tool listing
- Things app availability
- SQLite access
- project and heading inspection
- semantic tools (`suggest-headings`, `get-project-structure`, `suggest-task-placement`, `summarize-project`)

## Packaging and Release

### Create local tarball

```bash
npm pack
```

### Full release guide

See:

- `docs/PUBLISHING_GUIDE.md`

Quick release summary:

1. Validate build and smoke tests.
2. Commit and push to your GitHub repo.
3. Create and push an annotated tag (for example `v0.4.0`).
4. Create a GitHub release from that tag.
5. Publish to npm (`npm publish --access public`).
6. Verify `npx -y supathings-mcp` and client setup commands.

## Project Structure

- [src/index.ts](src/index.ts): MCP server entrypoint
- [src/views.ts](src/views.ts): compact/full serializers
- [src/headings.ts](src/headings.ts): heading semantics and inference
- [src/project-structure.ts](src/project-structure.ts): project structural analysis
- [src/task-placement.ts](src/task-placement.ts): heading placement suggestions
- [src/project-summary.ts](src/project-summary.ts): planning-oriented summaries
- [scripts/smoke-test.mjs](scripts/smoke-test.mjs): structural environment smoke test
- [scripts/mcp-smoke.mjs](scripts/mcp-smoke.mjs): MCP protocol smoke test
- [scripts/install-clients.sh](scripts/install-clients.sh): multi-client MCP installer
- [scripts/uninstall-clients.sh](scripts/uninstall-clients.sh): multi-client MCP uninstall helper
- [docs/PUBLISHING_GUIDE.md](docs/PUBLISHING_GUIDE.md): GitHub + npm publication guide

## 遠端（HTTP）部署

stdio 的工具行為不變，只有回傳的 Things URL 會把 `auth-token` 遮成 `***`（實際用來開啟 Things 的 URL 仍帶 token）。若要透過 cloudflared tunnel 讓遠端 MCP client 連線，請以 HTTP 模式啟動並**務必**啟用下列防護。

### 環境變數

| 變數 | 必填 | 預設 | 說明 |
|---|---|---|---|
| `THINGS_MCP_TRANSPORT` | 是 | `stdio` | 設為 `http` 啟用 HTTP 模式 |
| `THINGS_MCP_TOKEN` | 是（HTTP） | — | Bearer token；未設定則拒絕啟動。建議 `openssl rand -hex 32` |
| `THINGS_MCP_HOST` / `THINGS_MCP_PORT` | 否 | `127.0.0.1` / `8051` | 監聽位址；搭配 tunnel 請維持 loopback |
| `THINGS_MCP_ALLOWED_HOSTS` | 否 | `localhost,127.0.0.1` | Host header 白名單（逗號分隔），防 DNS rebinding，不符回 403。不含 port 的項目比對任何 port；寫成 `host:port` 則需完全相符。經 tunnel 時要加入公開網域，例如 `mcp.example.com` |
| `CF_ACCESS_TEAM_DOMAIN` | 否* | — | Cloudflare Access team，如 `myteam` 或 `myteam.cloudflareaccess.com` |
| `CF_ACCESS_AUD` | 否* | — | Access application 的 AUD tag |
| `THINGS_MCP_ENABLE_TOOLS` | 否 | 空 | 逗號分隔，明確開啟預設關閉的工具（如 `empty-trash,json`）；未知名稱會拒絕啟動 |
| `THINGS_MCP_WRITE_RATE_LIMIT_PER_MIN` | 否 | `30` | 寫入類工具每分鐘上限，超過回 MCP 錯誤 |
| `THINGS_MCP_MAX_BODY_BYTES` | 否 | `1048576` | request body 上限，超過回 413 並中止讀取 |
| `THINGS_MCP_AUDIT_LOG` | 否 | `~/Library/Logs/SupaThings/audit.log` | 審計日誌（JSON Lines，權限 0600） |

\* `CF_ACCESS_TEAM_DOMAIN` 與 `CF_ACCESS_AUD` 必須同時設定或同時不設；設定後，除了 Bearer 之外還會驗證 `Cf-Access-Jwt-Assertion`（簽章、`aud`、`exp`、`iss`），兩者都通過才放行。

驗證失敗一律回 `401 {"error":"unauthorized"}`，不透露原因。

### 工具分級

HTTP 模式預設只註冊：**所有讀取工具**，以及**單一項目**的安全寫入（`add-todo`、`add-project`、`update`、`update-todo`、`update-project`）。以下預設**不註冊**，需用 `THINGS_MCP_ENABLE_TOOLS` 明確開啟：`empty-trash`、`json`、`create-project-with-headings`、`log-completed`、`app-status`、`version`、`show-quick-entry`、`show`、`show-item`、`search`。未列入分級表的新工具一律不開。HTTP 模式下 `add-todo` 的 `use-clipboard`、`titles` 與 `add-project` 的 `to-dos` 參數會被拒絕。工具回傳的 `auth-token` 一律遮蔽為 `auth-token=***`（stdio 的回傳 URL 也一樣）。MCP client 的 `POST` 需帶 `Content-Type: application/json` 與 `Accept: application/json, text/event-stream`。

### launchd LaunchAgent 範例

`~/Library/LaunchAgents/com.supathings.mcp.plist`（**不要 commit**，並 `chmod 600`，因為內含 token）：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.supathings.mcp</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/path/to/SupaThings-MCP/dist/index.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>THINGS_MCP_TRANSPORT</key><string>http</string>
    <key>THINGS_MCP_PORT</key><string>8051</string>
    <key>THINGS_MCP_TOKEN</key><string>REPLACE_WITH_LONG_RANDOM_TOKEN</string>
    <key>THINGS_MCP_ALLOWED_HOSTS</key><string>localhost,127.0.0.1,mcp.example.com</string>
    <key>CF_ACCESS_TEAM_DOMAIN</key><string>myteam</string>
    <key>CF_ACCESS_AUD</key><string>REPLACE_WITH_AUD_TAG</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/Users/YOU/Library/Logs/SupaThings/stdout.log</string>
  <key>StandardErrorPath</key><string>/Users/YOU/Library/Logs/SupaThings/stderr.log</string>
</dict>
</plist>
```

```bash
chmod 600 ~/Library/LaunchAgents/com.supathings.mcp.plist
mkdir -p ~/Library/Logs/SupaThings
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.supathings.mcp.plist
```

### cloudflared 專用 tunnel

請為本服務建立**獨立**的 tunnel，不要和其他服務共用：

```bash
cloudflared tunnel login
cloudflared tunnel create supathings-mcp
cloudflared tunnel route dns supathings-mcp mcp.example.com
```

`~/.cloudflared/supathings-mcp.yml`：

```yaml
tunnel: supathings-mcp
credentials-file: /Users/YOU/.cloudflared/<TUNNEL-UUID>.json
ingress:
  - hostname: mcp.example.com
    service: http://127.0.0.1:8051
  - service: http_status:404
```

```bash
cloudflared tunnel --config ~/.cloudflared/supathings-mcp.yml run supathings-mcp
```

### Cloudflare Access service token

1. Zero Trust → **Access → Applications → Add an application → Self-hosted**，網域填 `mcp.example.com`。
2. Zero Trust → **Access → Service Auth → Create Service Token**，記下 **Client ID** 與 **Client Secret**（Secret 只顯示一次）。
3. 回到該 application，新增 policy：Action 選 **Service Auth**，Include 選剛建立的 service token。
4. **AUD tag**：Access → Applications → 該 application → **Overview**，「Application Audience (AUD) Tag」；把它填入 `CF_ACCESS_AUD`。Team 名稱在 Settings → Custom Pages 或你的 `<team>.cloudflareaccess.com`。
5. Client 請求需帶：
   `CF-Access-Client-Id: <Client ID>`、`CF-Access-Client-Secret: <Client Secret>`，以及 `Authorization: Bearer <THINGS_MCP_TOKEN>`。

### 安全注意事項

- 批次（`json`、`create-project-with-headings`、`log-completed`）與 `empty-trash` 預設不開：它們可在一次呼叫中建立／修改大量資料或永久刪除垃圾桶，洩漏 token 時損害最大。`log-completed` 的 to-do ID 只當成 `osascript` 的參數，不會進入腳本原文。確實需要時再用 `THINGS_MCP_ENABLE_TOOLS` 單獨開啟。
- 讀取工具仍可讀取全部 Things 資料；請把 Bearer token 與 Access service token 視為完整資料存取權限。
- token 不要寫進 repo；plist 與 log 權限保持 600／0600。Audit log 不記錄 token 與 Authorization header，並遮蔽參數中的 token／secret。
- 保持 `THINGS_MCP_HOST=127.0.0.1`，只透過 tunnel 對外。伺服器會拒絕非 loopback 的 TCP 連線，因此 tunnel（cloudflared）必須跑在同一台 Mac、連到 `127.0.0.1`。設成 `0.0.0.0` 也不會對區網開放。

## Attribution

This project builds on prior work and ideas from:

- [jimfilippou/things-mcp](https://github.com/jimfilippou/things-mcp)
- [hald/things-mcp](https://github.com/hald/things-mcp)
- [thingsapi/things.py](https://github.com/thingsapi/things.py)

Licensing and attribution details are included in [LICENSE](LICENSE) and [NOTICE](NOTICE).

## Support

- 🐛 Bug Reports: Open an issue on GitHub ([Issues](https://github.com/jimfilippou/things-mcp/issues))
- 💡 Feature Requests: Open an issue with enhancement label ([New issue](https://github.com/jimfilippou/things-mcp/issues/new))
- 📚 Documentation: Check the Things URL scheme docs ([Things URL Scheme](https://culturedcode.com/things/support/articles/2803573/))
- 💬 Questions: Open a discussion on GitHub ([Discussions](https://github.com/jimfilippou/things-mcp/discussions))

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
