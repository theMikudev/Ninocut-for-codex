import test from "node:test";
import assert from "node:assert/strict";
import {
  buildContextStructuredContent,
  buildMessageText,
  buildModelContextContent,
  buildProjectContextText,
  clampFrame,
  describeClip,
  describeNode,
  elementThumbnailSvg,
  formatClock,
  formatRulerLabel,
  frameRateValue,
  resolveSelection,
  selectionKey,
} from "../plugins/ninocut/src/app/attach.ts";
import { createDemoBridge, demoSnapshot } from "../plugins/ninocut/src/app/demo.ts";
import { sampleSnapshot } from "./helpers/fixtures.mjs";

const snapshot = sampleSnapshot({ frame: 72 });
const project = snapshot.project;

test("frame helpers clamp, format clocks and ruler labels", () => {
  assert.equal(frameRateValue({ numerator: 30000, denominator: 1001 }), 30000 / 1001);
  assert.equal(frameRateValue({ numerator: 30, denominator: 0 }), 30);
  assert.equal(frameRateValue(null), 30);
  assert.equal(clampFrame(-5, 240), 0);
  assert.equal(clampFrame(999, 240), 239);
  assert.equal(clampFrame(12.7, 240), 12);
  assert.equal(clampFrame(5, 0), 0);
  assert.equal(formatClock(0), "00:00.00");
  assert.equal(formatClock(72.5), "01:12.50");
  assert.equal(formatClock(3661.236), "61:01.24");
  assert.equal(formatClock(-2), "00:00.00");
  assert.equal(formatRulerLabel(0, 1), "0:00");
  assert.equal(formatRulerLabel(65, 1), "1:05");
  assert.equal(formatRulerLabel(65, 5), "1:05");
  assert.equal(formatRulerLabel(2.5, 0.5), "00:02.50");
  assert.equal(formatRulerLabel(0.25, 0.25), "00:00.25");
  assert.equal(formatRulerLabel(90, 1), "1:30");
});

test("selection keys are stable per target kind", () => {
  assert.equal(selectionKey({ kind: "node", id: "card" }), "node:card");
  assert.equal(selectionKey({ kind: "clip", id: "c1", trackId: "t1" }), "clip:t1:c1");
});

test("describeNode includes ids, bounds, flags and project file", () => {
  const node = snapshot.nodes[1];
  const described = describeNode(node, project, 72);
  assert.equal(described.key, "node:card");
  assert.deepEqual(described.target, { kind: "node", id: "card" });
  assert.equal(described.title, "Hero Card");
  assert.match(described.subtitle, /image node/);
  assert.match(described.subtitle, /590\.4×332 px/);
  assert.match(described.text, /Layer "Hero Card" \(id: card, kind: image\)/);
  assert.match(described.text, /- parent: backdrop; children: 0/);
  assert.match(described.text, /world bounds at frame 72 \(canvas 1920x1080\): x=364\.8, y=225\.6, width=590\.4, height=332 px/);
  assert.match(described.text, /- visible: yes; opacity: 1/);
  assert.match(described.text, /- animated: yes; effects: yes; masks: no/);
  assert.match(described.text, /Demo Reel \(C:\\videos\\Demo\\project\.json\); frame 72 of 239/);

  const hidden = describeNode(snapshot.nodes[2], project, 0);
  assert.match(hidden.subtitle, /hidden/);
  assert.match(hidden.text, /- visible: no; opacity: 0\.5/);

  const unnamed = describeNode({ ...node, name: "Bare", bounds: null }, project, 0);
  assert.match(unnamed.text, /not available/);
});

test("describeClip includes track, timing, gain, fades and asset", () => {
  const track = snapshot.tracks[1];
  const described = describeClip(track.clips[0], track.muted, project.duration);
  assert.equal(described.key, "clip:t-voice:c-voice");
  assert.deepEqual(described.target, { kind: "clip", id: "c-voice", trackId: "t-voice" });
  assert.equal(described.title, "Voiceover Hook");
  assert.match(described.subtitle, /audio clip · track Dialogue · 00:00\.20–00:02\.80 · muted/);
  assert.match(described.text, /Timeline clip "Voiceover Hook" \(id: c-voice, kind: audio\)/);
  assert.match(described.text, /- track: "Dialogue" \(id: t-voice\); track muted: yes; clip muted: yes/);
  assert.match(described.text, /- start: 0\.2s; duration: 2\.6s; end: 2\.8s \(timeline duration 8s\)/);
  assert.match(described.text, /- source in: 0s; speed: 1x; gain: 1\.2/);
  assert.match(described.text, /- fade in: 0\.1s; fade out: 0\.2s/);
  assert.match(described.text, /- asset: voice\.wav/);
});

