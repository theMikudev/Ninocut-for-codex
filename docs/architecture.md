# Architecture

NinoCut for Codex has three cooperating parts:

```
┌──────────────────────────── ChatGPT / Codex Desktop (host) ────────────────────────────┐
│                                                                                        │
│  Conversation  ◄── model context (ui/update-model-context)                             │
│       ▲        ◄── draft message (ui/message, send:false)                             │
│       │                                                                                │
│  Agent (model) ── calls model tools ──┐         ┌── NinoCut panel (MCP App iframe) ──┐ │
│                                       │         │  ui://ninocut/panel (app.html)     │ │
└───────────────────────────────────────┼─────────┼────────────────────────────────────┼─┘
                                        ▼         ▼                                    │
                         ┌──────────── stdio MCP server (dist/server.js) ───────────┐   │
                         │  tools: panel, status, setup, openProject, createProject │   │
                         │  app-only tools: getState, renderFrame                   │   │
                         │  service: config · sessions · state · snapshot · setup   │   │
                         └──────────────────────────┬───────────────────────────────┘   │
                                                    │ spawn + --json                     │
                                                    ▼                                    │
                         ┌──────────── NinoCut CLI (ninocut) ───────────────────────┐   │
                         │ sessions · project · node · timeline · render · plugin…  │   │
                         └───────────────────────────────────────────────────────────┘
```

The server, panel and agent communicate only through JSON contracts in
`plugins/ninocut/src/shared/contracts.ts` (panel state, tool results, setup and
status reports) and the MCP / MCP Apps / OpenAI extensions protocols.

## Plugin package

| File | Role |
| --- | --- |
| `plugin.json` | Portable Agent Plugins 1.0.0 manifest. Identity at the root, OpenAI presentation metadata under `extensions.com.openai.interface`. |
| `.codex-plugin/plugin.json` | Codex compatibility overlay (`skills`, `mcpServers`, `interface`). Ignored by hosts that read the inline `extensions.com.openai` object, but kept identical for older clients. |
| `mcp.json` | Portable MCP config: stdio server `node ${PLUGIN_ROOT}/dist/server.js`, cwd `${PLUGIN_ROOT}`. |
| `.mcp.json` | Codex compatibility MCP config: `node ./dist/server.js`, cwd `.`. |
| `assets/` | Monochrome 32×32 stroke icons (`icon.svg` for light, `icon-dark.svg` for dark) and 256×256 brand logos. |
| `dist/` | Committed bundle: `server.js` (ESM, Node ≥ 22.18, all dependencies inlined), `app.html` (single file, styles and script inlined), `icon*.svg`. |

No `node_modules` are required at runtime.

## Server modules (`plugins/ninocut/src/server`)

| Module | Responsibility |
| --- | --- |
| `config.ts` | State/install paths per platform, `config.json` load/save, binary resolution order (`NINOCUT_BIN` → config `binaryPath` → standard install → managed copy → `PATH`), semver comparison. |
| `ninocut.ts` | CLI runner. Serialises commands, spawns the binary (`.mjs/.cjs/.js` binaries run through `node`), enforces timeouts, captures stdout/stderr, parses the `ninocut.cli/v1` envelope tolerantly. |
| `sessions.ts` | One session per project folder. Deterministic id `codex-<sha256(folder)[:12]>`, reuse when live, start with `--no-limit`, adopt another live session when the CLI reports `already has an active session \`<id>\``, stop + retry once when a stale record `already exists`, track ownership, `stopFolder`/`stopOwned`. |
| `state.ts` | `state.json`: active project, recent projects, last update/plugin refresh timestamps. |
| `service.ts` | Composition root: env/paths, fetch wrapper, GitHub latest-release cache (5 min), version cache keyed by binary mtime, `runInSession` (ensures a session and retries once if it vanished), `stop`. |
| `snapshot.ts` | Reads project state through the CLI: `project info`, `timeline info` (fallback: `animation clip list` for scene animations), `node query --frame`, `project validate`. Caches by `resolved|mtimeMs|size|frame` (8 files). Renders preview PNGs with `render start … --quality preview --backend cpu` into `<project>/.ninocut/codex-panel/`, clamps width 160..1280, reuses and prunes files (24 kept). |
| `setup.ts` | `UPDATE`: install/update CLI from GitHub releases (`update --json`, `outcome: "scheduled"` polling, bootstrap install of `NinoCut-Setup.exe` or Linux tar.gz; managed copy fallback). `SKILLS`: download `NinoCut-<version>-skills.zip` from `skills/`, atomic folder swap, fallback `<binary> --get-skills --dir`. `PLUGINS`: `plugin list --json` (filtered in memory) + `plugin install-official --dry-run --json`; real install only when missing/outdated; restarts owned sessions afterwards; 6 h TTL. |
| `archive.ts` | Minimal ZIP (stored/deflate) and tar.gz readers plus path-traversal-safe join, used only for release assets. |
| `tools.ts` | Resource `ui://ninocut/panel` + tool registration, status/setup/open/create handlers, `buildStatus`, summaries. |
| `index.ts` | `serveStdio` entrypoint: loads `app.html` and icons, registers tools, hooks signals/`beforeExit` to stop owned sessions. |

