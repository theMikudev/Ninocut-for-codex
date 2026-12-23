# Working with the NinoCut panel

The panel is the user's pointing device. It shows the active project (preview on top, timeline at the bottom, Elements tab), lets the user click layers in the preview or clips/elements in the lists, type an instruction and press **Check**. The host then places the frame, selection and instruction into the active chat draft. The user still sends the message with Enter — until then it is only a draft.

## What arrives in the chat

A panel message contains two parts.

**1. Visible draft text** (built by the panel):

```
NinoCut panel — "Launch Video" · frame 120/239 (00:04.00)

Selected elements (2):
1. Hero Card — image node at 364.8,225.6 · 590.4×332 px
2. Voiceover — Hook — audio clip · track Dialogue · 00:00.20–00:02.80

Instruction: this element needs motion blur

The matching NinoCut panel context (project state, selected elements and current frame preview) accompanies this message.
```

If nothing is selected, the line reads `No element selected: applies to the current frame of the project.`

**2. Attached model context** (sent through `ui/update-model-context`, so it may appear as context blocks rather than plain prose):

- an **image** of the rendered preview frame (`Frame <n> - <project>`),
- a **project block**: `NinoCut project: <name>`, `Project file: <absolute path to project.json>`, canvas size, fps, duration in seconds and frames, current frame + preview clock, timeline facts, validation status/diagnostics, CLI version,
- **one block per selected element**:
  - node/layer: `Layer "<name>" (id: <node id>, kind: <kind>)`, parent, children, world bounds at the frame (x, y, width, height in project pixels on the canvas), visibility, opacity, animated/effects/masks flags, project + frame;
  - timeline clip: `Timeline clip "<name>" (id: <clip id>, kind: <kind>)`, track name/id, mute flags, start/duration/end in seconds, source-in, speed, gain, fade in/out, asset,
- an **instruction block**: `User instruction: <text>`.

Structured context, when the host exposes it, uses schema `ninocut.codex.context/v1` with `project` (path, name, folder, width, height, fps, frameRate, duration, durationFrames, hasTimeline, sceneHash, validation), `frame`, `frameCount`, `selection[]` (`target: { kind: "node", id } | { kind: "clip", id, trackId }`, `title`, `subtitle`), `instruction`, `attachedAt`.

Frame numbers are panel frames: `frame / fps` = seconds. With a timeline, the panel clock uses the timeline's frame rate; without one it uses the project scene fps.

## How to resolve an instruction

1. **Read the context carefully.** Identify the project file path, the frame, every selected element (names *and* ids) and the instruction. If both structured context and visible text exist, prefer the structured values (ids, path, frame).
2. **Refresh the live state before acting.** The user may have edited since the panel's snapshot, or the panel's active project may differ. Call `ninocut.openProject` with `{ "path": <project file>, "frame": <frame> }` — it makes that project active for the panel and returns the current snapshot (project facts, nodes at that frame, timeline tracks/clips). For deeper inspection use CLI queries with the project folder session:
   - `<binary> node query --project <project.json> --frame <frame> --session-id <id> --json`
   - `<binary> timeline info --project <project.json> --session-id <id> --json` and the timeline clip commands from `editor-cli`
   - `<binary> animation clip list ...` / `animation evaluate ...` for existing motion.
   Remember: if a CLI call reports `already has an active session "<id>"`, reuse that id.
3. **Map the instruction to the selected elements.**
   - *"this element needs motion blur"* with a node selected → add the appropriate effect/blur to that node (find the right effect in the installed plugins via `plugin-usage` and the plugin's capabilities; motion blur can be the dedicated effect or animated blur driven by speed — follow what the installed plugin actually offers) or animate the blur channel, then verify at a frame with fast motion.
   - *"this element needs motion blur"* with a clip or with no selection → decide scope: a clip selection means that clip (its filter/effect chain); no selection means the frame/scene. If the scope is unclear and the change is large, ask one short question.
   - timing/pace instructions on a clip → timeline clip update (trim, move, fades, speed, gain).
   - text/copy/colour/size/position instructions on a layer → node update, keeping the node id.
   - audio instructions → clip/track gain, ducking, or replacement asset as requested.
   - several selected elements → apply to each one (a node and a clip can both be selected; treat each by its own kind).
   Keep edits minimal and scoped: do not restyle or restructure unrelated elements of the user's project.
4. **Make the change through the CLI** following the refreshed upstream skills (`editor-cli`, `motion-graphics`, `plugin-usage`, `rendering`). Never hand-edit `project.json`. After edits, run `project validate` — do not leave new errors in the project.
5. **Verify visually at the same frame.** Render the frame (`render start ... --frame <frame>` / the CLI preview flow in `rendering`), compare it with the attached preview image, and check other frames when the change is animated (start/mid/end of the motion). Only then tell the user it is done.
6. **Reply concisely**: what you changed (element name + id, effect/parameter/keyframes, time range), the frame(s) you verified, validation state, and anything the user should decide (e.g. "blur strength feels subtle — want it stronger?"). The panel polls the project every few seconds and refreshes on focus; the user can also press the refresh button in the panel's top bar.

## Good panel etiquette

- If the instruction is ambiguous for a specific element ("make it pop", "fix this", "faster" with no clear object), ask one concrete question with your best guess as an option ("Should the Hero Card scale from 90% to 100% over 0.4 s at 1.3 s?") rather than guessing.
- Distinguish **"this element"** (the selected node/clip) from the whole video; never apply a selected-element instruction to the whole project silently.
- The panel message is a draft the user confirmed with Check — treat its instruction as the user's request. If the attached preview and the live project disagree, trust the live project and mention the difference.
- If the panel shows "No project open" when you need one, create one with `ninocut.createProject` or open the existing project with `ninocut.openProject`; the panel then shows it.
- After a larger change, you may call `ninocut.openProject` again with the project file and the best frame so the panel is aligned on that project; the user keeps their current frame during normal polling.
- Do not tell the user to click Check for edits you can just make yourself; the panel is for pointing and confirming intent.