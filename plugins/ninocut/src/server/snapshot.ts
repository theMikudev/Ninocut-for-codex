/**
 * Project snapshots for the NinoCut panel and preview frame rendering.
 *
 * A snapshot combines `project info`, `timeline info`, `node query` at the
 * requested frame, and `project validate`. Results are cached per project file
 * modification time, size, and frame.
 */
import fs from "node:fs";
import path from "node:path";
import { PANEL_SCHEMA, PLUGIN_VERSION } from "../shared/constants.ts";
import type {
  ClipInfo,
  FrameRate,
  MarkerInfo,
  NodeInfo,
  PanelSnapshot,
  ProjectSummary,
  Rect,
  RenderFrameInfo,
  TrackInfo,
  ValidationDiagnostic,
} from "../shared/contracts.ts";
import { ToolError, type NinocutService } from "./service.ts";
import type { Envelope } from "./ninocut.ts";

export const PREVIEW_SUBDIR = "codex-panel";
const PREVIEW_LIMIT = 24;
export const DEFAULT_PREVIEW_WIDTH = 640;
export const MAX_PREVIEW_PIXELS = 1280;

type SnapshotCacheEntry = { key: string; snapshot: PanelSnapshot };
const snapshotCaches = new WeakMap<NinocutService, Map<string, SnapshotCacheEntry>>();

function cacheFor(service: NinocutService): Map<string, SnapshotCacheEntry> {
  let cache = snapshotCaches.get(service);
  if (!cache) {
    cache = new Map();
    snapshotCaches.set(service, cache);
  }
  return cache;
}

export function rationalToSeconds(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const numerator = typeof record.numerator === "number" ? record.numerator : typeof record.num === "number" ? record.num : null;
    const denominator = typeof record.denominator === "number" ? record.denominator : typeof record.den === "number" ? record.den : null;
    if (numerator !== null && denominator !== null && denominator !== 0) return numerator / denominator;
    if (numerator !== null) return numerator;
  }
  return fallback;
}

export function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function parseFrameRate(value: unknown, fallback: FrameRate = { numerator: 30, denominator: 1 }): FrameRate {
  if (typeof value === "string") {
    const match = /^(\d+)(?:\/(\d+))?$/.exec(value.trim());
    if (match) return { numerator: Number(match[1]), denominator: match[2] ? Number(match[2]) || 1 : 1 };
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const numerator = asNumber(record.numerator ?? record.num, NaN);
    const denominator = asNumber(record.denominator ?? record.den, 1);
    if (Number.isFinite(numerator) && numerator > 0 && Number.isFinite(denominator) && denominator > 0) {
      return { numerator, denominator };
    }
  }
  return fallback;
}

export function frameRateValue(rate: FrameRate): number {
  return rate.denominator > 0 ? rate.numerator / rate.denominator : 30;
}

export function formatFrameRate(rate: FrameRate): string {
  const value = frameRateValue(rate);
  const rounded = Math.round(value * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

export function resolveProjectFile(input: string): string {
  const trimmed = String(input ?? "").trim().replace(/^"|"$/g, "");
  if (!trimmed) throw new ToolError("invalid_argument", "A project path is required.");
  let resolved = path.resolve(trimmed);
  try {
    if (fs.statSync(resolved).isDirectory()) resolved = path.join(resolved, "project.json");
  } catch {
    // Not present as given; the existence check below reports the missing path.
  }
  if (!fs.existsSync(resolved)) {
    throw new ToolError("project_not_found", "Project file not found: " + resolved);
  }
  try {
    if (!fs.statSync(resolved).isFile()) throw new Error("not a file");
  } catch {
    throw new ToolError("project_not_found", "Project path is not a file: " + resolved);
  }
  return resolved;
}

function parseRect(value: unknown): Rect | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const x = asNumber(record.x, NaN);
  const y = asNumber(record.y, NaN);
  const width = asNumber(record.width, NaN);
  const height = asNumber(record.height, NaN);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  return { x, y, width, height };
}

export function parseNodes(data: unknown): NodeInfo[] {
  const nodes = (data as { nodes?: unknown })?.nodes;
  if (!Array.isArray(nodes)) return [];
  const result: NodeInfo[] = [];
  for (const item of nodes) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id : null;
    if (!id) continue;
    const visible = record.effective_visible !== false && record.visible !== false;
    const opacity = asNumber(record.effective_opacity ?? record.opacity, 1);
    result.push({
      id,
      name: typeof record.name === "string" && record.name ? record.name : id,
      kind: typeof record.kind === "string" ? record.kind : "node",
      parent: typeof record.parent === "string" ? record.parent : null,
      bounds: parseRect(record.world_bounds),
      visible,
      opacity,
      animated: record.animated === true,
      hasEffects: record.has_effects === true || (Array.isArray(record.effects) && record.effects.length > 0),
      hasMasks: record.has_masks === true,
      childCount: asNumber(record.child_count, 0),
      anchorMode: typeof record.anchor_mode === "string" ? record.anchor_mode : null,
    });
  }
  return result;
}

