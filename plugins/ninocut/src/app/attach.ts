/**
 * Pure helpers that turn a panel snapshot plus the user's selection and
 * instruction into chat-composer text and structured model context blocks.
 * Kept free of DOM and MCP-App imports so they can be unit tested directly.
 */
import type { ContentBlock } from "@modelcontextprotocol/sdk/types.js";
import { CONTEXT_SCHEMA, PANEL_SCHEMA, PLUGIN_DISPLAY_NAME } from "../shared/constants.ts";
import type {
  ClipInfo,
  FrameRate,
  NodeInfo,
  PanelSnapshot,
  ProjectSummary,
  SelectionTarget,
} from "../shared/contracts.ts";

export type ResolvedSelection = {
  key: string;
  target: SelectionTarget;
  /** Element name, e.g. layer name or clip name. */
  title: string;
  /** One-line descriptor, e.g. "text node · bounds 10,20 300×80 px". */
  subtitle: string;
  /** Multi-line detail shared with the model. */
  text: string;
};

export type ContextImage = { data: string; mimeType: string };

export function frameRateValue(rate: FrameRate | null | undefined): number {
  if (!rate || !Number.isFinite(rate.numerator) || !Number.isFinite(rate.denominator) || rate.denominator <= 0) return 30;
  const value = rate.numerator / rate.denominator;
  return value > 0 ? value : 30;
}

export function clampFrame(frame: number, frameCount: number): number {
  const max = Math.max(0, Math.floor(frameCount) - 1);
  const value = Number.isFinite(frame) ? Math.floor(frame) : 0;
  return Math.max(0, Math.min(max, value));
}

/** mm:ss.cc clock for a time in seconds. */
export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00.00";
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  return String(minutes).padStart(2, "0") + ":" + rest.toFixed(2).padStart(5, "0");
}

/** Ruler label that drops the fractional part for coarse tick steps. */
export function formatRulerLabel(seconds: number, step: number): string {
  if (step >= 1) {
    const whole = Math.round(seconds);
    return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
  }
  return formatClock(seconds);
}

