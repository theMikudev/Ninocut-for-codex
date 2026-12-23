/**
 * Data contracts shared between the MCP server and the panel app.
 * Everything crossing the bridge is plain JSON.
 */
import type { PANEL_SCHEMA } from "./constants.ts";

export type FrameRate = { numerator: number; denominator: number };

export type Rect = { x: number; y: number; width: number; height: number };

export type NodeInfo = {
  id: string;
  name: string;
  kind: string;
  parent: string | null;
  /** World-space bounds at the snapshot frame, in project pixels. */
  bounds: Rect | null;
  visible: boolean;
  opacity: number;
  animated: boolean;
  hasEffects: boolean;
  hasMasks: boolean;
  childCount: number;
  anchorMode: string | null;
};

export type ClipInfo = {
  id: string;
  name: string;
  kind: string;
  trackId: string;
  trackName: string;
  asset: string | null;
  /** Seconds on the timeline. */
  start: number;
  /** Seconds. */
  duration: number;
  sourceIn: number;
  speed: number;
  gain: number;
  fadeIn: number;
  fadeOut: number;
  muted: boolean;
};

export type TrackInfo = {
  id: string;
  name: string;
  kind: string;
  muted: boolean;
  locked: boolean;
  gain: number;
  clips: ClipInfo[];
};

export type MarkerInfo = { time: number; name: string | null };

export type ValidationDiagnostic = {
  severity: string | null;
  code: string | null;
  message: string | null;
};

export type ProjectSummary = {
  /** Absolute path to project.json. */
  path: string;
  /** Directory that NinoCut uses as the session folder (dir of project.json). */
  folder: string;
  /** Project directory (the folder that contains project.json). */
  root: string;
  name: string;
  width: number;
  height: number;
  /** Project scene frame rate. */
  fps: FrameRate;
  fpsText: string;
  background: string | null;
  /** Playable duration in seconds (timeline duration, or scene animation length). */
  duration: number;
  /** Total selectable frames in the panel (>= 1). */
  durationFrames: number;
  /** Frame rate used for the panel frame clock (timeline rate when a timeline exists). */
  frameRate: FrameRate;
  hasTimeline: boolean;
  sceneHash: string | null;
  nodeCount: number;
  assetCount: number;
  animations: { clips: number; channels: number; keyframes: number; nodes: number } | null;
  timeline: { tracks: number; clips: number };
  validation: { valid: boolean; errors: number; warnings: number; diagnostics: ValidationDiagnostic[] };
  modifiedAt: string | null;
  fileSizeBytes: number | null;
};

export type PanelState = "ready" | "no-project" | "unavailable" | "error";

export type PanelSnapshot = {
  schema: typeof PANEL_SCHEMA;
  state: PanelState;
  /** Human readable hint for non-ready states. */
  message: string | null;
  generatedAt: string;
  panelVersion: string;
  ninocutVersion: string | null;
  project: ProjectSummary | null;
  /** Snapshot frame (clamped to [0, frameCount - 1]). */
  frame: number;
  frameCount: number;
  nodes: NodeInfo[];
  tracks: TrackInfo[];
  markers: MarkerInfo[];
  /** Error detail when state is "error" (for example a NinoCut CLI failure). */
  error: string | null;
};

export type SelectionTarget =
  | { kind: "node"; id: string }
  | { kind: "clip"; id: string; trackId: string };

export type RenderFrameInfo = {
  frame: number;
  /** Width of the rendered PNG in pixels. */
  width: number;
  height: number;
  bytes: number;
  cached: boolean;
  /** Width of the project canvas in pixels. */
  projectWidth: number;
  projectHeight: number;
  sceneHash: string | null;
  renderMs: number;
};

export type SetupResult = {
  ok: boolean;
  binary: {
    path: string | null;
    source: string | null;
    version: string | null;
    pinned: boolean;
    managed: boolean;
  };
  update: {
    checked: boolean;
    current: string | null;
    latest: string | null;
    updateAvailable: boolean;
    action: "none" | "updated" | "installed" | "downloaded" | "pinned" | "failed" | "skipped" | "unavailable";
    message: string | null;
  };
  skills: {
    dir: string;
    refreshed: boolean;
    count: number;
    names: string[];
    error: string | null;
  };
  plugins: {
    checked: boolean;
    installed: number | null;
    refreshed: boolean;
    updated: number | null;
    installedNew: number | null;
    failed: number | null;
    message: string | null;
  };
  notes: string[];
};

export type TtsProviderSummary = {
  id: string;
  kind: string;
  model: string | null;
  /** "bundled" (local model runtime), "http" (remote API) or "command" (local bridge). */
  mode: string | null;
  language: string | null;
  voice: string | null;
  hasApiKey: boolean;
};

export type StatusResult = {
  ok: boolean;
  plugin: { name: string; version: string };
  binary: {
    path: string | null;
    source: string | null;
    version: string | null;
    managed: boolean;
    pinned: boolean;
    envValue: string | null;
    candidates: { path: string; source: string; exists: boolean }[];
    error: string | null;
  };
  latest: { tag: string | null; version: string | null; updateAvailable: boolean; checkedAt: string | null; error: string | null };
  activeProject: { path: string; folder: string; sessionId: string | null } | null;
  recentProjects: string[];
  skills: { dir: string; exists: boolean; names: string[] };
  tts: { configPath: string | null; providers: TtsProviderSummary[]; error: string | null };
  stateDir: string;
};