### Session sharing

NinoCut allows one live session per canonical folder, and every CLI command
needs a session that owns the folder. The server therefore treats sessions as
shared per folder:

- `SessionManager.ensure(folder)` first checks its own deterministic
  `codex-…` id with `session show`. If it is live, it is reused without ownership.
- Otherwise it tries `session start --folder <folder> --id codex-… --no-limit`.
  - `already has an active session \`<id>\`` → that session (for example one
    the agent started) is adopted and left running.
  - `already exists` (stale record) → stop the id, retry start once.
- `NinocutService.runInSession(folder, task)` runs the task with the ensured id.
  If the CLI answers that the session is not active, the cache entry is
  invalidated, a session is ensured again and the task retried once.
- On shutdown (`service.stop()` / `stopOwned()`) only sessions started by this
  process are stopped. Adopted sessions stay alive.

### Snapshot and preview pipeline

`getSnapshot(service, {frame, refresh})` returns a `PanelSnapshot`:

- `state: "unavailable"` — no CLI resolved (with candidate list and error);
- `no-project` — nothing active or the active file vanished;
- `error` — the CLI failed (message + error detail);
- `ready` — project summary, frame info, nodes with world bounds at the frame,
  timeline tracks/clips, markers and validation.

Duration/frame count comes from the timeline when it exists (`timeline info`),
otherwise from animation clips (`animation clip list`). Frame indices are
clamped to `[0, frameCount - 1]`.

`renderPreviewFrame(service, {frame, width, force})` ensures a snapshot first
(so the preview always matches the active project and scene hash), then reuses
`preview-<sceneHash12>-<frame>-<width>.png` when it exists, otherwise runs
`render start <project.json> --session-id <id> --frame N --output <partial>
--width W --quality preview --backend cpu --json` and atomically renames the
partial file. Only the 24 newest previews are kept.

## Setup pipeline

`runSetup(service, input)` (defaults: update + refreshSkills + refreshPlugins):

1. Optional `binaryPath` pin is saved first (empty string clears it).
2. `latestRelease({force})` reads `GET /repos/theMikudev/NinoCut/releases/latest`
   (override base with `NINOCUT_CODEX_GITHUB_API`; optional `GITHUB_TOKEN`).
3. **Update**: no binary → bootstrap install from the release asset; binary
   older than latest and pinned (`NINOCUT_BIN` or config) → `action: "pinned"`,
   nothing changed; older and not pinned → stop owned sessions, run
   `update --json`, handle `scheduled` by polling `version --json`.
4. **Skills**: pick `NinoCut-<version>-skills.zip`, verify optional SHA-256
   digest, extract `skills/` into a temp folder and swap `<stateDir>/skills`
   atomically. Fallback: `<binary> --get-skills --dir <temp>`.
5. **Plugins**: skip if checked < 6 h ago and not `force`; read
   `plugin list --json` (only id/tag/version fields kept), compare against
   `plugin install-official --dry-run --json`; if anything is missing or has a
   newer/different tag run `plugin install-official --json`, report counts and
   restart owned sessions so the new plugins load.
6. `ok` is derived from binary availability, update failure and skills error.

Keys are never printed: `buildStatus` reads `<install root>/ai-providers.json`
and reports only `id`, `kind`, `model`, `mode` (`bundled`/`command`/`http`),
`language`, `voice`, `hasApiKey`.

## Panel app (`plugins/ninocut/src/app`)

`main.ts` is a framework-free controller bundled into a single IIFE and inlined
into `app.html` together with `@openai/mcp-extensions` base styles and the app
styles.

- **Host connection**: `new App({name, version}, {tools: {}}, {autoResize: false})`;
  `app.connect()` only when embedded (`window.parent !== window`). A
  `HostBridge` abstraction wraps `app.callServerTool`, `openai.modelContext.update`
  and `openai.message.send`, or the synthetic demo bridge when the page is
  opened standalone / with `?demo=1`.
- **Host context**: `onhostcontextchanged` and the initial `getHostContext()`
  apply `theme` (`data-theme` + `color-scheme`), `safeAreaInsets` CSS variables,
  host font CSS (`<style id="host-fonts">`) and theme CSS variables. Layout uses
  `100dvh` with safe-area padding.
- **State pump**: `queueStateLoad(frame, {refresh, quiet})` keeps only the
  latest request; responses for frames the user already left are discarded and
  the current frame is re-requested. While playing, stale responses do not
  overwrite the frame. A 3.5 s poll refreshes while visible, plus refresh on
  window focus / `visibilitychange` and the manual refresh button
  (`refresh: true`).
- **Render pump**: cache keyed `frame:sceneHash:widthBucket` (Map ≤ 48),
  serialised requests, latest job wins; width bucket = `ceil(cssWidth * dpr / 80) * 80`
  clamped 160..1280, dpr capped at 2. Previews are `data:` URLs from the PNG
  image block of `ninocut.renderFrame`.
