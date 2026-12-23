# Development guide

## Prerequisites

- Node.js **22.18+** and npm (native TypeScript type stripping is used to run
  `.ts` modules directly in tests; the bundle targets Node 22).
- Optional: a real NinoCut CLI for manual smoke tests (`NINOCUT_BIN=/path/to/ninocut`).
  The automated tests use a fake CLI and never touch the network or a real install.

## Quick start

```powershell
npm install
npm run verify     # build + typecheck + tests
```

| Script | What it does |
| --- | --- |
| `npm run build` | `node scripts/build.mjs` — bundles `src/server/index.ts` → `dist/server.js` (ESM, all deps inlined, `createRequire` banner), bundles `src/app/main.ts` → IIFE → inlines `@openai/mcp-extensions` base CSS + `src/app/styles.css` + script into `dist/app.html`, copies `assets/icon*.svg` to `dist/`. |
| `npm run typecheck` | `tsc --noEmit -p tsconfig.json` (TypeScript 7 / tsgo; strict, `allowImportingTsExtensions`, `verbatimModuleSyntax`). |
| `npm test` | `node --test "tests/*.test.mjs"` — runs every test file. Needs `dist/` built (committed and produced by `npm run build`). |
| `npm run start` | Runs `plugins/ninocut/dist/server.js` on stdio (for manual JSON-RPC experiments). |

`plugins/ninocut/dist/` is committed. Run `npm run build` after touching `src/`
or `scripts/build.mjs`, and commit the rebuilt files together with the source
change. CI fails if `dist/` is out of date.

## Working on the panel

1. Edit `plugins/ninocut/src/app/index.html`, `styles.css`, `main.ts`, or the
   pure helpers in `attach.ts` / `demo.ts`.
2. `npm run build`.
3. Open `plugins/ninocut/dist/app.html` in a browser (it falls back to the
   synthetic **Demo preview** when `window.parent === window`; use
   `dist/app.html?demo=1` to force demo mode even inside a frame).
4. Things to try in demo mode: select an element on the canvas, Shift-click a
   second one, pick a timeline clip, scrub the ruler, step frames with ←/→,
   play with Space, switch to **Elements**, type an instruction and press
   **Check** (the simulated draft/toast should confirm, chips clear). Reload
   the tab after rebuilding — cached tabs may keep the old HTML.

The real host integration uses `@modelcontextprotocol/ext-apps` (`App`) and
`@openai/mcp-extensions/app` (`OpenAIExtensions`, `modelContext.update`,
`message.send`). The browser-only wiring lives in `connectHost()` in
`main.ts`; everything else goes through the `HostBridge` interface, which the
demo bridge also implements.

Validation rules the app relies on:

- `ninocut.getState` returns a `PanelSnapshot` with `schema:
  "ninocut.codex.panel/v1"`. `state` is one of `ready`, `no-project`,
  `unavailable`, `error`.
- `ninocut.renderFrame` returns an MCP image content block (`image/png`) plus
  `RenderFrameInfo` as `structuredContent`.
- `ui/update-model-context` content is an array of MCP content blocks; images
  carry `_meta["openai/group"]`, `"openai/title"`, `"openai/description"`.
- `ui/message` target is `"active"` with `send: false`, so Check only drafts.

## Test-suite map

| File | Covers |
| --- | --- |
| `tests/unit.test.mjs` | `compareVersions`, path/state helpers, binary resolution order and pin flags, config round-trip, envelope parsing, `commandForBinary`, session id hashing and session-gone detection, snapshot parsers (frames, nodes, timeline, scene animation), `resolveProjectFile`, preview names/PNG dimensions, ZIP/tar.gz readers and `safeJoin`, setup asset pickers, hashing. |
| `tests/attach.test.mjs` | Pure panel helpers: clocks, ruler labels, selection keys/descriptions, `resolveSelection`, model-context blocks, draft text, structured context, thumbnail data URI, demo snapshot/bridge. |
| `tests/service.test.mjs` | Fake-CLI integration: session start/reuse/adopt/stale-record retry/gone-session retry/shutdown ownership, snapshots with cache, timeline vs. scene duration, error states, preview render + on-disk cache + clamping, `runSetup` (pinned update, skills zip + fallback, plugin check TTL / install / session restart, failed bootstrap, pin config), `buildStatus` (TTS summary without leaking keys). |
| `tests/manifests.test.mjs` | Manifest schema keys and overlay sync, interface metadata/links/assets, icons and logos, MCP configs, marketplace entry, dist artifacts (inlined styles/script, self-contained server), bundled skill/reference completeness, required docs. |
| `tests/server.test.mjs` | Spawns the real `dist/server.js` over stdio with an SDK client and the fake CLI: tool/resource metadata and icons, schemas, `status`, `setup` fallback, `createProject` (staging move + duplicate error), `getState`, `renderFrame` (PNG + cache), `openProject` (folder/file/missing), `panel`, and session cleanup on transport close. |

