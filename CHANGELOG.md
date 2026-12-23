# Changelog

All notable changes to NinoCut for Codex are documented here. This project
follows [Semantic Versioning](https://semver.org/).

## 0.1.0 — 2026-12-23

First release.

### Added

- **NinoCut panel** (thread entrypoint `ninocut.panel`, resource `ui://ninocut/panel`):
  live preview frame rendering, frame scrubbing and playback, timeline with
  tracks, clips and markers, Elements list, on-canvas element selection with
  hover/selection outlines, multi-select (Shift/Ctrl/Cmd-click), composer chips,
  and **Check** to attach the current frame, selected elements, project facts
  and instruction to the active chat via `ui/update-model-context` and a draft
  `ui/message` (`send: false`).
- **Model tools**: `ninocut.panel`, `ninocut.status`, `ninocut.setup`,
  `ninocut.openProject`, `ninocut.createProject`; app-only `ninocut.getState`
  and `ninocut.renderFrame`.
- **NinoCut setup**: installs or updates the NinoCut CLI from GitHub releases,
  refreshes the upstream NinoCut skills into the plugin state folder, installs
  or updates official NinoCut-MainFX effect plugins, supports pinning a binary.
- **Bundled skill** `ninocut`: refresh-first task flow, batched interview,
  One-Shot video rules, TTS decision guide (local bundled presets vs.
  ElevenLabs / Fish Audio on weak PCs), voice handling and the panel
  instruction workflow, with four references.
- **Session sharing**: deterministic per-project NinoCut sessions, adoption of
  existing live sessions, automatic recovery when a session vanished, and
  shutdown cleanup of owned sessions only.
- Monochrome MCP icons, composer icons, brand logos, repo marketplace entry,
  CI workflow and a Node test-suite (unit, attach, service/setup with a fake
  CLI, manifest consistency, and a stdio server end-to-end test).