export type ParsedTimeline = {
  exists: boolean;
  duration: number;
  durationFrames: number;
  frameRate: FrameRate | null;
  tracks: TrackInfo[];
  markers: MarkerInfo[];
  clipCount: number;
};

export function parseTimeline(data: unknown): ParsedTimeline {
  const record = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const exists = record.exists === true;
  const summary = (record.summary && typeof record.summary === "object" ? record.summary : {}) as Record<string, unknown>;
  const timeline = (record.timeline && typeof record.timeline === "object" ? record.timeline : null) as Record<string, unknown> | null;
  const rawTracks = timeline && Array.isArray(timeline.tracks) ? timeline.tracks : [];
  const tracks: TrackInfo[] = [];
  let clipCount = 0;
  for (const rawTrack of rawTracks) {
    if (!rawTrack || typeof rawTrack !== "object") continue;
    const track = rawTrack as Record<string, unknown>;
    const trackId = typeof track.id === "string" ? track.id : typeof track.name === "string" ? track.name : "track-" + tracks.length;
    const trackName = typeof track.name === "string" && track.name ? track.name : trackId;
    const trackKind = typeof track.kind === "string" ? track.kind : "track";
    const muted = track.muted === true;
    const clips: ClipInfo[] = [];
    const rawClips = Array.isArray(track.clips) ? track.clips : [];
    for (let index = 0; index < rawClips.length; index += 1) {
      const rawClip = rawClips[index];
      if (!rawClip || typeof rawClip !== "object") continue;
      const clip = rawClip as Record<string, unknown>;
      const id = typeof clip.id === "string" ? clip.id : "clip-" + index;
      clips.push({
        id,
        name: typeof clip.name === "string" && clip.name ? clip.name : id,
        kind: typeof clip.kind === "string" ? clip.kind : trackKind,
        trackId,
        trackName,
        asset: typeof clip.asset === "string" ? clip.asset : null,
        start: rationalToSeconds(clip.start, 0),
        duration: rationalToSeconds(clip.duration, 0),
        sourceIn: rationalToSeconds(clip.source_in, 0),
        speed: asNumber(clip.speed, 1),
        gain: asNumber(clip.gain, 1),
        fadeIn: rationalToSeconds(clip.fade_in, 0),
        fadeOut: rationalToSeconds(clip.fade_out, 0),
        muted,
      });
      clipCount += 1;
    }
    tracks.push({
      id: trackId,
      name: trackName,
      kind: trackKind,
      muted,
      locked: track.locked === true,
      gain: asNumber(track.gain, 1),
      clips,
    });
  }
  const markers: MarkerInfo[] = [];
  const rawMarkers = timeline && Array.isArray(timeline.markers) ? timeline.markers : Array.isArray(summary.markers) ? summary.markers : [];
  for (const rawMarker of rawMarkers) {
    if (!rawMarker || typeof rawMarker !== "object") continue;
    const marker = rawMarker as Record<string, unknown>;
    const time = rationalToSeconds(marker.time ?? marker.at ?? marker.start, NaN);
    if (!Number.isFinite(time)) continue;
    markers.push({
      time,
      name: typeof marker.name === "string" ? marker.name : typeof marker.label === "string" ? marker.label : null,
    });
  }
  return {
    exists,
    duration: rationalToSeconds(summary.duration ?? timeline?.duration, 0),
    durationFrames: Math.round(asNumber(summary.duration_frames, 0)),
    frameRate: summary.frame_rate ? parseFrameRate(summary.frame_rate) : timeline?.frame_rate ? parseFrameRate(timeline.frame_rate) : null,
    tracks,
    markers,
    clipCount: Math.round(asNumber(summary.clips, clipCount)),
  };
}

export function sceneAnimationEnd(data: unknown): number {
  const clips = (data as { clips?: unknown })?.clips;
  if (!Array.isArray(clips)) return 0;
  let end = 0;
  for (const item of clips) {
    if (!item || typeof item !== "object") continue;
    const clip = (item as { clip?: unknown }).clip;
    if (!clip || typeof clip !== "object") continue;
    const record = clip as Record<string, unknown>;
    const start = rationalToSeconds(record.start, 0);
    const duration = rationalToSeconds(record.duration, 0);
    if (Number.isFinite(start) && Number.isFinite(duration)) {
      end = Math.max(end, start + duration);
    }
  }
  return end;
}

