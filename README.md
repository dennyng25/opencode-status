# OpenCode status for WinRust

A WinRust topbar pill showing what OpenCode is doing, adapted from
[Tejas-MD/topbar-agent-status](https://github.com/Tejas-MD/topbar-agent-status) (MIT).

- `OpenCode · working` while a turn runs.
- `OpenCode · retry` while OpenCode is retrying a failed request.
- `OpenCode · waiting permission` while an approval prompt is unanswered.
- `OpenCode · idle` when the turn finishes.
- `OpenCode · error` when execution ends with an error (visible for the 75-second window unless the session runs again).
- Several sessions (local and configured remote OpenCode servers together): `OpenCode ×3 · 2 working`, with waiting permission, error and retry taking priority over working; idle sessions are counted while fresh, but do not hide active ones.
- Pill hides when all session lines are deleted/archived or stale for 75 seconds; `idle` and `error` lines are not renewed, while active states are.
- Remote servers are optional; without a remotes file the plugin only watches the local OpenCode server.

The pill fits WinRust's 40-character widget limit for all supported summaries.

## Files

- `opencode-status.rhai` — WinRust mod. Put it in `%APPDATA%\WinRust\mods\opencode-status.rhai` and open the WinRust search card once (Alt+Space) so it loads and creates `%APPDATA%\WinRust\mods\settings\opencode-status.ini`.
- `opencode-status-plugin/` — global OpenCode plugin (server side). Put it in `%USERPROFILE%\.config\opencode\plugins\opencode-status\` (package entry `src/index.ts`).
- `LICENSE` — upstream MIT license.

## How it works

The WinRust mod is unchanged in behaviour from the upstream Agent status mod: every 2 seconds it reads `status` and `until` from its settings file using `setting()`, which refreshes the file from disk every call.

The OpenCode plugin subscribes to the local server's status events (`session.status`, `session.idle`, `session.execution.started`, `session.execution.succeeded`, `session.execution.failed`, `session.execution.interrupted`, `session.retry.scheduled`, `permission.asked`, `permission.replied`, `session.deleted`, `session.archived`). It also opens the same Server-Sent Events stream (`/api/event`) for every remote listed in `%APPDATA%\opencode-status\remotes.json`, using Basic auth, and reconnects with 1–30 second backoff if a remote drops. It keeps one line per session in `opencode-status.ini`:

```
status = OpenCode ×2 · working
until = 2026-12-25 12:00:00
r.remote1.ses_... = working|1798113600
s.ses_... = working|1798113600
```

Local sessions use `s.<session>`; remote sessions use `r.<remote-name>.<session>`. Both are counted in `status`. Remote lines are removed immediately when that remote's stream disconnects or the plugin unloads; live status is tracked from events received after connecting (there is no history replay).

### Remote servers

Create `%APPDATA%\opencode-status\remotes.json` (override the path with `OPENCODE_STATUS_REMOTES_FILE`). It is a JSON array; malformed entries are ignored, URL trailing slashes are trimmed, and `username` defaults to `opencode`:

```json
[
  { "name": "remote1", "url": "https://opencode.example.com", "username": "opencode", "password": "from your server config" }
]
```

`name` is a short id (`A-Z a-z 0-9 _ -`, max 24 characters). The password is stored in plain text, like OpenCode's own server config, so keep the file private. On this machine `remotes.json` was exported from OpenCode Rune's saved server state; edit it if that remote URL or password changes, then reload OpenCode. To see remote sessions, this local OpenCode server must be running with the plugin installed; it is the process that watches both local and remote streams.

Each active session renews its line and `until` every 30 seconds. `idle`/`error` lines are written but not renewed, so they drop out after 75 seconds; if the OpenCode server exits abruptly, active lines also expire after 75 seconds. Other processes' fresh session lines are preserved. The plugin writes only when the WinRust settings file already exists, so it never creates WinRust folders; it also never lets status errors interfere with OpenCode.

On plugin unload/cleanup the plugin removes its session lines; if the server exits abruptly, the 75-second lease handles it.

## Install

```powershell
$mods = Join-Path $env:APPDATA 'WinRust\mods'
New-Item -ItemType Directory -Force -Path $mods | Out-Null
Copy-Item .\opencode-status.rhai (Join-Path $mods 'opencode-status.rhai') -Force

$plugins = Join-Path $env:USERPROFILE '.config\opencode\plugins\opencode-status'
New-Item -ItemType Directory -Force -Path $plugins | Out-Null
Copy-Item .\opencode-status-plugin\package.json $plugins -Force
New-Item -ItemType Directory -Force -Path (Join-Path $plugins 'src') | Out-Null
Copy-Item .\opencode-status-plugin\src\* (Join-Path $plugins 'src') -Force
```

Restart OpenCode (or run `opencode reload` / open a new OpenCode session) so the global plugin is loaded. The server log should contain a `loading plugin` line for `plugins\opencode-status`.

## Test

```powershell
cd opencode-status-plugin
node --test tests/*.test.ts
npm run typecheck
```

The tests cover line merging, lease expiry, summary widths, permission waits, retries, sticky errors, idle sessions, remote config parsing, remote line merging and SSE parsing.
