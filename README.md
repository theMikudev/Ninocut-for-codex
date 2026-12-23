# NinoCut for Codex

A plugin for the **ChatGPT / Codex Desktop app** that brings [NinoCut](https://github.com/theMikudev/NinoCut) video production next to the conversation:

- **NinoCut panel** — a sidebar tab with a live preview, frame scrubbing, timeline, Elements list and an element picker. Select a layer in the preview or a clip on the timeline, describe the change, hit **Check**, and the frame, selection and instruction are attached to the chat draft. The agent edits the NinoCut project; the panel picks up the change.
- **Production skill** — an interview-first, One-Shot video workflow that refreshes the NinoCut CLI, skills and official effect plugins before work, guides voice-over decisions (local bundled TTS or ElevenLabs / Fish Audio), and turns panel instructions into verified edits.

The plugin is desktop-only: it runs a local stdio MCP server (`node plugins/ninocut/dist/server.js`) and talks to the NinoCut CLI on your machine.

## Requirements

- ChatGPT / Codex Desktop with plugin (MCP + MCP Apps / OpenAI extensions) support.
- Node.js **22.18 or newer** on `PATH` (the bundled server and the stdio launch use `node`).
- NinoCut: if it is not installed, the agent installs or updates it for you through `ninocut.setup` (GitHub releases of `theMikudev/NinoCut`). Windows x64 and Linux x86_64 have release assets; on other platforms pin an existing NinoCut binary with `NINOCUT_BIN` or `ninocut.setup` `binaryPath`.

## Install

### Option A — use this repository as a local marketplace

1. Clone the repository:

   ```powershell
   git clone https://github.com/theMikudev/Ninocut-for-codex.git
   ```

2. The repo ships a marketplace in `.agents/plugins/marketplace.json` that points at `./plugins/ninocut`:

   ```json
   {
     "name": "ninocut",
     "interface": { "displayName": "NinoCut" },
     "plugins": [
       {
         "name": "ninocut",
         "source": { "source": "local", "path": "./plugins/ninocut" },
         "policy": { "installation": "AVAILABLE", "authentication": "ON_INSTALL" },
         "category": "Creativity"
       }
     ]
   }
   ```

3. Open the cloned folder as a project in Codex Desktop (trusted) and enable the plugin for that project in `.codex/config.toml`:

   ```toml
   [plugins."ninocut@ninocut"]
   enabled = true
   ```

   Or install it from the plugin browser and restart the desktop app.

### Option B — personal marketplace

1. Clone the repository inside your personal marketplace root (the folder that contains `.agents/plugins/marketplace.json`, normally `~/.agents`):

   ```powershell
   git clone https://github.com/theMikudev/Ninocut-for-codex.git ~/.agents/codex/plugins/Ninocut-for-codex
   ```

2. Create `~/.agents/plugins/marketplace.json` (or merge the entry into an existing file). `source.path` is resolved relative to the marketplace root, so point it at the cloned plugin folder:

   ```json
   {
     "name": "ninocut",
     "interface": { "displayName": "NinoCut" },
     "plugins": [
       {
         "name": "ninocut",
         "source": { "source": "local", "path": "./codex/plugins/Ninocut-for-codex/plugins/ninocut" },
         "policy": { "installation": "AVAILABLE", "authentication": "ON_INSTALL" },
         "category": "Creativity"
       }
     ]
   }
   ```

3. Restart ChatGPT / Codex Desktop, install **NinoCut** from the marketplace, and restart once more if the panel tab does not appear immediately. Local marketplaces load an installed copy — after `git pull`, refresh/reinstall the plugin or restart the app so the new files are picked up.

No `npm install` is needed to *use* the plugin: `plugins/ninocut/dist/` is committed and self-contained.

## First run

1. Start a conversation and ask, for example: **“Use NinoCut to plan a one-shot video from my idea.”**
   The agent calls `ninocut.setup`, which installs or updates the NinoCut CLI, downloads the latest NinoCut skills into the plugin state folder and updates missing or outdated official NinoCut-MainFX effect plugins.
2. Answer the short interview (concept, background sound, existing assets vs. web-found, sound effects, voice, delivery). The agent then confirms a brief and a beat sheet before building.
3. Open the panel: click the **NinoCut** sidebar tab (thread entrypoint), or ask the agent **“Open the NinoCut panel.”** If no project is active yet, ask it to create one (**“Create a NinoCut project called Launch Video”**) or open an existing one.
4. In the panel, click an element in the preview (or pick it in **Elements** / on the timeline), type an instruction such as “this element needs motion blur”, and hit **Check**. The host attaches the current frame, the selected elements and your instruction to the active chat draft; press Enter in the chat to send it. The agent edits the project through NinoCut, validates and renders that frame, and replies with what changed. The panel refreshes within a few seconds (or press the refresh button).

## The panel

| Area | What it does |
| --- | --- |
| **Preview** | Renders the current frame of the active project through the NinoCut CLI (`--quality preview --backend cpu`) and caches it in `<project>/.ninocut/codex-panel/`. Click a layer to select it; **Shift/Ctrl/Cmd-click** adds or removes elements; **click empty space** or **Esc** clears the selection. Hover shows hit outlines, selected layers get a labelled box with handles. |
| **Transport** | Previous/next frame, play/pause (**Space**), frame slider, frame/time readout. **←/→** steps frames. |
| **Timeline** | Tracks, clips (coloured by kind), markers, ruler with time labels. Click or drag on the ruler/track area to scrub; click a clip to select it. |
| **Elements** | All layers on screen at the current frame, top-most first, with kind badge, visibility, animation/effect/mask/opacity tags, parent and size. Click to select, Shift-click to multi-select. |
| **Composer** | Selection chips, instruction box and **Check** (also **Ctrl/Cmd+Enter**). Check attaches the context via `ui/update-model-context` and adds a draft message via `ui/message` with `target: "active", send: false` — it never sends the message for you, so you can review and edit it first. |

The panel is an MCP App loaded from `ui://ninocut/panel` and calls two app-only tools on the bundled server: `ninocut.getState` (snapshot for a frame) and `ninocut.renderFrame` (preview PNG). The active project is chosen with `ninocut.openProject` / `ninocut.createProject`.

### Demo preview

Open `plugins/ninocut/dist/app.html` directly in a browser (or append `?demo=1`) to explore the panel against a synthetic “Demo Reel” project — no host or NinoCut installation required. A **Demo preview** badge marks this mode. Check records the attachment in a simulated draft and shows a toast.

## Tools

| Tool | Visibility | Purpose |
| --- | --- | --- |
| `ninocut.panel` | model + panel entrypoint | Show the panel beside the chat; returns the current snapshot summary. |
| `ninocut.status` | model | Read-only: CLI path/version, update availability, skills, TTS providers (no keys), active and recent projects. |
| `ninocut.setup` | model | Update/install the CLI, refresh skills from the latest NinoCut release, install/update official effect plugins, pin a `binaryPath`. |
| `ninocut.openProject` | model | Make an existing project (`project.json` or folder) active in the panel, at a frame. |
| `ninocut.createProject` | model | Create a new empty project at `<folder>/<Slug>/project.json` (default `~/NinoCut`) and make it active. |
| `ninocut.getState` | app only | Panel snapshot for a frame: project facts, nodes with bounds at that frame, timeline tracks/clips, markers, validation. |
| `ninocut.renderFrame` | app only | Render one preview frame as PNG with caching. |

## The bundled skill

`plugins/ninocut/skills/ninocut/SKILL.md` is loaded into the agent when the plugin is enabled. On every NinoCut task it instructs the agent to:

1. Run `ninocut.setup` to update NinoCut, refresh the upstream skills into the plugin state folder and update official effect plugins.
2. Read the freshly downloaded upstream skills (`video-creation`, `editor-cli`, `motion-graphics`, `html-scenes`, `3d-scenes`, `rendering`, `visual-inspection`, `plugin-usage`) — they are authoritative for CLI syntax and change with NinoCut releases.
3. Interview you before starting (concept vs. co-development, background sound, existing assets/backgrounds vs. web-found, existing SFX vs. designed, voice, delivery).
4. Keep every video a **One-Shot** — one continuous flowing shot, no scene-to-scene jumps unless you ask for cuts.
5. Use nice voice-over TTS whenever local TTS makes sense; on weak PCs or for premium/non-English voices, ask for an ElevenLabs or Fish Audio account/API key and wire it in safely.
6. Resolve panel instructions against the live project, verify by rendering, and reply concisely.

References: `references/interview.md`, `references/one-shot.md`, `references/voice-and-tts.md`, `references/panel-workflow.md`.

## State, configuration and environment

Plugin state folder (override with `NINOCUT_CODEX_STATE_DIR`):

| OS | Default |
| --- | --- |
| Windows | `%LOCALAPPDATA%\NinoCut\codex-plugin` |
| macOS | `~/Library/Application Support/NinoCut/codex-plugin` |
| Linux | `$XDG_DATA_HOME/NinoCut/codex-plugin` or `~/.local/share/NinoCut/codex-plugin` |

It contains `config.json` (pinned `binaryPath`), `state.json` (active project, recent projects, last update/plugin check), `skills/` (refreshed upstream skills), `bin/` (managed CLI copy if needed) and `downloads/`.

Environment variables:

| Variable | Effect |
| --- | --- |
| `NINOCUT_BIN` | Pin an existing NinoCut executable (takes precedence; pinned binaries are never auto-updated). |
| `NINOCUT_CODEX_STATE_DIR` | Override the plugin state folder. |
| `NINOCUT_CODEX_GITHUB_API` | Override the GitHub API base URL (mirror/testing), e.g. `https://github.example/api`. |
| `GITHUB_TOKEN` / `GH_TOKEN` | Optional token for GitHub API requests (higher rate limits). |

CLI discovery order: `NINOCUT_BIN` → `config.json` `binaryPath` → standard NinoCut install (`%LOCALAPPDATA%\NinoCut\bin\ninocut.exe`, `%LOCALAPPDATA%\Programs\NinoCut\bin\ninocut.exe` on Windows; `<install root>/bin/ninocut` elsewhere) → plugin-managed copy in the state folder → `PATH`.

Sessions: the server keeps one deterministic `codex-<hash>` session per project folder, adopts any other live NinoCut session already owning that folder (for example one started by the agent), replaces stale records once, and stops only the sessions it started on shutdown.

## Development

```powershell
npm install
npm run verify   # build (esbuild) + typecheck (tsc) + tests (node --test)
npm run build    # rebuild plugins/ninocut/dist
npm test
```

`dist/` is committed. See [docs/development.md](docs/development.md) for the architecture walkthrough, test-suite map, panel demo workflow, real-CLI smoke testing and release checklist. See [docs/architecture.md](docs/architecture.md) for how the server, panel, host and CLI fit together.

Repository layout:

```
.agents/plugins/marketplace.json     repo-local marketplace
plugins/ninocut/
  plugin.json                        portable Agent Plugins manifest
  .codex-plugin/plugin.json          Codex compatibility manifest
  mcp.json / .mcp.json               stdio MCP server configuration
  assets/                            icons (monochrome SVG) and logos
  dist/                              committed build output (server.js, app.html, icons)
  skills/ninocut/                    bundled skill + references
  src/shared/                        constants and JSON contracts
  src/server/                        MCP server modules
  src/app/                           panel app (HTML/CSS/TS)
scripts/build.mjs                    bundle + inline build script
tests/                               node:test suite + fake NinoCut CLI
docs/                                architecture and development guides
```

## Troubleshooting

- **Panel says “NinoCut CLI not found”** — ask the agent to set up NinoCut (`ninocut.setup`), or pin a portable binary with `NINOCUT_BIN` / `ninocut.setup { binaryPath }`.
- **Panel says “No project open”** — ask the agent to create a project (`ninocut.createProject`) or open an existing folder (`ninocut.openProject`).
- **“Demo preview” badge in the real host** — the panel was opened outside the host; open it from the Codex sidebar/entrypoint.
- **A newer NinoCut was installed but old data shows up** — the server resolves the CLI again on the next call; if the desktop app still shows stale skill or plugin data, reload the plugin or restart the app.
- **Pinned CLI is not updating** — `ninocut.setup` reports `update.action: "pinned"`; clear the pin (`NINOCUT_BIN` or `ninocut.setup` with `binaryPath: ""`) to allow updates.
- **GitHub API rate limit** — set `GITHUB_TOKEN` in the environment of the desktop app.

## Privacy and license

Data handling is described in [PRIVACY.md](PRIVACY.md). This project is licensed under the [MIT License](LICENSE). NinoCut itself is a separate project by theMikudev.