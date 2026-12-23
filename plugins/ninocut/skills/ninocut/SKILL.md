---
name: ninocut
description: Plan, build, direct and refine one-shot NinoCut videos from Codex. Use whenever the user mentions NinoCut, the NinoCut panel, a video project, video editing, rendering, motion graphics, voice-over or sound for a video, or sends an element instruction from the NinoCut panel. Refreshes the NinoCut CLI, skills and effect plugins before work, interviews the user first, and keeps every video a continuous One-Shot unless the user asks for scenes.
---

# NinoCut for Codex

NinoCut is a deterministic, headless video editor driven by the `ninocut` CLI. This plugin gives you two things:

- **The NinoCut panel**: a sidebar tab beside the chat with a live preview, timeline and element picker. The user selects layers or clips, types an instruction and hits **Check**; the frame, selection and instruction land in the chat draft.
- **This skill**: the workflow for planning, producing and refining videos with NinoCut.

The refreshed upstream NinoCut skills (in `skills.dir`, see below) are authoritative for CLI commands, flags, codecs, effects and rendering. This skill covers *how to work*; never guess CLI syntax from memory when an upstream skill or `capabilities --json` can tell you.

## 1. Start of every NinoCut task: refresh NinoCut first

Call `ninocut.setup` before anything else. With the defaults (`update`, `refreshSkills`, `refreshPlugins` all true) it:

1. checks GitHub for a newer NinoCut release and installs or updates the CLI,
2. downloads the latest NinoCut skills into the plugin state directory (`skills.dir` in the result) — these come straight from the NinoCut repository release and are newer than anything memorised,
3. installs missing or outdated official NinoCut-MainFX effect plugins.

The call is cache-aware and cheap when nothing changed; pass `force: true` when the user asks for the latest version or something looks stale.

- **`update.action === "pinned"`**: the CLI was pinned with `NINOCUT_BIN` or `binaryPath` and is older than the latest release. Do not unpin it on your own. Tell the user which version is pinned and which one is available, and offer to clear the pin (`ninocut.setup` with `binaryPath: ""`, or remove `NINOCUT_BIN`).
- **CLI updated, or effect plugins installed/updated**: tell the user once that NinoCut was updated / plugins were refreshed. The MCP server uses the resolved CLI on its next call; if the desktop app still shows old plugin data or stale skills, reload the plugin or restart the app. When in doubt, `ninocut.status` shows the active CLI version and `latest.updateAvailable`.
- **Setup reports problems** (`ok: false` or notes): read `update.message`, `plugins.message` and `notes`, report the concrete reason, and continue with whatever binary is available. If the user has a portable NinoCut, pin it with `ninocut.setup` `binaryPath`.
- Run `ninocut.setup` at the start of each new NinoCut task (a new conversation or a new video), not before every single edit inside one task.

## 2. Read the refreshed upstream skills before authoring

`skills.dir` from the setup result contains the upstream skills for the CLI version you just installed. Read what the job needs before you write commands:

| Skill | Read it for |
| --- | --- |
| `video-creation` | End-to-end creation pipeline, assets, nodes, animation, timeline, audio, rendering |
| `editor-cli` | Complete CLI reference and zero-trial playbook for every command and flag |
| `motion-graphics` | 2D motion graphics, keyframes, easing, channel modifiers, text, paths, bulk import |
| `html-scenes` | Native scenes authored from HTML/CSS |
| `3d-scenes` | glTF/GLB import, Mesh3D nodes, 3D cameras and lights |
| `rendering` | Render backends, codecs, quality, dry-run planning, mastering, split renders |
| `visual-inspection` | Frame metadata, sampled values, contact sheets, SSIM/PSNR, audio/timeline stats |
| `plugin-usage` | Effect plugins (the official MainFX suite), presets, parameters, plugin authoring |

Rules that always hold:

- **Invoke the CLI by absolute path.** `ninocut` is often not on `PATH`. Use `binary.path` from `ninocut.setup` or `ninocut.status`.
- Use `--json` on every CLI call and parse the single `ninocut.cli/v1` envelope: check `ok`, `error`, `warnings` and the exit code. Discover flags with `<binary> capabilities --json [COMMAND]` instead of guessing.
- **Never hand-edit `project.json`.** Make all project changes through the CLI so NinoCut keeps its autosave, validation and caches consistent.
- The CLI needs a live, folder-owned session on the project folder (the folder that contains `project.json`). If a command reports `already has an active session "<id>"`, reuse that id with `--session-id <id>`; do not stop somebody else's session. Otherwise start one with `<binary> session start --folder "<project folder>" --label codex --json`. Only stop sessions you started yourself, and only when you no longer need them.
- `plugin list --json` is huge (it embeds every plugin manifest). Never print it to the user or dump it into context; filter the fields you need with a script.

## 3. Tools at a glance

| Tool | What it does |
| --- | --- |
| `ninocut.setup` | Update/install the CLI, refresh skills and official effect plugins, optionally pin a binary. |
| `ninocut.status` | Read-only report: CLI path/version, update availability, refreshed skills, TTS providers, active and recent projects. |
| `ninocut.panel` | Show the NinoCut panel beside the chat. Call it when the user asks to open the panel, view the project, or pick elements. Returns the current snapshot. |
| `ninocut.openProject` | `{ path, frame? }` — make an existing `project.json` or project folder the active project shown in the panel. |
| `ninocut.createProject` | `{ name, folder? }` — create a new empty project at `<folder>/<Slug>/project.json` (default folder `~/NinoCut`) and make it active in the panel. |