### Fake NinoCut CLI

`tests/helpers/fake-ninocut.mjs` is a Node script that answers the CLI
commands the plugin uses with `ninocut.cli/v1` envelopes. Its inputs:

- `FAKE_NINOCUT_SCENARIO` — JSON file describing outputs (`version`,
  `nodes`, `timeline`, `validation`, `pluginsInstalled`, `pluginsOfficial`, …).
- `FAKE_NINOCUT_STATE` — JSON file the fake writes: `sessions`, `log` (argv
  history), `counts`, `stopped`, `goneFired`.

`tests/helpers/fixtures.mjs` (`setupFake`) writes both files and also exports a
stored-ZIP builder used for skills archives. Because `NinocutService` spawns
CLI processes with `process.env` plus per-call options, `setupFake` sets
`FAKE_NINOCUT_SCENARIO`/`FAKE_NINOCUT_STATE` on `process.env`; tests inside one
file therefore run sequentially (the default). Keep it that way or pass env
explicitly if you add concurrent tests.

The runner maps binary paths ending in `.mjs/.cjs/.js` to `node <script>`, which
is how the fake works cross-platform without executable wrappers.

## Smoke testing against real NinoCut

```powershell
$env:NINOCUT_BIN = "C:\Path\To\ninocut.exe"
$env:NINOCUT_CODEX_STATE_DIR = "$env:TEMP\ninocut-codex-smoke"
node plugins/ninocut/dist/server.js   # stdio; use an MCP client or the desktop app
```

Or probe the tools through an SDK client (see `tests/server.test.mjs` for the
pattern) and call `ninocut.status`, `ninocut.createProject`, `ninocut.openProject`,
`ninocut.getState`, `ninocut.renderFrame`. Remember: NinoCut sessions started on
a probe folder keep running until the server stops; the server stops the
sessions it owns when the transport closes. If you drive a project from two
processes, the second one adopts the first one's session.

## Changing the bundled skill

`plugins/ninocut/skills/ninocut/SKILL.md` and `references/*.md` describe the
*workflow* (refresh, interview, One-Shot, TTS decision, panel handling). CLI
syntax, codecs and effect names belong to the upstream NinoCut skills that
`ninocut.setup` downloads at runtime into `<stateDir>/skills/` — do not copy
them here. Update the bundled skill when tool names, the context schema, the
panel workflow or the TTS strategy change, and keep the tests in
`tests/manifests.test.mjs` and `tests/attach.test.mjs` in sync (the message
format asserted there is what `panel-workflow.md` documents).

To refresh the upstream skills manually during development:

```powershell
$env:NINOCUT_BIN = "<path to ninocut>"
# from an MCP client: call ninocut.setup { "refreshPlugins": false }
# then read <stateDir>/skills/<name>/SKILL.md
```

## Versioning and release checklist

1. Bump the version in all four places: `package.json`,
   `plugins/ninocut/src/shared/constants.ts` (`PLUGIN_VERSION`),
   `plugins/ninocut/plugin.json`, `plugins/ninocut/.codex-plugin/plugin.json`.
2. Add a `CHANGELOG.md` entry.
3. `npm run verify` (build + typecheck + all tests) and confirm `git diff` on
   `plugins/ninocut/dist` matches the source changes.
4. Commit source, tests, docs and the rebuilt `dist/`.
5. Push to `main`; CI runs the suite on Linux and Windows with Node 22 and 24.

## Notable constraints

- Tests never call the real network: `NinocutService` takes `fetchImpl`, and
  `tests/server.test.mjs` points `NINOCUT_CODEX_GITHUB_API` at a loopback port
  that refuses connections so `status`/`setup` fail fast offline.
- `buildStatus` calls `parseAiProviders`, which reads
  `<standardInstallRoot>/ai-providers.json`; never add code that serialises the
  file raw or includes `api_key`.
- Windows paths are tested on both Windows and Linux in CI: build expectations
  with `path.join` rather than literal separators.
- `tsconfig.json` includes `plugins/ninocut/src/**/*.ts`; tests are `.mjs` and
  are not typechecked, so import paths and shapes in tests must match the TS
  exports.