function parseDiagnostics(data: unknown): { valid: boolean; errors: number; warnings: number; diagnostics: ValidationDiagnostic[] } {
  const record = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const raw = Array.isArray(record.diagnostics) ? record.diagnostics : [];
  const diagnostics: ValidationDiagnostic[] = [];
  for (const item of raw.slice(0, 30)) {
    if (!item || typeof item !== "object") continue;
    const diagnostic = item as Record<string, unknown>;
    diagnostics.push({
      severity: typeof diagnostic.severity === "string" ? diagnostic.severity : null,
      code: typeof diagnostic.code === "string" ? diagnostic.code : null,
      message: typeof diagnostic.message === "string" ? diagnostic.message : null,
    });
  }
  return {
    valid: record.valid !== false,
    errors: Math.round(asNumber(record.errors, 0)),
    warnings: Math.round(asNumber(record.warnings, 0)),
    diagnostics,
  };
}

function errorMessage(envelope: Envelope, fallback: string): string {
  return envelope.error?.message || fallback;
}

/** Read project info, timeline, nodes at `frame`, and validation; cached by file state. */
export async function inspectProject(service: NinocutService, projectPath: string, requestedFrame = 0, refresh = false): Promise<PanelSnapshot> {
  const resolved = path.resolve(projectPath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new ToolError("project_not_found", "Project file not found: " + resolved);
  }
  const frame = Number.isFinite(requestedFrame) ? Math.max(0, Math.floor(requestedFrame)) : 0;
  const key = [resolved, stat.mtimeMs, stat.size, frame].join("|");
  const cache = cacheFor(service);
  const cached = cache.get(resolved);
  if (!refresh && cached && cached.key === key) return cached.snapshot;

  const folder = path.dirname(resolved);
  const binary = service.binary();

  const infoEnvelope = await service.runInSession(folder, (sessionId) =>
    service.runWith(binary, ["project", "info", "--project", resolved, "--session-id", sessionId, "--json"]),
  );
  if (!infoEnvelope.ok || !infoEnvelope.data) {
    throw new ToolError(infoEnvelope.error?.code || "project_info_failed", errorMessage(infoEnvelope, "Could not read project information."));
  }
  const info = infoEnvelope.data as Record<string, unknown>;
  const projectFps = parseFrameRate(info.fps, { numerator: 30, denominator: 1 });
  const width = asNumber(info.width, 1920);
  const height = asNumber(info.height, 1080);

  const timelineEnvelope = await service.runInSession(folder, (sessionId) =>
    service.runWith(binary, ["timeline", "info", "--project", resolved, "--session-id", sessionId, "--json"]),
  );
  const timeline = timelineEnvelope.ok ? parseTimeline(timelineEnvelope.data) : parseTimeline(null);

  let duration = 0;
  let durationFrames = 0;
  let playbackRate = projectFps;
  let hasTimeline = false;
  if (timeline.exists && timeline.duration > 0) {
    hasTimeline = true;
    playbackRate = timeline.frameRate || projectFps;
    duration = timeline.duration;
    durationFrames = timeline.durationFrames > 0 ? timeline.durationFrames : Math.round(duration * frameRateValue(playbackRate));
  } else {
    const clipsEnvelope = await service.runInSession(folder, (sessionId) =>
      service.runWith(binary, ["animation", "clip", "list", "--project", resolved, "--session-id", sessionId, "--json"]),
    );
    if (clipsEnvelope.ok) {
      const sceneEnd = sceneAnimationEnd(clipsEnvelope.data);
      if (sceneEnd > 0) {
        duration = sceneEnd;
        durationFrames = Math.round(sceneEnd * frameRateValue(projectFps));
      }
    }
  }
  const frameCount = Math.max(1, durationFrames || 1);
  const clampedFrame = Math.max(0, Math.min(frameCount - 1, frame));

  const nodesEnvelope = await service.runInSession(folder, (sessionId) =>
    service.runWith(binary, ["node", "query", "--project", resolved, "--frame", String(clampedFrame), "--session-id", sessionId, "--json"]),
  );
  const nodes = nodesEnvelope.ok ? parseNodes(nodesEnvelope.data) : [];

  const validateEnvelope = await service.runInSession(folder, (sessionId) =>
    service.runWith(binary, ["project", "validate", "--project", resolved, "--session-id", sessionId, "--json"]),
  );
  const validation = validateEnvelope.ok
    ? parseDiagnostics(validateEnvelope.data)
    : { valid: false, errors: 0, warnings: 0, diagnostics: [] };

  const animationsRaw = info.animations && typeof info.animations === "object" ? (info.animations as Record<string, unknown>) : null;
  const project: ProjectSummary = {
    path: typeof info.project === "string" ? info.project : resolved,
    folder,
    root: folder,
    name: typeof info.name === "string" && info.name ? info.name : path.basename(folder),
    width,
    height,
    fps: projectFps,
    fpsText: typeof info.fps_text === "string" ? info.fps_text : formatFrameRate(projectFps),
    background: typeof info.background_hex === "string" ? info.background_hex : null,
    duration,
    durationFrames: frameCount,
    frameRate: playbackRate,
    hasTimeline,
    sceneHash: typeof info.scene_hash === "string" ? info.scene_hash : null,
    nodeCount: Math.round(asNumber(info.nodes, nodes.length)),
    assetCount: Math.round(asNumber(info.assets, 0)),
    animations: animationsRaw
      ? {
          clips: Math.round(asNumber(animationsRaw.clips, 0)),
          channels: Math.round(asNumber(animationsRaw.channels, 0)),
          keyframes: Math.round(asNumber(animationsRaw.keyframes, 0)),
          nodes: Math.round(asNumber(animationsRaw.nodes, 0)),
        }
      : null,
    timeline: { tracks: timeline.tracks.length, clips: timeline.clipCount },
    validation,
    modifiedAt: stat.mtime.toISOString(),
    fileSizeBytes: stat.size,
  };

  const ninocutVersion = infoEnvelope.version || (await service.versionOf(binary));
  const snapshot: PanelSnapshot = {
    schema: PANEL_SCHEMA,
    state: "ready",
    message: null,
    generatedAt: new Date(service.now()).toISOString(),
    panelVersion: PLUGIN_VERSION,
    ninocutVersion,
    project,
    frame: clampedFrame,
    frameCount,
    nodes,
    tracks: timeline.exists ? timeline.tracks : [],
    markers: timeline.exists ? timeline.markers : [],
    error: null,
  };
  cache.set(resolved, { key, snapshot });
  if (cache.size > 8) {
    const first = cache.keys().next().value;
    if (first !== undefined && first !== resolved) cache.delete(first);
  }
  return snapshot;
}