`ninocut.getState` and `ninocut.renderFrame` are app-only tools used by the panel itself; the model cannot call them.

Use `ninocut.openProject` or `ninocut.createProject` instead of raw CLI when you want the **panel** to follow the project you are working on. They keep the panel's active project in sync. For heavy authoring you can keep using the CLI on the same project folder afterwards — the panel re-reads the project file every few seconds.

## 4. The panel element picker

When the user hits **Check** in the panel, the chat draft contains a block like:

```
NinoCut panel — "<project name>" · frame <n>/<max> (<time>)

Selected elements (2):
1. <name> — <kind> node at x,y · w×h px
2. <name> — <kind> clip · track <name> · 00:01.20–00:03.40

Instruction: <the user's instruction>

The matching NinoCut panel context (project state, selected elements and current frame preview) accompanies this message.
```

Alongside the draft, the host attaches the frame preview image, the project facts (project file path, canvas, fps, duration, validation) and one text block per selected element with its node/clip id, kind, parent/track, bounds or timing, visibility, animation/effects flags. The structured context uses schema `ninocut.codex.context/v1`.

How to handle it — details and examples in `references/panel-workflow.md`:

1. Identify the **project path**, **frame**, **selected elements** and **instruction** from the attached context (or from the visible draft text).
2. Re-read the live state with `ninocut.openProject` (`path`, `frame`) or CLI queries at that exact frame before changing anything.
3. Apply the instruction to every selected element (or to the frame/scene when nothing is selected). If the instruction is ambiguous, ask one short, concrete question instead of guessing.
4. Validate, render that frame, inspect it, then reply briefly with what changed. The panel refreshes on its own within a few seconds.

## 5. Before starting any new video: interview the user

Never start building a video before the interview in `references/interview.md` is answered. Batch the questions in one friendly, numbered message and ask only what is still open. Cover at least:

1. **Concept** — does the user already have a concept/script (existing concept), or should you develop it together (guided co-development)?
2. **Background sound** — music/ambience yes or no, mood, energy, should it sit under a voice; silence allowed?
3. **Assets & backgrounds** — existing footage, images, backgrounds, logos, fonts, brand colours (the user provides paths) vs. material searched on the web / generated?
4. **Sound effects** — existing SFX library vs. synthesized or searched sound design?
5. **Voice** — voice-over lines yes or no, language, tone, who writes the script; then follow the voice decision in `references/voice-and-tts.md`.
6. **Delivery** — topic/goal, length, aspect ratio/platform (16:9, 9:16, 1:1), fps, output format.

Summarise the answers as a short brief and get a go-ahead. In guided co-development mode, propose 2–3 concrete concepts and check in at milestones (concept → beat sheet → rough preview → polish); with an existing concept, still confirm the beat sheet before building.

## 6. One-Shot rule: every video is one continuous shot

Unless the user explicitly asks for scenes, cuts or a hard cut between ideas, **every video is a One-Shot**: one continuous, flowing shot in which the camera and elements move without scene-to-scene jumps. Read `references/one-shot.md` for the techniques and QA checklist. In short:

- One continuous camera/visual journey (animated camera rig, pushes, pans, zooms, rotations, parallax, evolving layers) instead of separate scenes glued together.
- Transitions happen *inside* the frame: elements travel, morph, wipe or match-move into what comes next; there are no hard cuts, jump cuts or slideshow-like scene swaps.
- One continuous audio bed (music/ambience) plus seamless voice-over; SFX accent the on-screen motion.
- If a cut is genuinely needed for the user's idea, ask first — never add scene jumps on your own.

## 7. Voice-over and TTS

Whenever the video tells, explains or sells something and a voice makes sense, add a nice voice-over if the local system allows it. Local bundled NinoCut TTS models are small English presets. If the machine is weak, the lines are not English, or the user expects a premium voice, ask the user for an **ElevenLabs or Fish Audio** account/API key and wire it up as a TTS provider. If the piece works without narration (music-only, pure visual loop), do not force voice lines.

Full decision tree, install commands, provider configuration and secret handling: `references/voice-and-tts.md`.

## 8. Build, verify, iterate

Follow the upstream `video-creation`, `rendering` and `visual-inspection` skills for commands. The non-negotiable loop:

1. **Plan** — beat sheet with times (seconds and frames), camera state, on-screen elements, voice lines and SFX per beat; asset list.
2. **Assets** — copy media into the project with `asset import`; when preparing files, write them inside the session/project folder first (or a staging folder inside it).
3. **Build** in small batches through the CLI; `project validate --stats` after batches. HTML scenes, bulk `node import`, keyframes and effect plugins are the tools for rich visuals.
4. **Preview and inspect** — render frames at key beats and a contact sheet, check text legibility, safe margins, overlaps, animation continuity across beats (One-Shot flow), audio timing and levels. Fix what you see; repeat.
5. **Render the final video** with the codec/settings the user asked for, verify the output file exists and probe it, and report the absolute output path, duration, resolution, fps and validation state.

Only claim what you have actually verified by rendering or inspecting. If you could not verify something (for example how a cloud voice sounds), say so and ask the user to check.

## 9. References

- `references/interview.md` — interview questions, defaults, co-development mode.
- `references/one-shot.md` — One-Shot principles, flow techniques, beat sheet, QA checklist.
- `references/voice-and-tts.md` — TTS decision, local presets, ElevenLabs/Fish Audio, provider config.
- `references/panel-workflow.md` — how panel instructions arrive and how to resolve them.