export function selectionKey(target: SelectionTarget): string {
  return target.kind === "node" ? "node:" + target.id : "clip:" + target.trackId + ":" + target.id;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function trimNumber(value: number): string {
  const rounded = round(value, 2);
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

export function findNode(snapshot: PanelSnapshot, id: string): NodeInfo | null {
  return snapshot.nodes.find((node) => node.id === id) || null;
}

export function findClip(snapshot: PanelSnapshot, trackId: string, clipId: string): ClipInfo | null {
  for (const track of snapshot.tracks) {
    if (track.id !== trackId) continue;
    const clip = track.clips.find((item) => item.id === clipId);
    if (clip) return clip;
  }
  return null;
}

export function describeNode(node: NodeInfo, project: ProjectSummary, frame: number): ResolvedSelection {
  const boundsText = node.bounds
    ? "x=" + trimNumber(node.bounds.x) + ", y=" + trimNumber(node.bounds.y) + ", width=" + trimNumber(node.bounds.width) + ", height=" + trimNumber(node.bounds.height) + " px"
    : "not available";
  const subtitleParts = [node.kind + " node"];
  if (node.bounds) subtitleParts.push("at " + trimNumber(node.bounds.x) + "," + trimNumber(node.bounds.y) + " · " + trimNumber(node.bounds.width) + "×" + trimNumber(node.bounds.height) + " px");
  if (!node.visible) subtitleParts.push("hidden");
  const text = [
    'Layer "' + node.name + '" (id: ' + node.id + ", kind: " + node.kind + ")",
    "- parent: " + (node.parent || "root") + "; children: " + node.childCount,
    "- world bounds at frame " + frame + " (canvas " + project.width + "x" + project.height + "): " + boundsText,
    "- visible: " + (node.visible ? "yes" : "no") + "; opacity: " + trimNumber(node.opacity),
    "- animated: " + (node.animated ? "yes" : "no") + "; effects: " + (node.hasEffects ? "yes" : "no") + "; masks: " + (node.hasMasks ? "yes" : "no"),
    "- project: " + project.name + " (" + project.path + "); frame " + frame + " of " + Math.max(0, project.durationFrames - 1),
  ].join("\n");
  return {
    key: selectionKey({ kind: "node", id: node.id }),
    target: { kind: "node", id: node.id },
    title: node.name,
    subtitle: subtitleParts.join(" · "),
    text,
  };
}

export function describeClip(clip: ClipInfo, mutedTrack: boolean, duration: number): ResolvedSelection {
  const end = clip.start + clip.duration;
  const subtitleParts = [clip.kind + " clip", "track " + clip.trackName, formatClock(clip.start) + "–" + formatClock(end)];
  if (clip.muted || mutedTrack) subtitleParts.push("muted");
  const text = [
    'Timeline clip "' + clip.name + '" (id: ' + clip.id + ", kind: " + clip.kind + ")",
    '- track: "' + clip.trackName + '" (id: ' + clip.trackId + "); track muted: " + (mutedTrack ? "yes" : "no") + "; clip muted: " + (clip.muted ? "yes" : "no"),
    "- start: " + trimNumber(clip.start) + "s; duration: " + trimNumber(clip.duration) + "s; end: " + trimNumber(end) + "s (timeline duration " + trimNumber(duration) + "s)",
    "- source in: " + trimNumber(clip.sourceIn) + "s; speed: " + trimNumber(clip.speed) + "x; gain: " + trimNumber(clip.gain),
    "- fade in: " + trimNumber(clip.fadeIn) + "s; fade out: " + trimNumber(clip.fadeOut) + "s",
    "- asset: " + (clip.asset || "none"),
  ].join("\n");
  return {
    key: selectionKey({ kind: "clip", id: clip.id, trackId: clip.trackId }),
    target: { kind: "clip", id: clip.id, trackId: clip.trackId },
    title: clip.name,
    subtitle: subtitleParts.join(" · "),
    text,
  };
}

/** Resolve selection targets against the snapshot, dropping missing elements. */
export function resolveSelection(snapshot: PanelSnapshot, selection: SelectionTarget[]): ResolvedSelection[] {
  if (!snapshot.project) return [];
  const project = snapshot.project;
  const resolved: ResolvedSelection[] = [];
  const seen = new Set<string>();
  for (const target of selection) {
    const key = selectionKey(target);
    if (seen.has(key)) continue;
    if (target.kind === "node") {
      const node = findNode(snapshot, target.id);
      if (!node) continue;
      seen.add(key);
      resolved.push(describeNode(node, project, snapshot.frame));
    } else {
      const clip = findClip(snapshot, target.trackId, target.id);
      if (!clip) continue;
      const track = snapshot.tracks.find((item) => item.id === target.trackId);
      seen.add(key);
      resolved.push(describeClip(clip, track?.muted === true, project.duration));
    }
  }
  return resolved;
}

export function buildProjectContextText(snapshot: PanelSnapshot): string {
  const project = snapshot.project;
  if (!project) return "";
  const fps = frameRateValue(project.frameRate);
  const frame = snapshot.frame;
  const lines = [
    PLUGIN_DISPLAY_NAME + " project: " + project.name,
    "Project file: " + project.path,
    "Canvas: " + project.width + "x" + project.height + " px at " + project.fpsText + " fps; duration " + trimNumber(project.duration) + "s (" + snapshot.frameCount + " frames)",
    "Current frame: " + frame + " of " + Math.max(0, snapshot.frameCount - 1) + " (" + formatClock(frame / fps) + " at " + trimNumber(fps) + " fps for preview)",
    "Timeline: " + (project.hasTimeline ? project.timeline.tracks + " track(s), " + project.timeline.clips + " clip(s)" : "none (scene animation only)"),
    "Validation: " + (project.validation.valid ? "valid" : "invalid") + " (" + project.validation.errors + " error(s), " + project.validation.warnings + " warning(s))",
    PLUGIN_DISPLAY_NAME + " CLI version: " + (snapshot.ninocutVersion || "unknown") + "; panel: " + snapshot.panelVersion,
  ];
  if (project.validation.diagnostics.length > 0) {
    lines.push("Validation diagnostics:");
    for (const diagnostic of project.validation.diagnostics.slice(0, 8)) {
      lines.push("- " + (diagnostic.severity || "info") + (diagnostic.code ? " [" + diagnostic.code + "]" : "") + ": " + (diagnostic.message || ""));
    }
  }
  return lines.join("\n");
}

/** Blocks shared through ui/update-model-context for the active selection and frame. */
export function buildModelContextContent(
  snapshot: PanelSnapshot,
  selection: ResolvedSelection[],
  instruction: string,
  image?: ContextImage,
): ContentBlock[] {
  if (snapshot.state !== "ready" || !snapshot.project) return [];
  const project = snapshot.project;
  const panelGroup = { title: PLUGIN_DISPLAY_NAME + " panel" };
  const blocks: ContentBlock[] = [];
  if (image && image.data) {
    blocks.push({
      type: "image",
      data: image.data,
      mimeType: image.mimeType || "image/png",
      _meta: {
        "openai/group": panelGroup,
        "openai/title": "Frame " + snapshot.frame + " — " + project.name,
        "openai/description": "Preview of frame " + snapshot.frame + " of " + snapshot.frameCount,
      },
    });
  }
  blocks.push({
    type: "text",
    text: buildProjectContextText(snapshot),
    _meta: {
      "openai/group": panelGroup,
      "openai/title": project.name + " (NinoCut project)",
      "openai/description": project.width + "x" + project.height + " · " + project.fpsText + " fps · " + formatClock(project.duration),
    },
  });
  for (const item of selection) {
    blocks.push({
      type: "text",
      text: item.text,
      _meta: {
        "openai/group": { title: "Selected " + PLUGIN_DISPLAY_NAME + " elements" },
        "openai/title": item.title,
        "openai/description": item.subtitle,
      },
    });
  }
  const trimmed = instruction.trim();
  if (trimmed) {
    blocks.push({
      type: "text",
      text: "User instruction: " + trimmed,
      _meta: {
        "openai/group": { title: "Instruction" },
        "openai/title": "Requested change",
        "openai/description": "The user's instruction for the selected elements",
      },
    });
  }
  return blocks;
}

/** Visible text placed into the active chat draft (ui/message with send:false). */
export function buildMessageText(snapshot: PanelSnapshot, selection: ResolvedSelection[], instruction: string): string {
  const project = snapshot.project;
  if (!project) return instruction.trim();
  const fps = frameRateValue(project.frameRate);
  const lines: string[] = [];
  lines.push(
    PLUGIN_DISPLAY_NAME + " panel — “" + project.name + "” · frame " + snapshot.frame + "/" + Math.max(0, snapshot.frameCount - 1) + " (" + formatClock(snapshot.frame / fps) + ")",
  );
  lines.push("");
  if (selection.length > 0) {
    lines.push(selection.length === 1 ? "Selected element:" : "Selected elements (" + selection.length + "):");
    selection.forEach((item, index) => {
      lines.push(index + 1 + ". " + item.title + " — " + item.subtitle);
    });
  } else {
    lines.push("No element selected: applies to the current frame of the project.");
  }
  const trimmed = instruction.trim();
  if (trimmed) {
    lines.push("");
    lines.push("Instruction: " + trimmed);
  }
  lines.push("");
  lines.push("The matching NinoCut panel context (project state, selected elements and current frame preview) accompanies this message.");
  return lines.join("\n");
}

/** Structured context shared through ui/update-model-context. */
export function buildContextStructuredContent(
  snapshot: PanelSnapshot,
  selection: ResolvedSelection[],
  instruction: string,
  now: string = new Date().toISOString(),
): Record<string, unknown> {
  const project = snapshot.project;
  const trimmed = instruction.trim();
  return {
    schema: CONTEXT_SCHEMA,
    panelSchema: PANEL_SCHEMA,
    project: project
      ? {
          name: project.name,
          path: project.path,
          folder: project.folder,
          width: project.width,
          height: project.height,
          fps: project.fpsText,
          frameRate: frameRateValue(project.frameRate),
          duration: project.duration,
          durationFrames: project.durationFrames,
          hasTimeline: project.hasTimeline,
          sceneHash: project.sceneHash,
          validation: {
            valid: project.validation.valid,
            errors: project.validation.errors,
            warnings: project.validation.warnings,
          },
        }
      : null,
    frame: snapshot.frame,
    frameCount: snapshot.frameCount,
    selection: selection.map((item) => ({ target: item.target, title: item.title, subtitle: item.subtitle })),
    instruction: trimmed || null,
    attachedAt: now,
  };
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** Small SVG thumbnail used as openai/thumbnail on element blocks (optional). */
export function elementThumbnailSvg(label: string, accent = "#FF4533"): string {
  const text = escapeXml(label.trim().slice(0, 3).toUpperCase() || "NC");
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
    '<rect width="64" height="64" rx="14" fill="#141418"/>' +
    '<rect x="0.75" y="0.75" width="62.5" height="62.5" rx="13.25" fill="none" stroke="' + accent + '" stroke-opacity="0.65" stroke-width="1.5"/>' +
    '<text x="32" y="33" text-anchor="middle" dominant-baseline="central" font-family="Inter, Segoe UI, sans-serif" font-size="' + (text.length > 2 ? 20 : 26) + '" font-weight="700" fill="#FFFFFF">' + text + "</text>" +
    "</svg>";
  return "data:image/svg+xml," + encodeURIComponent(svg);
}