test("resolveSelection keeps order, drops missing targets and dedupes", () => {
  const resolved = resolveSelection(snapshot, [
    { kind: "node", id: "card" },
    { kind: "clip", id: "c-voice", trackId: "t-voice" },
    { kind: "node", id: "missing" },
    { kind: "clip", id: "c-voice", trackId: "t-voice" },
    { kind: "clip", id: "c-open", trackId: "wrong-track" },
  ]);
  assert.deepEqual(
    resolved.map((item) => item.key),
    ["node:card", "clip:t-voice:c-voice"],
  );
  assert.deepEqual(resolveSelection({ ...snapshot, project: null }, [{ kind: "node", id: "card" }]), []);
});

test("buildModelContextContent attaches frame image, project facts, selection blocks and instruction", () => {
  const selection = resolveSelection(snapshot, [
    { kind: "node", id: "card" },
    { kind: "clip", id: "c-voice", trackId: "t-voice" },
  ]);
  const content = buildModelContextContent(snapshot, selection, "  this element needs motion blur  ", { data: "QUJD", mimeType: "image/png" });
  assert.equal(content.length, 5);
  const [image, projectBlock, nodeBlock, clipBlock, instruction] = content;
  assert.equal(image.type, "image");
  assert.equal(image.data, "QUJD");
  assert.equal(image.mimeType, "image/png");
  assert.equal(image._meta["openai/group"].title, "NinoCut panel");
  assert.equal(image._meta["openai/title"], "Frame 72 — Demo Reel");
  assert.equal(image._meta["openai/description"], "Preview of frame 72 of 240");

  assert.equal(projectBlock.type, "text");
  assert.equal(projectBlock._meta["openai/group"].title, "NinoCut panel");
  assert.equal(projectBlock.text, buildProjectContextText(snapshot));
  assert.match(projectBlock.text, /NinoCut project: Demo Reel/);
  assert.match(projectBlock.text, /Project file: C:\\videos\\Demo\\project\.json/);
  assert.match(projectBlock.text, /Canvas: 1920x1080 px at 30\/1 fps; duration 8s \(240 frames\)/);
  assert.match(projectBlock.text, /Current frame: 72 of 239 \(00:02\.40 at 30 fps for preview\)/);
  assert.match(projectBlock.text, /Timeline: 2 track\(s\), 2 clip\(s\)/);
  assert.match(projectBlock.text, /Validation: valid \(0 error\(s\), 1 warning\(s\)\)/);
  assert.match(projectBlock.text, /Validation diagnostics:\n- warning \[W001\]: Text is close to the edge\./);

  assert.equal(nodeBlock._meta["openai/group"].title, "Selected NinoCut elements");
  assert.equal(nodeBlock._meta["openai/title"], "Hero Card");
  assert.match(nodeBlock.text, /Layer "Hero Card"/);
  assert.equal(clipBlock._meta["openai/title"], "Voiceover Hook");
  assert.equal(instruction._meta["openai/group"].title, "Instruction");
  assert.equal(instruction.text, "User instruction: this element needs motion blur");

  // Without image, selection or instruction the payload shrinks accordingly.
  const bare = buildModelContextContent(snapshot, [], "   ");
  assert.equal(bare.length, 1);
  assert.equal(bare[0].type, "text");

  // Non-ready snapshots share nothing.
  assert.deepEqual(buildModelContextContent({ ...snapshot, state: "no-project", project: null }, selection, "x"), []);
});

test("buildMessageText and buildContextStructuredContent summarize the panel state", () => {
  const selection = resolveSelection(snapshot, [{ kind: "node", id: "card" }]);
  const text = buildMessageText(snapshot, selection, " add blur ");
  assert.match(text, /^NinoCut panel — “Demo Reel” · frame 72\/239 \(00:02\.40\)/);
  assert.match(text, /Selected element:\n1\. Hero Card — image node/);
  assert.match(text, /\nInstruction: add blur\n/);
  assert.match(text, /accompanies this message\./);

  const noSelection = buildMessageText(snapshot, [], "");
  assert.match(noSelection, /No element selected: applies to the current frame of the project\./);
  assert.equal(noSelection.includes("Instruction:"), false);
  assert.equal(noSelection.includes("Selected element"), false);

  const structured = buildContextStructuredContent(snapshot, selection, " add blur ", "2026-02-03T04:05:06.000Z");
  assert.equal(structured.schema, "ninocut.codex.context/v1");
  assert.equal(structured.panelSchema, "ninocut.codex.panel/v1");
  assert.equal(structured.frame, 72);
  assert.equal(structured.frameCount, 240);
  assert.equal(structured.instruction, "add blur");
  assert.equal(structured.attachedAt, "2026-02-03T04:05:06.000Z");
  assert.deepEqual(structured.selection, [{ target: { kind: "node", id: "card" }, title: "Hero Card", subtitle: selection[0].subtitle }]);
  assert.equal(structured.project.path, "C:\\videos\\Demo\\project.json");
  assert.equal(structured.project.frameRate, 30);
  assert.equal(structured.project.hasTimeline, true);
  assert.deepEqual(structured.project.validation, { valid: true, errors: 0, warnings: 1 });

  const empty = buildContextStructuredContent({ ...snapshot, state: "no-project", project: null }, [], "   ", "2026-01-01T00:00:00.000Z");
  assert.equal(empty.project, null);
  assert.equal(empty.instruction, null);
});