- **Layout**: the stage box is sized in JS (`ResizeObserver` + window resize)
  to fit the project aspect ratio; the SVG overlay uses
  `viewBox="0 0 projectW projectH"` with stroke widths/font/Handle sizes
  divided by the layout scale so outlines keep constant screen size.
- **Hit testing**: nodes are evaluated in reverse order (last = top-most) at
  the pointer's project-space coordinates against `node.bounds` (visible nodes
  only). Hover outlines come from a coalesced `pointermove`; clicks select,
  Shift/Ctrl/Cmd-click toggles, empty click/Esc clears.
- **Selection model**: `SelectionTarget` (`node:{id}` or
  `clip:{trackId,id}`). Resolved descriptions are cached per key so scrubbing
  to a frame where a node is absent does not drop its chip; the cache is reset
  only when the active project changes.
- **Timeline**: labels column and clip rows share one grid; tick step adapts
  to duration; the playhead sits at `frame / frameCount`; ruler/track pointer
  drag scrubs to `round(ratio * frameCount)` clamped to the last frame.
- **Playback**: `requestAnimationFrame` advances frames in real time using the
  panel frame rate; frames are scheduled through the same state/render pumps;
  auto-stops at the last frame.
- **Check**: builds `content` with `buildModelContextContent` (preview image
  block first, then project facts, one block per selected element, instruction
  block — all tagged with `openai/group`/`openai/title`/`openai/description`),
  `structuredContent` with `buildContextStructuredContent`, calls
  `updateModelContext` when the host exposes it, then sends one draft message
  via `openai.message.send` with `_meta["openai/message"] = {target: "active",
  send: false}`. On success it clears the instruction and selection and shows
  a toast.
- **`attach.ts`** holds the pure helpers (clock formatting, selection
  descriptions, context builders) so the test-suite can verify exact payloads
  without a browser.
- **`demo.ts`** provides `demoSnapshot(frame)` (240 frames, 30 fps, 8 layers,
  4 tracks) and `createDemoBridge()` which renders an animated SVG preview
  (served as a `data:image/svg+xml;base64` "image") and records
  `lastContext`/`lastDraft` for verification.

### Panel context payload

`ui/update-model-context` content blocks:

1. `image` — preview PNG of the current frame, `_meta["openai/group"] = {title: "NinoCut panel"}`,
   title `Frame <n> — <project>`, description `Preview of frame <n> of <count>`.
2. `text` — project facts: project name, project file path, canvas/fps/duration,
   current frame + clock, timeline summary, validation summary + up to 8
   diagnostics, CLI/panel versions.
3. one `text` block per selected element (`Selected NinoCut elements` group,
   title = element name, description = one-line summary, body = structured
   facts with ids, bounds/timing, flags).
4. `text` — `User instruction: <instruction>` (omitted when empty).

Structured context: `{schema: "ninocut.codex.context/v1", panelSchema,
project, frame, frameCount, selection, instruction, attachedAt}`.

The draft message text starts with `NinoCut panel — "<project>" · frame <n>/<max> (<clock>)`,
lists the selected elements, the instruction and a note that the matching
panel context accompanies the message.

## Tool registration details

- Resource `ninocut-panel` at `ui://ninocut/panel`, MIME
  `text/html;profile=mcp-app`, `_meta["openai/ui"] = {preferredDisplayMode:
  "fullscreen", availableDisplayModes: ["fullscreen"]}`, `_meta.ui = {prefersBorder: true}`.
- `ninocut.panel` — `_meta`: `ui.resourceUri = "ui://ninocut/panel"`,
  `openai/ui.entrypoints = [{type: "thread"}]`, `openai/iconStyle = "monochrome"`,
  icons (light/dark SVG data URIs) also attached to the model tools.
  Returns the current snapshot summary + snapshot structuredContent.
- `ninocut.getState`, `ninocut.renderFrame` — `_meta.ui.visibility = ["app"]`.
- Annotations: read-only for panel/status/open/getState/renderFrame; setup is
  mutating + open world; createProject is mutating (not open world).
- `createProject` creates the project inside a temporary sibling staging folder
  (`<folder>/.ninocut-create-<hex>`) because NinoCut allows only one project per
  folder and `project create --path DIR` produces `DIR/<Slug>/project.json`.
  It then stops the staging session, moves `<Slug>` into `<folder>` and makes
  the project active in the panel. Failures clean up the staging folder.

## Error handling and limits

- Every CLI call has a timeout (default 20 s; snapshot commands use the default,
  render 60 s, plugin install 900 s); stdout is capped at 128 MiB.
- Tool handlers convert failures into `isError: true` results with
  `code: message` text and `{error}` structured content — never stack traces.
- `dist/app.html` escapes `</script` in the inlined bundle; the server loads
  `app.html` and icons relative to `import.meta.url` so it works from the
  installed plugin cache.
- Panel-only state (selection, frame, cache) is in-memory; the active project is
  the only shared state between agent tools and the panel.