function baseSnapshot(service: NinocutService, state: PanelSnapshot["state"], message: string | null, error: string | null, ninocutVersion: string | null): PanelSnapshot {
  return {
    schema: PANEL_SCHEMA,
    state,
    message,
    generatedAt: new Date(service.now()).toISOString(),
    panelVersion: PLUGIN_VERSION,
    ninocutVersion,
    project: null,
    frame: 0,
    frameCount: 1,
    nodes: [],
    tracks: [],
    markers: [],
    error,
  };
}

/** Snapshot for the active project (used by the panel and the entrypoint tool). */
export async function getSnapshot(service: NinocutService, options: { frame?: number; refresh?: boolean } = {}): Promise<PanelSnapshot> {
  const resolution = service.resolveBinary();
  if (!resolution.path) {
    return baseSnapshot(
      service,
      "unavailable",
      "NinoCut CLI was not found. Run the NinoCut setup (ninocut.setup) or set NINOCUT_BIN to the ninocut executable.",
      resolution.error,
      null,
    );
  }
  const active = service.state.activeProject();
  if (!active) {
    return baseSnapshot(
      service,
      "no-project",
      "No NinoCut project is active yet. Create one with ninocut.createProject or open one with ninocut.openProject.",
      null,
      await service.versionOf(resolution.path),
    );
  }
  if (!fs.existsSync(active)) {
    return baseSnapshot(
      service,
      "no-project",
      "The active project file no longer exists: " + active,
      null,
      await service.versionOf(resolution.path),
    );
  }
  try {
    return await inspectProject(service, active, options.frame ?? 0, options.refresh === true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return baseSnapshot(service, "error", "Could not read the NinoCut project: " + message, message, await service.versionOf(resolution.path));
  }
}

export function previewDirectory(project: ProjectSummary): string {
  return path.join(project.root, ".ninocut", PREVIEW_SUBDIR);
}

export function previewFileName(sceneHash: string | null, frame: number, width: number): string {
  const hash = (sceneHash || "nohash").replace(/[^a-zA-Z0-9]/g, "").slice(0, 12) || "nohash";
  return "preview-" + hash + "-" + frame + "-" + width + ".png";
}

function prunePreviews(directory: string): void {
  try {
    const entries = fs
      .readdirSync(directory)
      .filter((name) => /^preview-.*\.png$/.test(name))
      .map((name) => {
        const full = path.join(directory, name);
        try {
          return { full, mtimeMs: fs.statSync(full).mtimeMs };
        } catch {
          return { full, mtimeMs: 0 };
        }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const entry of entries.slice(PREVIEW_LIMIT)) {
      try {
        fs.rmSync(entry.full, { force: true });
      } catch {
        // Preview cleanup is best effort.
      }
    }
  } catch {
    // Ignore cleanup failures.
  }
}

export type RenderedFrame = { info: RenderFrameInfo; data: string };

/** Render one preview frame as PNG via NinoCut and return it base64 encoded. */
export async function renderPreviewFrame(
  service: NinocutService,
  options: { frame?: number; width?: number; force?: boolean } = {},
): Promise<RenderedFrame> {
  const resolution = service.resolveBinary();
  if (!resolution.path) {
    throw new ToolError("binary_not_found", "The NinoCut CLI was not found. Call ninocut.setup first.");
  }
  const snapshot = await getSnapshot(service, { frame: options.frame ?? 0 });
  if (snapshot.state !== "ready" || !snapshot.project) {
    throw new ToolError(snapshot.state === "error" ? "project_error" : snapshot.state, snapshot.error || snapshot.message || "No NinoCut project is active.");
  }
  const project = snapshot.project;
  const frame = snapshot.frame;
  const requestedWidth = Number.isFinite(options.width) ? Math.round(Number(options.width)) : DEFAULT_PREVIEW_WIDTH;
  const width = Math.max(160, Math.min(MAX_PREVIEW_PIXELS, requestedWidth || DEFAULT_PREVIEW_WIDTH));
  const directory = previewDirectory(project);
  const output = path.join(directory, previewFileName(project.sceneHash, frame, width));
  const startedAt = service.now();

  if (!options.force && fs.existsSync(output)) {
    try {
      const bytes = fs.readFileSync(output);
      if (bytes.length > 0) {
        const dimensions = pngDimensions(bytes);
        prunePreviews(directory);
        return {
          info: {
            frame,
            width: dimensions?.width ?? width,
            height: dimensions?.height ?? Math.round(width * (project.height / project.width)),
            bytes: bytes.length,
            cached: true,
            projectWidth: project.width,
            projectHeight: project.height,
            sceneHash: project.sceneHash,
            renderMs: 0,
          },
          data: bytes.toString("base64"),
        };
      }
    } catch {
      // Fall through and re-render.
    }
  }

  fs.mkdirSync(directory, { recursive: true });
  const partial = output.replace(/\.png$/i, ".partial.png");
  const binary = resolution.path;
  const envelope = await service.runInSession(project.folder, (sessionId) =>
    service.runWith(
      binary,
      [
        "render",
        "start",
        project.path,
        "--session-id",
        sessionId,
        "--frame",
        String(frame),
        "--output",
        partial,
        "--width",
        String(width),
        "--quality",
        "preview",
        "--backend",
        "cpu",
        "--json",
      ],
      { timeoutMs: 60000 },
    ),
  );
  if (!envelope.ok) {
    try {
      fs.rmSync(partial, { force: true });
    } catch {
      // Ignore.
    }
    throw new ToolError(envelope.error?.code || "render_failed", envelope.error?.message || "NinoCut could not render the frame.");
  }
  if (!fs.existsSync(partial)) {
    throw new ToolError("render_failed", "NinoCut reported success but produced no preview image.");
  }
  try {
    fs.renameSync(partial, output);
  } catch {
    // Another request may have produced the same preview; prefer the existing file.
    if (!fs.existsSync(output)) throw new ToolError("render_failed", "Could not store the preview image.");
    try {
      fs.rmSync(partial, { force: true });
    } catch {
      // Ignore.
    }
  }
  const bytes = fs.readFileSync(output);
  const data = envelope.data as Record<string, unknown> | null;
  const info: RenderFrameInfo = {
    frame,
    width: Math.round(asNumber(data?.width, width)),
    height: Math.round(asNumber(data?.height, width * (project.height / project.width))),
    bytes: bytes.length,
    cached: false,
    projectWidth: project.width,
    projectHeight: project.height,
    sceneHash: project.sceneHash,
    renderMs: Math.max(0, Math.round(service.now() - startedAt)),
  };
  prunePreviews(directory);
  return { info, data: bytes.toString("base64") };
}

/** Read width/height from a PNG IHDR chunk. */
export function pngDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[index] !== signature[index]) return null;
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height) return null;
  return { width, height };
}