test("elementThumbnailSvg encodes a tiny escaped monogram", () => {
  const thumb = elementThumbnailSvg("a&b<c", "#123456");
  assert.ok(thumb.startsWith("data:image/svg+xml,"));
  const svg = decodeURIComponent(thumb.slice("data:image/svg+xml,".length));
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="64" height="64"/);
  assert.match(svg, /#123456/);
  assert.match(svg, />A&amp;B</);
  assert.equal(decodeURIComponent(elementThumbnailSvg("   ").slice("data:image/svg+xml,".length)).includes(">NC<"), true);
});

test("demoSnapshot produces a coherent synthetic project across frames", () => {
  const first = demoSnapshot(0);
  const later = demoSnapshot(120);
  const clamped = demoSnapshot(9999);
  assert.equal(first.schema, "ninocut.codex.panel/v1");
  assert.equal(first.state, "ready");
  assert.equal(first.frame, 0);
  assert.equal(later.frame, 120);
  assert.equal(clamped.frame, first.frameCount - 1);
  assert.equal(first.project.name, "Demo Reel");
  assert.equal(first.project.validation.errors, 0);
  assert.equal(first.project.validation.warnings, 1);
  assert.equal(first.nodes.length, 8);
  assert.equal(first.tracks.length, 4);
  assert.ok(first.nodes.some((node) => node.animated));
  assert.ok(first.tracks.reduce((total, track) => total + track.clips.length, 0) >= 8);
  assert.notDeepEqual(demoSnapshot(0).nodes, demoSnapshot(30).nodes);
  assert.notEqual(demoSnapshot(0).project.sceneHash, demoSnapshot(30).project.sceneHash);
  assert.equal(resolveSelection(first, [{ kind: "node", id: "n_hero" }, { kind: "clip", id: first.tracks[0].clips[0].id, trackId: first.tracks[0].id }]).length, 2);
});

test("createDemoBridge serves snapshots, renders SVG frames and records attachments", async () => {
  const bridge = createDemoBridge();
  assert.equal(bridge.kind, "demo");
  assert.equal(bridge.canUpdateContext(), true);
  assert.equal(bridge.canSendMessage(), true);

  const state = await bridge.callTool("ninocut.getState", { frame: 36 });
  assert.equal(state.ok, true);
  assert.equal(state.data.frame, 36);
  assert.equal(state.data.nodes.length, 8);

  const rendered = await bridge.callTool("ninocut.renderFrame", { frame: 36, width: 500 });
  assert.equal(rendered.ok, true);
  const image = rendered.content.find((block) => block.type === "image");
  assert.equal(image.mimeType, "image/svg+xml");
  assert.ok(image.data.length > 100);
  assert.equal(Buffer.from(image.data, "base64").toString("utf8").startsWith("<svg"), true);
  assert.equal(rendered.data.frame, 36);
  assert.equal(rendered.data.width, 500);
  assert.equal(rendered.data.projectWidth, 1920);
  assert.equal(rendered.data.projectHeight, 1080);
  assert.equal(rendered.data.sceneHash, demoSnapshot(36).project.sceneHash);

  const clamped = await bridge.callTool("ninocut.renderFrame", { frame: -10, width: 99999 });
  assert.equal(clamped.data.frame, 0);
  assert.equal(clamped.data.width, 1280);

  const unknown = await bridge.callTool("ninocut.unknown", {});
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /does not implement/);

  assert.equal(await bridge.updateModelContext({ content: [{ type: "text", text: "ctx" }], structuredContent: { a: 1 } }), true);
  assert.deepEqual(bridge.lastContext, { content: [{ type: "text", text: "ctx" }], structuredContent: { a: 1 } });
  assert.equal(await bridge.sendMessage({ role: "user", content: [{ type: "text", text: "draft" }], _meta: { "openai/message": { target: "active", send: false } } }), true);
  assert.deepEqual(bridge.lastDraft, { role: "user", content: [{ type: "text", text: "draft" }], _meta: { "openai/message": { target: "active", send: false } } });
});