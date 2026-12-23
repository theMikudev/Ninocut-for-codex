# Repository guide for agents

This repository ships the **NinoCut plugin for ChatGPT / Codex Desktop**:
a portable Agent Plugins manifest, a stdio MCP server, an MCP App panel, a
skill, icons and a repo-local marketplace entry.

## Layout

- `plugins/ninocut/plugin.json` — portable manifest (Agent Plugins 1.0.0
  schema). Only the schema's root keys are allowed here; OpenAI-specific
  metadata lives under `extensions.com.openai`.
- `plugins/ninocut/.codex-plugin/plugin.json` — Codex compatibility overlay;
  identity fields and `interface` must stay identical to the root manifest
  (asserted by `tests/manifests.test.mjs`).
- `plugins/ninocut/mcp.json` / `.mcp.json` — stdio server configuration.
- `plugins/ninocut/src/shared` — constants and plain-JSON contracts shared by
  server and panel.
- `plugins/ninocut/src/server` — MCP server: config/binary discovery, CLI
  runner, sessions, state, setup/update, snapshot/render, tool registration.
- `plugins/ninocut/src/app` — panel app: `attach.ts` (pure context builders),
  `demo.ts` (synthetic demo bridge), `main.ts` + `index.html` + `styles.css`.
- `plugins/ninocut/skills/ninocut` — bundled skill and references.
- `plugins/ninocut/assets` — icons and logos.
- `plugins/ninocut/dist` — **committed build output** (`server.js`,
  `app.html`, `icon*.svg`). Regenerate with `npm run build`; never edit by hand.
- `scripts/build.mjs` — esbuild bundling + inlining.
- `tests/` — `node --test` suite; `tests/helpers/fake-ninocut.mjs` is a fake
  CLI speaking `ninocut.cli/v1` used by the service/server tests.
- `.agents/plugins/marketplace.json` — repo marketplace pointing at
  `./plugins/ninocut`.

## Commands

```powershell
npm install
npm run build       # bundles server.js + app.html into plugins/ninocut/dist
npm run typecheck   # tsc --noEmit (TypeScript 7 / tsgo)
npm test            # node --test tests/  (needs dist for the manifest/server tests)
npm run verify      # build + typecheck + test
```

## Rules

- Keep `PLUGIN_VERSION` in `src/shared/constants.ts`, `package.json`,
  `plugins/ninocut/plugin.json` and `.codex-plugin/plugin.json` in sync; bump
  them together and add a `CHANGELOG.md` entry.
- `dist/` is part of the deliverable: run `npm run build` and commit the result
  whenever `src/` or the build script changes.
- Tests run on Windows and Linux in CI. Avoid shelling out to OS-specific
  tools in tests; use `tests/helpers/fake-ninocut.mjs` (spawned through
  `process.execPath` because the runner maps `.mjs` binaries to Node).
- Never log, print or return NinoCut AI provider API keys. `buildStatus` only
  reports `hasApiKey`.
- Do not emit `ninocut plugin list --json` output raw into model context (it is
  tens of megabytes); filter in code.
- NinoCut CLI rules that shaped this code: every command uses `--json` and
  returns one `ninocut.cli/v1` envelope; one live session per canonical folder;
  sessions started by this server pass `--no-limit` and are the only ones
  stopped on shutdown; sessions started elsewhere are adopted and left running.
- The skill's refreshed upstream skills live in the plugin state folder at
  runtime, not in this repository. Do not vendor the huge upstream
  `editor-cli` skill here.
- Host-specific panel APIs: `ui/update-model-context` via
  `OpenAIExtensions.modelContext.update` and `ui/message` via
  `OpenAIExtensions.message.send(..., _meta: { "openai/message": { target:
  "active", send: false } })`.
- New panel behavior belongs in `src/app/main.ts` + `attach.ts`, with pure
  logic in `attach.ts` so `tests/attach.test.mjs` can cover it without a
  browser. Keep the demo bridge (`demo.ts`) in sync with the tool contract.
- Skill content lives in `plugins/ninocut/skills/ninocut/`; it must stay
  consistent with the tool names, context schema and TTS commands it
  documents.