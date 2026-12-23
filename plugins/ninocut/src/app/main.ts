/**
 * NinoCut panel app controller.
 *
 * Runs inside an MCP App iframe hosted by Codex / ChatGPT (or standalone with
 * ?demo=1 for design work against a synthetic project). Talks to the bundled
 * stdio MCP server through app.callServerTool and attaches the selected
 * elements + instruction to the chat via ui/update-model-context and a draft
 * ui/message (send: false).
 */
import { App } from "@modelcontextprotocol/ext-apps";
import { OpenAIExtensions, type OpenAIMessageParams } from "@openai/mcp-extensions/app";
import { PANEL_SCHEMA, PLUGIN_NAME, PLUGIN_VERSION } from "../shared/constants.ts";
import type {
  ClipInfo,
  NodeInfo,
  PanelSnapshot,
  ProjectSummary,
  RenderFrameInfo,
  SelectionTarget,
} from "../shared/contracts.ts";
import {
  buildContextStructuredContent,
  buildMessageText,
  buildModelContextContent,
  clampFrame,
  describeClip,
  describeNode,
  formatClock,
  formatRulerLabel,
  frameRateValue,
  resolveSelection,
  selectionKey,
  type ContextImage,
  type ResolvedSelection,
} from "./attach.ts";
import { createDemoBridge, type HostBridge, type ToolOutcome } from "./demo.ts";

const SVG_NS = "http://www.w3.org/2000/svg";
const MAX_RENDER_WIDTH = 1280;
const MIN_RENDER_WIDTH = 160;
const RENDER_CACHE_LIMIT = 48;
const POLL_INTERVAL_MS = 3500;

type HostUpdate = {
  theme?: string;
  platform?: string;
  safeAreaInsets?: { top?: number; right?: number; bottom?: number; left?: number };
  styles?: { css?: { fonts?: string }; variables?: Record<string, string | undefined> };
  [key: string]: unknown;
};

type RenderEntry = { src: string; info: RenderFrameInfo };
type Layout = { scale: number; boxW: number; boxH: number };
type PendingRender = { frame: number; width: number; key: string; force: boolean };
type PendingState = { frame: number; refresh: boolean; quiet: boolean };

function byId<T extends Element = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error("NinoCut panel: missing element #" + id);
  return element as unknown as T;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
  return element;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function shortenText(value: string, max: number): string {
  return value.length > max ? value.slice(0, max - 1) + "…" : value;
}

/** Map NinoCut node/clip kinds onto a small set of colour and badge classes. */
function kindFamily(kind: string): "video" | "audio" | "text" | "image" | "shape" | "other" {
  const value = kind.toLowerCase();
  if (value === "video" || value.includes("video") || value === "movie") return "video";
  if (value === "audio" || value.includes("audio") || value.includes("sound") || value === "music" || value === "sfx" || value === "voice") return "audio";
  if (value === "text" || value.includes("text") || value.includes("title") || value === "caption" || value === "subtitle") return "text";
  if (value === "image" || value.includes("image") || value === "photo" || value === "svg" || value === "gif") return "image";
  if (value === "shape" || value === "rect" || value === "rectangle" || value === "ellipse" || value === "circle" || value === "path" || value === "polygon" || value === "star" || value === "line") return "shape";
  return "other";
}

function kindBadge(family: string): string {
  switch (family) {
    case "video":
      return "VID";
    case "audio":
      return "AUD";
    case "text":
      return "TXT";
    case "image":
      return "IMG";
    case "shape":
      return "SHP";
    default:
      return "NOD";
  }
}

function tickStep(duration: number): number {
  const target = Math.max(0.001, duration / 8);
  const candidates = [0.04, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  for (const candidate of candidates) if (candidate >= target) return candidate;
  return 1200;
}

const dom = {
  app: byId("app"),
  headerProject: byId("header-project"),
  badgeDemo: byId("badge-demo"),
  badgeValidation: byId("badge-validation"),
  badgeVersion: byId("badge-version"),
  btnRefresh: byId<HTMLButtonElement>("btn-refresh"),
  placeholder: byId("placeholder"),
  placeholderTitle: byId("placeholder-title"),
  placeholderText: byId("placeholder-text"),
  placeholderHint: byId("placeholder-hint"),
  placeholderDetail: byId<HTMLPreElement>("placeholder-detail"),
  btnRetry: byId<HTMLButtonElement>("btn-retry"),
  content: byId("content"),
  stage: byId("stage"),
  canvasBox: byId("canvas-box"),
  previewImg: byId<HTMLImageElement>("preview-img"),
  canvasEmpty: byId("canvas-empty"),
  canvasBadge: byId("canvas-badge"),
  canvasBadgeText: byId("canvas-badge-text"),
  overlay: byId<SVGSVGElement>("overlay"),
  btnPrev: byId<HTMLButtonElement>("btn-prev"),
  btnPlay: byId<HTMLButtonElement>("btn-play"),
  btnNext: byId<HTMLButtonElement>("btn-next"),
  frameSlider: byId<HTMLInputElement>("frame-slider"),
  frameLabel: byId("frame-label"),
  timeLabel: byId("time-label"),
  renderInfo: byId("render-info"),
  stageHint: byId("stage-hint"),
  tabTimeline: byId<HTMLButtonElement>("tab-timeline"),
  tabElements: byId<HTMLButtonElement>("tab-elements"),
  countTimeline: byId("count-timeline"),
  countElements: byId("count-elements"),
  lowerMeta: byId("lower-meta"),
  panelTimeline: byId("panel-timeline"),
  panelElements: byId("panel-elements"),
  tl: byId("tl"),
  tlLabels: byId("tl-labels"),
  tlArea: byId("tl-area"),
  tlRuler: byId("tl-ruler"),
  tlRows: byId("tl-rows"),
  tlPlayhead: byId("tl-playhead"),
  timelineEmpty: byId("timeline-empty"),
  timelineEmptyText: byId("timeline-empty-text"),
  elementsList: byId("elements-list"),
  elementsEmpty: byId("elements-empty"),
  composer: byId("composer"),
  chips: byId("chips"),
  instruction: byId<HTMLTextAreaElement>("instruction"),
  composerHint: byId("composer-hint"),
  btnCheck: byId<HTMLButtonElement>("btn-check"),
  checkLabel: byId("check-label"),
  toast: byId("toast"),
  toastText: byId("toast-text"),
};

const CANVAS_EMPTY_HTML = dom.canvasEmpty.innerHTML;

const state = {
  mode: "loading" as "loading" | "demo" | "host",
  connected: false,
  bridge: null as HostBridge | null,
  snapshot: null as PanelSnapshot | null,
  signature: "",
  initialised: false,
  placeholderKey: "",
  frame: 0,
  frameCount: 1,
  frameLoaded: null as number | null,
  selection: [] as SelectionTarget[],
  selectionCache: new Map<string, ResolvedSelection>(),
  hoverNodeId: null as string | null,
  tab: "timeline" as "timeline" | "elements",
  playing: false,
  playRaf: 0,
  playStartMs: 0,
  playStartFrame: 0,
  layout: null as Layout | null,
  renderWidth: 0,
  preview: null as (RenderEntry & { key: string }) | null,
  previewFrame: null as number | null,
  renderedKey: "",
  renderInFlight: false,
  pendingRender: null as PendingRender | null,
  renderCache: new Map<string, RenderEntry>(),
  renderError: null as string | null,
  busyCheck: false,
  forceNextRender: false,
  elementsSignature: "",
  timelineSignature: "",
  pollTimer: 0,
  frameLoadTimer: 0,
  resizeTimer: 0,
  toastTimer: 0,
};
// ---------------------------------------------------------------------------
// Host bridge
// ---------------------------------------------------------------------------

function applyHost(update: HostUpdate | undefined | null): void {
  if (!update || typeof update !== "object") return;
  const insets = update.safeAreaInsets;
  if (insets) {
    for (const edge of ["top", "right", "bottom", "left"] as const) {
      const value = insets[edge];
      if (value == null || !Number.isFinite(Number(value))) document.documentElement.style.removeProperty("--safe-area-" + edge);
      else document.documentElement.style.setProperty("--safe-area-" + edge, Math.max(0, Number(value)) + "px");
    }
  }
  if (update.theme === "light" || update.theme === "dark") {
    document.documentElement.dataset.theme = update.theme;
    document.documentElement.style.colorScheme = update.theme;
  }
  const fonts = update.styles?.css?.fonts;
  if (typeof fonts === "string") {
    let style = document.getElementById("host-fonts");
    if (!style) {
      style = document.createElement("style");
      style.id = "host-fonts";
      document.head.appendChild(style);
    }
    style.textContent = fonts;
  }
  const variables = update.styles?.variables;
  if (variables && typeof variables === "object") {
    for (const [name, value] of Object.entries(variables)) {
      if (!name.startsWith("--") || typeof value !== "string" || !value) continue;
      document.documentElement.style.setProperty(name, value);
    }
  }
}

type RawToolResult = { isError?: boolean; structuredContent?: unknown; content?: unknown };

function interpretToolResult(payload: unknown): ToolOutcome {
  const raw = (payload && typeof payload === "object" ? payload : {}) as RawToolResult;
  const content: Array<Record<string, unknown>> = [];
  if (Array.isArray(raw.content)) {
    for (const item of raw.content) if (item && typeof item === "object") content.push(item as Record<string, unknown>);
  }
  if (raw.isError) {
    const message = content
      .filter((item) => item.type === "text" && typeof item.text === "string")
      .map((item) => String(item.text))
      .join("\n");
    return { ok: false, error: message || "The NinoCut tool call failed.", content };
  }
  const data =
    raw.structuredContent && typeof raw.structuredContent === "object"
      ? (raw.structuredContent as Record<string, unknown>)
      : undefined;
  return { ok: true, data, content };
}

async function connectHost(): Promise<void> {
  const app = new App({ name: PLUGIN_NAME, version: PLUGIN_VERSION }, { tools: {} }, { autoResize: false });
  const openai = new OpenAIExtensions(app);
  state.bridge = {
    kind: "host",
    async callTool(name, args) {
      const payload = await app.callServerTool({ name, arguments: args });
      return interpretToolResult(payload);
    },
    canUpdateContext: () => openai.modelContext != null,
    async updateModelContext(params) {
      const api = openai.modelContext;
      if (!api) return false;
      await api.update(params as unknown as Parameters<App["updateModelContext"]>[0]);
      return true;
    },
    canSendMessage: () => openai.message != null,
    async sendMessage(params) {
      const api = openai.message;
      if (!api) return false;
      const result = await api.send(params as unknown as OpenAIMessageParams);
      if (result?.isError) throw new Error("The host rejected the chat draft.");
      return true;
    },
  };
  app.ontoolresult = () => {
    // The entrypoint tool result carries the first snapshot; re-read state so
    // the panel stays authoritative and picks up any later server-side change.
    if (state.connected) queueStateLoad(state.frame, { quiet: true });
  };
  app.onhostcontextchanged = (payload) => {
    applyHost(payload as unknown as HostUpdate);
  };
  app.onteardown = async () => {
    stopPlayback();
    if (state.pollTimer) window.clearInterval(state.pollTimer);
    return {};
  };
  await app.connect();
  state.connected = true;
  applyHost(app.getHostContext() as unknown as HostUpdate | undefined);
  dom.btnRefresh.disabled = false;
  startPolling();
  queueStateLoad(state.frame, { quiet: false });
  updateComposer();
}

// ---------------------------------------------------------------------------
// Snapshot loading
// ---------------------------------------------------------------------------

let pendingState: PendingState | null = null;
let stateInFlight = false;

function queueStateLoad(frame: number, options: { refresh?: boolean; quiet?: boolean } = {}): void {
  pendingState = { frame, refresh: options.refresh === true, quiet: options.quiet === true };
  void pumpState();
}

function isPanelSnapshot(value: unknown): value is PanelSnapshot {
  return Boolean(value) && typeof value === "object" && (value as { schema?: unknown }).schema === PANEL_SCHEMA;
}

async function pumpState(): Promise<void> {
  const bridge = state.bridge;
  if (stateInFlight || !pendingState || !bridge) return;
  const request = pendingState;
  pendingState = null;
  stateInFlight = true;
  try {
    const outcome = await bridge.callTool("ninocut.getState", { frame: request.frame, refresh: request.refresh });
    if (!outcome.ok) {
      if (!request.quiet) showToast("Could not read project state: " + (outcome.error || "unknown error"), "error");
      if (!state.initialised) showFatal(outcome.error || "Could not read the NinoCut project state.");
      return;
    }
    const snapshot = outcome.data;
    if (!isPanelSnapshot(snapshot)) {
      if (!request.quiet) showToast("The NinoCut server returned an unexpected state payload.", "error");
      if (!state.initialised) showFatal("The NinoCut server returned an unexpected state payload.");
      return;
    }
    if (snapshot.state === "ready" && snapshot.project) {
      if (request.frame !== state.frame) {
        // Stale response for a frame the user already left; ask for the current one.
        if (!pendingState) queueStateLoad(state.frame, { quiet: true });
        return;
      }
      const clamped = clampFrame(snapshot.frame, Math.max(1, snapshot.frameCount));
      if (state.playing && clamped !== state.frame) return;
      if (clamped !== state.frame) state.frame = clamped;
      applyIncomingSnapshot(snapshot);
    } else {
      applyIncomingSnapshot(snapshot);
    }
  } catch (error) {
    if (!request.quiet) showToast("Could not read project state: " + errorMessage(error), "error");
    if (!state.initialised) showFatal(errorMessage(error));
  } finally {
    stateInFlight = false;
    if (pendingState) void pumpState();
  }
}

function startPolling(): void {
  if (state.pollTimer) window.clearInterval(state.pollTimer);
  state.pollTimer = window.setInterval(() => {
    if (document.visibilityState !== "visible" || state.playing || stateInFlight || pendingState || !state.connected) return;
    queueStateLoad(state.frame, { quiet: true });
  }, POLL_INTERVAL_MS);
}

function refreshFromHost(): void {
  if (!state.connected || state.playing || stateInFlight || pendingState) return;
  if (document.visibilityState === "visible") queueStateLoad(state.frame, { quiet: true });
}

function manualRefresh(): void {
  if (!state.bridge || state.mode === "loading") return;
  state.forceNextRender = true;
  dom.btnRefresh.classList.add("spinning");
  window.setTimeout(() => dom.btnRefresh.classList.remove("spinning"), 800);
  queueStateLoad(state.frame, { refresh: true });
}

function scheduleFrameStateLoad(): void {
  if (state.frameLoadTimer) window.clearTimeout(state.frameLoadTimer);
  state.frameLoadTimer = window.setTimeout(() => {
    state.frameLoadTimer = 0;
    if (!state.bridge) return;
    queueStateLoad(state.frame, { quiet: true });
  }, 55);
}

function buildSignature(snapshot: PanelSnapshot): string {
  if (snapshot.state !== "ready" || !snapshot.project) {
    return [snapshot.state, snapshot.message || "", snapshot.error || "", snapshot.ninocutVersion || ""].join("|");
  }
  const project = snapshot.project;
  return JSON.stringify({
    state: snapshot.state,
    frame: snapshot.frame,
    frameCount: snapshot.frameCount,
    ninocutVersion: snapshot.ninocutVersion,
    project: [
      project.path,
      project.modifiedAt,
      project.fileSizeBytes,
      project.sceneHash,
      project.durationFrames,
      project.duration,
      project.fpsText,
      project.hasTimeline,
      project.validation.valid,
      project.validation.errors,
      project.validation.warnings,
    ],
    nodes: snapshot.nodes,
    tracks: snapshot.tracks,
    markers: snapshot.markers,
  });
}

function applyIncomingSnapshot(snapshot: PanelSnapshot): void {
  const previous = state.snapshot;
  const previousReady = previous?.state === "ready" && previous.project != null;
  const ready = snapshot.state === "ready" && snapshot.project != null;
  const signature = buildSignature(snapshot);
  const changed = signature !== state.signature;
  const firstReady = ready && !previousReady;
  const projectChanged = ready && (!previousReady || previous.project?.path !== snapshot.project?.path);
  state.initialised = true;

  if (!ready) {
    state.snapshot = snapshot;
    state.signature = signature;
    state.frameLoaded = null;
    state.forceNextRender = false;
    if (state.playing) stopPlayback();
    renderPlaceholder(snapshot);
    updateHeader();
    updateComposer();
    return;
  }

  const project = snapshot.project as ProjectSummary;
  if (projectChanged) {
    state.selection = [];
    state.selectionCache.clear();
    state.hoverNodeId = null;
    state.elementsSignature = "";
    state.timelineSignature = "";
    state.preview = null;
    state.previewFrame = null;
    state.renderedKey = "";
    state.renderError = null;
    dom.previewImg.hidden = true;
    dom.previewImg.removeAttribute("src");
  }

  state.frameCount = Math.max(1, snapshot.frameCount);
  if (firstReady || projectChanged) state.frame = clampFrame(snapshot.frame, state.frameCount);
  state.frame = clampFrame(state.frame, state.frameCount);
  state.snapshot = snapshot;
  state.signature = signature;
  state.frameLoaded = snapshot.frame;

  dom.placeholder.hidden = true;
  dom.content.hidden = false;
  dom.app.dataset.state = "ready";

  updateHeader();
  updateMeta();
  layoutCanvas();
  renderElementsStructure();
  renderTimelineStructure();
  updateSelectionClasses();
  renderChips();
  updateComposer();
  updateFrameReadout();
  renderOverlay();

  const force = state.forceNextRender;
  state.forceNextRender = false;
  const width = previewWidth();
  state.renderWidth = width;
  const key = renderKey(state.frame, project.sceneHash, width);
  const cached = state.renderCache.get(key);
  if (cached && !force) {
    showPreview(key, cached);
  } else if (state.preview?.key === key && !force) {
    updateRenderInfo();
  } else {
    requestRender(force);
  }
  if (changed) updateRenderInfo();
}

// ---------------------------------------------------------------------------
// Header, placeholder and summary labels
// ---------------------------------------------------------------------------

function updateHeader(): void {
  const snapshot = state.snapshot;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  if (project) {
    dom.headerProject.textContent = project.name + " · " + project.folder;
    dom.headerProject.title = project.path;
  } else if (!snapshot) {
    dom.headerProject.textContent = "Loading project…";
    dom.headerProject.removeAttribute("title");
  } else if (snapshot.state === "no-project") {
    dom.headerProject.textContent = "No project open";
    dom.headerProject.removeAttribute("title");
  } else if (snapshot.state === "unavailable") {
    dom.headerProject.textContent = "NinoCut CLI not found";
    dom.headerProject.removeAttribute("title");
  } else {
    dom.headerProject.textContent = "Project error";
    dom.headerProject.title = snapshot.error || snapshot.message || "";
  }

  if (project && snapshot?.ninocutVersion) {
    dom.badgeVersion.textContent = "NinoCut " + snapshot.ninocutVersion;
    dom.badgeVersion.hidden = false;
    dom.badgeVersion.title = "NinoCut CLI version " + snapshot.ninocutVersion;
  } else {
    dom.badgeVersion.hidden = true;
  }

  if (project && !project.validation.valid && project.validation.errors > 0) {
    dom.badgeValidation.textContent = project.validation.errors + (project.validation.errors === 1 ? " error" : " errors");
    dom.badgeValidation.className = "pill pill-error";
    dom.badgeValidation.title = project.validation.diagnostics
      .filter((item) => item.severity === "error")
      .slice(0, 6)
      .map((item) => (item.code ? "[" + item.code + "] " : "") + (item.message || ""))
      .join("\n");
    dom.badgeValidation.hidden = false;
  } else if (project && project.validation.warnings > 0) {
    dom.badgeValidation.textContent = project.validation.warnings + (project.validation.warnings === 1 ? " warning" : " warnings");
    dom.badgeValidation.className = "pill pill-warn";
    dom.badgeValidation.title = project.validation.diagnostics
      .filter((item) => item.severity === "warning")
      .slice(0, 6)
      .map((item) => (item.code ? "[" + item.code + "] " : "") + (item.message || ""))
      .join("\n");
    dom.badgeValidation.hidden = false;
  } else {
    dom.badgeValidation.hidden = true;
  }
}

function updateMeta(): void {
  const snapshot = state.snapshot;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  const nodes = snapshot?.nodes ?? [];
  const tracks = snapshot?.tracks ?? [];
  const clipCount = tracks.reduce((total, track) => total + track.clips.length, 0);
  dom.countElements.textContent = String(nodes.length);
  dom.countTimeline.textContent = String(clipCount);
  if (!project) {
    dom.lowerMeta.textContent = "";
    return;
  }
  const rate = frameRateValue(project.frameRate);
  const parts = [String(Math.round(rate * 100) / 100) + " fps", formatClock(state.frameCount / rate)];
  if (project.hasTimeline) parts.push(tracks.length + (tracks.length === 1 ? " track" : " tracks"));
  dom.lowerMeta.textContent = parts.join(" · ");
  dom.timelineEmptyText.textContent = project.hasTimeline
    ? "The timeline exists but has no tracks yet. Ask the agent to add tracks and clips."
    : "This project uses scene animation only. The Elements tab lists everything on screen at the current frame.";
}

function renderPlaceholder(snapshot: PanelSnapshot): void {
  const key = snapshot.state + "|" + (snapshot.message || "") + "|" + (snapshot.error || "");
  dom.placeholder.hidden = false;
  dom.content.hidden = true;
  dom.placeholder.classList.remove("is-loading");
  dom.app.dataset.state = snapshot.state;
  dom.placeholderHint.hidden = true;
  dom.placeholderDetail.hidden = true;
  dom.btnRetry.hidden = false;
  if (key === state.placeholderKey) return;
  state.placeholderKey = key;

  let title = "NinoCut";
  let text = snapshot.message || "";
  let hint = "";
  let detail = "";
  if (snapshot.state === "no-project") {
    title = "No project open";
    text = snapshot.message || "No NinoCut project is active yet.";
    hint = "Ask the agent to create or open a project, for example: “Create a NinoCut project called Launch Video” or “Open the NinoCut project in D:\\videos\\MyFilm”.";
  } else if (snapshot.state === "unavailable") {
    title = "NinoCut CLI not found";
    text = snapshot.message || "The NinoCut command line tool was not found.";
    hint = "Ask the agent to set up NinoCut, for example: “Set up NinoCut”.";
    detail = snapshot.error || "";
  } else {
    title = "Could not read the project";
    text = snapshot.message || "The active NinoCut project could not be read.";
    detail = snapshot.error && snapshot.error !== snapshot.message ? snapshot.error : "";
    hint = "Ask the agent to check the project file, or hit Try again.";
  }
  dom.placeholderTitle.textContent = title;
  dom.placeholderText.textContent = text;
  if (hint) {
    // The hint is a fixed string built here; plain text keeps project paths safe.
    dom.placeholderHint.textContent = hint;
    dom.placeholderHint.hidden = false;
  }
  if (detail) {
    dom.placeholderDetail.textContent = detail;
    dom.placeholderDetail.hidden = false;
  }
}

function showFatal(message: string): void {
  state.mode = "loading";
  dom.placeholder.hidden = false;
  dom.content.hidden = true;
  dom.placeholder.classList.remove("is-loading");
  dom.app.dataset.state = "error";
  dom.placeholderTitle.textContent = "Could not open the NinoCut panel";
  dom.placeholderText.textContent = message;
  dom.placeholderHint.hidden = true;
  dom.placeholderDetail.hidden = true;
  dom.btnRetry.hidden = true;
  dom.headerProject.textContent = "Panel unavailable";
  updateComposer();
}

function showToast(text: string, kind: "success" | "error" | "info" = "info"): void {
  dom.toastText.textContent = text;
  dom.toast.dataset.kind = kind;
  dom.toast.hidden = false;
  if (state.toastTimer) window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => {
    dom.toast.hidden = true;
    state.toastTimer = 0;
  }, kind === "error" ? 6500 : 4200);
}
// ---------------------------------------------------------------------------
// Preview layout and frame rendering
// ---------------------------------------------------------------------------

function renderKey(frame: number, sceneHash: string | null, width: number): string {
  return frame + ":" + (sceneHash || "nohash") + ":" + width;
}

function previewWidth(): number {
  const cssWidth = state.layout?.boxW || 640;
  const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const scaled = Math.min(MAX_RENDER_WIDTH, Math.max(MIN_RENDER_WIDTH, cssWidth * dpr));
  return Math.min(MAX_RENDER_WIDTH, Math.ceil(scaled / 80) * 80);
}

function layoutCanvas(): void {
  const snapshot = state.snapshot;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  if (!project) return;
  const stageRect = dom.stage.getBoundingClientRect();
  if (stageRect.width < 40 || stageRect.height < 40) return;
  const availW = Math.max(80, stageRect.width - 32);
  const availH = Math.max(60, stageRect.height - 22);
  const scale = Math.min(availW / project.width, availH / project.height);
  const boxW = Math.max(80, Math.round(project.width * scale));
  const boxH = Math.max(45, Math.round(project.height * scale));
  state.layout = { scale: boxW / project.width, boxW, boxH };
  dom.canvasBox.style.width = boxW + "px";
  dom.canvasBox.style.height = boxH + "px";
}

function setCanvasEmptyMessage(message: string, spinner: boolean): void {
  if (!spinner) {
    dom.canvasEmpty.innerHTML = CANVAS_EMPTY_HTML;
    return;
  }
  const text = dom.canvasEmpty.querySelector("span:last-child");
  if (text) text.textContent = message;
}

function setCanvasRendering(active: boolean): void {
  dom.canvasBox.classList.toggle("is-rendering", active);
  dom.canvasBadge.hidden = !active;
  dom.canvasBadge.dataset.kind = "loading";
  dom.canvasBadgeText.textContent = active ? "Rendering frame " + state.frame + "…" : "";
  if (!active && !state.preview && state.renderError) {
    dom.canvasEmpty.hidden = false;
    dom.canvasEmpty.innerHTML = "";
    const span = document.createElement("span");
    span.textContent = "Preview unavailable";
    dom.canvasEmpty.appendChild(span);
  }
}

function updateRenderInfo(): void {
  const snapshot = state.snapshot;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  if (!project) {
    dom.renderInfo.textContent = "";
    dom.renderInfo.classList.remove("is-error");
    return;
  }
  let text = "";
  let isError = false;
  if (state.preview && state.previewFrame === state.frame) {
    const info = state.preview.info;
    if (state.renderError) {
      text = "Preview: " + state.renderError;
      isError = true;
    } else {
      text = "Preview " + info.width + "×" + info.height + " · " + (info.cached ? "cached" : info.renderMs + " ms") + " · frame " + info.frame;
    }
  } else if (state.renderError) {
    text = "Preview: " + state.renderError;
    isError = true;
  } else {
    text = "Rendering frame " + state.frame + "…";
  }
  dom.renderInfo.textContent = text;
  dom.renderInfo.classList.toggle("is-error", isError);
}

function showPreview(key: string, entry: RenderEntry): void {
  state.preview = { ...entry, key };
  state.previewFrame = entry.info.frame;
  state.renderedKey = key;
  state.renderError = null;
  if (dom.previewImg.getAttribute("src") !== entry.src) dom.previewImg.src = entry.src;
  dom.previewImg.hidden = false;
  dom.previewImg.alt = "Preview of frame " + entry.info.frame + " — " + (state.snapshot?.project?.name || "project");
  dom.canvasEmpty.hidden = true;
  updateRenderInfo();
}

function requestRender(force = false): void {
  const snapshot = state.snapshot;
  const bridge = state.bridge;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  if (!snapshot || !project || !bridge) return;
  const width = state.renderWidth || previewWidth();
  state.renderWidth = width;
  const key = renderKey(state.frame, project.sceneHash, width);
  if (!force) {
    const cached = state.renderCache.get(key);
    if (cached) {
      showPreview(key, cached);
      return;
    }
  }
  state.pendingRender = { frame: state.frame, width, key, force };
  void pumpRender();
}

async function pumpRender(): Promise<void> {
  if (state.renderInFlight) return;
  const bridge = state.bridge;
  const snapshot = state.snapshot;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  if (!bridge || !snapshot || !project) return;
  const job = state.pendingRender;
  if (!job) return;
  state.pendingRender = null;
  const currentKey = renderKey(state.frame, project.sceneHash, state.renderWidth || job.width);
  if (job.key !== currentKey) {
    // The user moved on while this job was queued: drop it and render the current target.
    state.pendingRender = { frame: state.frame, width: state.renderWidth || job.width, key: currentKey, force: false };
    void pumpRender();
    return;
  }
  state.renderInFlight = true;
  setCanvasRendering(true);
  if (!state.preview) setCanvasEmptyMessage("Rendering preview…", true);
  updateRenderInfo();
  try {
    const outcome = await bridge.callTool("ninocut.renderFrame", { frame: job.frame, width: job.width, force: job.force });
    if (!outcome.ok) throw new Error(outcome.error || "Preview render failed.");
    const image = (outcome.content || []).find((block) => block.type === "image" && typeof block.data === "string");
    if (!image) throw new Error("NinoCut returned no preview image.");
    const mime = typeof image.mimeType === "string" && image.mimeType ? image.mimeType : "image/png";
    const info = (outcome.data || ({} as Record<string, unknown>)) as unknown as RenderFrameInfo;
    const entry: RenderEntry = { src: "data:" + mime + ";base64," + String(image.data), info };
    state.renderCache.set(job.key, entry);
    if (state.renderCache.size > RENDER_CACHE_LIMIT) {
      const oldest = state.renderCache.keys().next().value;
      if (oldest !== undefined && oldest !== job.key) state.renderCache.delete(oldest);
    }
    const latest = state.snapshot;
    const latestProject = latest?.state === "ready" ? latest.project : null;
    const nowKey = latestProject ? renderKey(state.frame, latestProject.sceneHash, state.renderWidth || job.width) : "";
    if (job.key === nowKey) {
      showPreview(job.key, entry);
    } else if (state.renderError) {
      state.renderError = null;
    }
  } catch (error) {
    state.renderError = errorMessage(error);
    updateRenderInfo();
  } finally {
    state.renderInFlight = false;
    setCanvasRendering(false);
    updateRenderInfo();
    if (state.pendingRender) void pumpRender();
  }
}

// ---------------------------------------------------------------------------
// Overlay (element bounds) and hit testing
// ---------------------------------------------------------------------------

function pointToProject(clientX: number, clientY: number): { x: number; y: number } | null {
  const snapshot = state.snapshot;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  if (!project) return null;
  const rect = dom.canvasBox.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: ((clientX - rect.left) / rect.width) * project.width,
    y: ((clientY - rect.top) / rect.height) * project.height,
  };
}

function nodeAt(clientX: number, clientY: number): NodeInfo | null {
  const snapshot = state.snapshot;
  if (!snapshot || snapshot.state !== "ready") return null;
  const point = pointToProject(clientX, clientY);
  if (!point) return null;
  for (let index = snapshot.nodes.length - 1; index >= 0; index -= 1) {
    const node = snapshot.nodes[index];
    if (!node.visible || !node.bounds) continue;
    const b = node.bounds;
    if (b.width <= 0 || b.height <= 0) continue;
    if (point.x >= b.x && point.x <= b.x + b.width && point.y >= b.y && point.y <= b.y + b.height) return node;
  }
  return null;
}

function drawNodeBox(
  svg: SVGSVGElement,
  node: NodeInfo,
  project: ProjectSummary,
  scale: number,
  mode: "hover" | "selected",
): void {
  const b = node.bounds;
  if (!b) return;
  const px = (value: number) => value / Math.max(0.0001, scale);
  const width = Math.max(1, b.width);
  const height = Math.max(1, b.height);
  const selected = mode === "selected";
  const stroke = selected ? (node.visible ? "#ff7a59" : "rgba(255,255,255,0.6)") : "rgba(255,255,255,0.78)";
  const fill = selected ? "rgba(255,90,60,0.10)" : "rgba(255,255,255,0.045)";
  const rect = svgEl("rect", {
    x: b.x,
    y: b.y,
    width,
    height,
    rx: px(3),
    fill,
    stroke,
    "stroke-width": px(selected ? 2 : 1.25),
    "stroke-dasharray": node.visible ? "none" : px(5) + " " + px(4),
  });
  svg.appendChild(rect);

  if (selected && node.visible) {
    const handle = px(6);
    for (const [hx, hy] of [
      [b.x, b.y],
      [b.x + width, b.y],
      [b.x, b.y + height],
      [b.x + width, b.y + height],
    ] as const) {
      svg.appendChild(
        svgEl("rect", {
          x: hx - handle / 2,
          y: hy - handle / 2,
          width: handle,
          height: handle,
          rx: px(1.5),
          fill: "#ffffff",
          stroke: "#ff4533",
          "stroke-width": px(1.5),
        }),
      );
    }
  }

  const label = shortenText(node.name + (selected && !node.visible ? " (hidden)" : ""), 30);
  const fontSize = px(11);
  const labelHeight = px(19);
  const labelWidth = Math.min(project.width, px(14) + label.length * fontSize * 0.61);
  const labelX = Math.max(0, Math.min(b.x, project.width - labelWidth));
  let labelY = b.y - labelHeight - px(2);
  if (labelY < 0) labelY = Math.max(0, Math.min(b.y + px(2), project.height - labelHeight));
  const group = svgEl("g", {});
  group.appendChild(
    svgEl("rect", {
      x: labelX,
      y: labelY,
      width: labelWidth,
      height: labelHeight,
      rx: px(4),
      fill: selected ? (node.visible ? "#ff4533" : "#6f7280") : "rgba(10,11,16,0.88)",
      stroke: selected ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.16)",
      "stroke-width": px(1),
    }),
  );
  const text = svgEl("text", {
    x: labelX + px(6),
    y: labelY + labelHeight * 0.71,
    fill: "#ffffff",
    "font-size": fontSize,
    "font-family": "Inter, 'Segoe UI', system-ui, sans-serif",
    "font-weight": 600,
    "letter-spacing": "-0.01em",
  });
  text.textContent = label;
  group.appendChild(text);
  svg.appendChild(group);
}

function renderOverlay(): void {
  const svg = dom.overlay;
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  const snapshot = state.snapshot;
  const layout = state.layout;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  if (!snapshot || !project || !layout) return;
  svg.setAttribute("viewBox", "0 0 " + project.width + " " + project.height);
  svg.setAttribute("preserveAspectRatio", "none");

  const selectedNodeIds = new Set<string>();
  for (const target of state.selection) if (target.kind === "node") selectedNodeIds.add(target.id);

  if (state.hoverNodeId && !selectedNodeIds.has(state.hoverNodeId)) {
    const hovered = snapshot.nodes.find((node) => node.id === state.hoverNodeId);
    if (hovered && hovered.visible) drawNodeBox(svg, hovered, project, layout.scale, "hover");
  }
  const selectedNodes: NodeInfo[] = [];
  for (const node of snapshot.nodes) {
    if (selectedNodeIds.has(node.id)) selectedNodes.push(node);
  }
  for (const node of selectedNodes) drawNodeBox(svg, node, project, layout.scale, "selected");
}

// ---------------------------------------------------------------------------
// Frame clock and playback
// ---------------------------------------------------------------------------

function updatePlayhead(): void {
  const pct = state.frameCount > 0 ? Math.min(100, (state.frame / state.frameCount) * 100) : 0;
  dom.tlPlayhead.style.left = pct + "%";
}

function updateFrameReadout(): void {
  const snapshot = state.snapshot;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  const maxFrame = Math.max(0, state.frameCount - 1);
  dom.frameSlider.max = String(maxFrame);
  dom.frameSlider.value = String(Math.min(state.frame, maxFrame));
  dom.frameSlider.disabled = !project || state.frameCount <= 1;
  dom.frameLabel.textContent = Math.min(state.frame, maxFrame) + " / " + maxFrame;
  const fps = project ? frameRateValue(project.frameRate) : 30;
  dom.timeLabel.textContent = formatClock(state.frame / fps) + " / " + formatClock(state.frameCount / fps);
  dom.btnPrev.disabled = !project || state.frame <= 0;
  dom.btnNext.disabled = !project || state.frame >= maxFrame;
  dom.btnPlay.disabled = !project || state.frameCount <= 1;
  dom.btnPlay.dataset.playing = state.playing ? "true" : "false";
  dom.btnPlay.setAttribute("aria-label", state.playing ? "Pause" : "Play");
  dom.btnPlay.title = state.playing ? "Pause (Space)" : "Play (Space)";
  if (project) {
    dom.stageHint.textContent =
      state.selection.length > 0
        ? state.selection.length + " selected · Shift-click to add or remove"
        : "Click an element to select · Shift-click for multiple";
  } else {
    dom.stageHint.textContent = "";
  }
  updatePlayhead();
}

function setFrame(frame: number, options: { fromPlay?: boolean } = {}): void {
  const snapshot = state.snapshot;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  if (!snapshot || !project) return;
  const next = clampFrame(frame, state.frameCount);
  if (!options.fromPlay && state.playing) stopPlayback();
  if (next === state.frame) {
    updateFrameReadout();
    return;
  }
  state.frame = next;
  updateFrameReadout();
  renderOverlay();
  scheduleFrameStateLoad();
  requestRender(false);
}

function stopPlayback(): void {
  if (!state.playing && !state.playRaf) return;
  state.playing = false;
  if (state.playRaf) {
    cancelAnimationFrame(state.playRaf);
    state.playRaf = 0;
  }
  updateFrameReadout();
}

function togglePlayback(): void {
  if (state.playing) {
    stopPlayback();
    return;
  }
  const snapshot = state.snapshot;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  if (!snapshot || !project || state.frameCount <= 1) return;
  if (state.frame >= state.frameCount - 1) setFrame(0);
  state.playing = true;
  state.playStartMs = performance.now();
  state.playStartFrame = state.frame;
  updateFrameReadout();
  const fps = frameRateValue(project.frameRate);
  const tick = (now: number) => {
    if (!state.playing) return;
    const elapsedSeconds = (now - state.playStartMs) / 1000;
    const target = state.playStartFrame + Math.floor(elapsedSeconds * fps);
    if (target >= state.frameCount - 1) {
      setFrame(state.frameCount - 1, { fromPlay: true });
      stopPlayback();
      return;
    }
    if (target !== state.frame) setFrame(target, { fromPlay: true });
    state.playRaf = requestAnimationFrame(tick);
  };
  state.playRaf = requestAnimationFrame(tick);
}
// ---------------------------------------------------------------------------
// Timeline view
// ---------------------------------------------------------------------------

function renderTimelineStructure(): void {
  const snapshot = state.snapshot;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  const tracks = snapshot?.tracks ?? [];
  const signature = snapshot
    ? JSON.stringify(snapshot.tracks) + "|" + JSON.stringify(snapshot.markers) + "|" + (project?.duration ?? 0) + "|" + state.frameCount
    : "";
  if (signature === state.timelineSignature) return;
  state.timelineSignature = signature;

  while (dom.tlLabels.firstChild) dom.tlLabels.removeChild(dom.tlLabels.firstChild);
  while (dom.tlRuler.firstChild) dom.tlRuler.removeChild(dom.tlRuler.firstChild);
  while (dom.tlRows.firstChild) dom.tlRows.removeChild(dom.tlRows.firstChild);

  if (!project || tracks.length === 0) {
    dom.tl.hidden = true;
    dom.timelineEmpty.hidden = false;
    return;
  }
  dom.tl.hidden = false;
  dom.timelineEmpty.hidden = true;

  const rate = frameRateValue(project.frameRate);
  const duration = project.duration > 0 ? project.duration : state.frameCount / rate;
  const timelineDuration = Math.max(duration, 0.001);

  const spacer = document.createElement("div");
  spacer.className = "tl-ruler-spacer";
  dom.tlLabels.appendChild(spacer);

  const labelForTrack = (track: (typeof tracks)[number]) => {
    const label = document.createElement("div");
    label.className = "tl-track-label";
    label.title = track.name + " · " + track.kind + (track.gain !== 1 ? " · gain " + track.gain : "");
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = track.name;
    label.appendChild(name);
    if (track.muted) {
      const flag = document.createElement("span");
      flag.className = "muted-flag";
      flag.textContent = "mute";
      label.appendChild(flag);
    }
    return label;
  };

  // Ruler ticks and markers.
  const step = tickStep(timelineDuration);
  for (let time = 0; time <= timelineDuration + 1e-6; time += step) {
    const pct = clamp01(time / timelineDuration) * 100;
    const tick = document.createElement("div");
    tick.className = "tl-tick";
    tick.style.left = pct + "%";
    dom.tlRuler.appendChild(tick);
    const text = document.createElement("div");
    text.className = "tl-tick-label";
    text.style.left = pct + "%";
    if (pct > 86) text.classList.add("end");
    text.textContent = formatRulerLabel(time, step);
    dom.tlRuler.appendChild(text);
  }
  for (const marker of snapshot?.markers ?? []) {
    if (!Number.isFinite(marker.time) || marker.time < 0 || marker.time > timelineDuration) continue;
    const dot = document.createElement("div");
    dot.className = "tl-marker";
    dot.style.left = clamp01(marker.time / timelineDuration) * 100 + "%";
    dot.title = (marker.name || "Marker") + " · " + formatClock(marker.time);
    dom.tlRuler.appendChild(dot);
  }

  const fragment = document.createDocumentFragment();
  for (const track of tracks) {
    dom.tlLabels.appendChild(labelForTrack(track));
    const row = document.createElement("div");
    row.className = "tl-row";
    for (const clip of track.clips) {
      const left = clamp01(clip.start / timelineDuration) * 100;
      const right = clamp01((clip.start + clip.duration) / timelineDuration) * 100;
      const width = Math.max(0, right - left);
      const family = kindFamily(clip.kind);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "tl-clip kind-" + family;
      button.style.left = left + "%";
      button.style.width = width + "%";
      button.dataset.selKey = selectionKey({ kind: "clip", id: clip.id, trackId: track.id });
      button.dataset.clipId = clip.id;
      button.dataset.trackId = track.id;
      button.setAttribute("aria-pressed", "false");
      button.title =
        clip.name +
        " · " +
        clip.kind +
        " · " +
        formatClock(clip.start) +
        "–" +
        formatClock(clip.start + clip.duration) +
        (clip.muted || track.muted ? " · muted" : "") +
        (clip.asset ? " · " + clip.asset : "");
      const caption = document.createElement("span");
      caption.textContent = clip.name;
      button.appendChild(caption);
      row.appendChild(button);
    }
    fragment.appendChild(row);
  }
  dom.tlRows.appendChild(fragment);
}

function frameFromTimelineX(clientX: number): number | null {
  const rect = dom.tlArea.getBoundingClientRect();
  if (rect.width <= 0 || state.frameCount <= 1) return null;
  const ratio = clamp01((clientX - rect.left) / rect.width);
  return Math.round(ratio * state.frameCount);
}

function beginScrub(event: PointerEvent): void {
  if (event.button !== 0) return;
  if ((event.target as Element | null)?.closest(".tl-clip")) return;
  event.preventDefault();
  const seek = (clientX: number) => {
    const frame = frameFromTimelineX(clientX);
    if (frame !== null) setFrame(frame);
  };
  seek(event.clientX);
  const onMove = (moveEvent: PointerEvent) => seek(moveEvent.clientX);
  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

// ---------------------------------------------------------------------------
// Elements view
// ---------------------------------------------------------------------------

function renderElementsStructure(): void {
  const snapshot = state.snapshot;
  const nodes = snapshot?.nodes ?? [];
  const signature = snapshot ? JSON.stringify(nodes) : "";
  if (signature === state.elementsSignature) return;
  state.elementsSignature = signature;

  while (dom.elementsList.firstChild) dom.elementsList.removeChild(dom.elementsList.firstChild);
  if (nodes.length === 0) {
    dom.elementsList.hidden = true;
    dom.elementsEmpty.hidden = false;
    return;
  }
  dom.elementsList.hidden = false;
  dom.elementsEmpty.hidden = true;

  const parentNames = new Map<string, string>();
  for (const node of nodes) parentNames.set(node.id, node.name);
  const fragment = document.createDocumentFragment();
  const ordered = [...nodes].reverse(); // top-most first
  for (const node of ordered) {
    const family = kindFamily(node.kind);
    const row = document.createElement("button");
    row.type = "button";
    row.className = "el-row" + (node.visible ? "" : " is-hidden");
    row.dataset.selKey = selectionKey({ kind: "node", id: node.id });
    row.dataset.nodeId = node.id;
    row.setAttribute("aria-pressed", "false");
    const parentName = node.parent ? parentNames.get(node.parent) || node.parent : "";
    row.title = node.name + " · " + node.kind + (parentName ? " · parent: " + parentName : "");

    const badge = document.createElement("span");
    badge.className = "el-kind kind-" + family;
    badge.textContent = kindBadge(family);
    row.appendChild(badge);

    const name = document.createElement("span");
    name.className = "el-name";
    name.textContent = node.name;
    row.appendChild(name);

    const tags = document.createElement("span");
    tags.className = "el-tags";
    const addTag = (text: string, extraClass = "") => {
      const tag = document.createElement("span");
      tag.className = "el-tag" + (extraClass ? " " + extraClass : "");
      tag.textContent = text;
      tags.appendChild(tag);
    };
    if (!node.visible) addTag("hidden");
    if (node.animated) addTag("anim", "tag-anim");
    if (node.hasEffects) addTag("fx", "tag-fx");
    if (node.hasMasks) addTag("mask");
    if (node.opacity < 0.995 && node.opacity >= 0) addTag(Math.round(node.opacity * 100) + "%");
    if (tags.childElementCount > 0) row.appendChild(tags);

    const spacer = document.createElement("span");
    spacer.className = "el-spacer";
    row.appendChild(spacer);

    if (parentName) {
      const parent = document.createElement("span");
      parent.className = "el-parent";
      parent.textContent = "↳ " + parentName;
      row.appendChild(parent);
    }
    if (node.bounds) {
      const size = document.createElement("span");
      size.className = "el-size";
      size.textContent = Math.round(node.bounds.width) + "×" + Math.round(node.bounds.height);
      row.appendChild(size);
    }
    fragment.appendChild(row);
  }
  dom.elementsList.appendChild(fragment);
}

function updateSelectionClasses(): void {
  const keys = new Set(state.selection.map(selectionKey));
  for (const element of dom.app.querySelectorAll<HTMLElement>("[data-sel-key]")) {
    const selected = keys.has(element.dataset.selKey || "");
    element.classList.toggle("selected", selected);
    element.setAttribute("aria-pressed", selected ? "true" : "false");
  }
}

// ---------------------------------------------------------------------------
// Selection and chips
// ---------------------------------------------------------------------------

function cacheSelectionTarget(target: SelectionTarget): void {
  const snapshot = state.snapshot;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  if (!snapshot || !project) return;
  const key = selectionKey(target);
  if (target.kind === "node") {
    const node = snapshot.nodes.find((item) => item.id === target.id);
    if (node) state.selectionCache.set(key, describeNode(node, project, snapshot.frame));
  } else {
    const track = snapshot.tracks.find((item) => item.id === target.trackId);
    const clip = track?.clips.find((item) => item.id === target.id);
    if (clip) state.selectionCache.set(key, describeClip(clip, track?.muted === true, project.duration));
  }
}

function toggleSelection(target: SelectionTarget, additive: boolean): void {
  if (state.snapshot?.state !== "ready") return;
  const key = selectionKey(target);
  const exists = state.selection.some((item) => selectionKey(item) === key);
  if (additive) {
    state.selection = exists
      ? state.selection.filter((item) => selectionKey(item) !== key)
      : [...state.selection, target];
  } else if (!exists) {
    state.selection = [target];
  }
  cacheSelectionTarget(target);
  afterSelectionChange();
}

function removeSelection(key: string): void {
  state.selection = state.selection.filter((item) => selectionKey(item) !== key);
  afterSelectionChange();
}

function clearSelection(): void {
  if (state.selection.length === 0) return;
  state.selection = [];
  state.hoverNodeId = null;
  afterSelectionChange();
}

function resolveCurrentSelection(): ResolvedSelection[] {
  const snapshot = state.snapshot;
  const resolved: ResolvedSelection[] = [];
  for (const target of state.selection) {
    const key = selectionKey(target);
    if (snapshot?.state === "ready") {
      const live = resolveSelection(snapshot, [target])[0];
      if (live) {
        state.selectionCache.set(key, live);
        resolved.push(live);
        continue;
      }
    }
    const cached = state.selectionCache.get(key);
    if (cached) resolved.push(cached);
  }
  return resolved;
}

function targetKindLabel(target: SelectionTarget): string {
  const snapshot = state.snapshot;
  if (target.kind === "node") {
    const node = snapshot?.nodes.find((item) => item.id === target.id);
    return kindBadge(kindFamily(node?.kind || "node"));
  }
  for (const track of snapshot?.tracks ?? []) {
    if (track.id !== target.trackId) continue;
    const clip = track.clips.find((item) => item.id === target.id);
    if (clip) return kindBadge(kindFamily(clip.kind));
  }
  return "CLIP";
}

function afterSelectionChange(): void {
  const resolved = resolveCurrentSelection();
  renderChips(resolved);
  updateSelectionClasses();
  updateFrameReadout();
  renderOverlay();
  updateComposer();
}

function renderChips(resolved: ResolvedSelection[] = resolveCurrentSelection()): void {
  while (dom.chips.firstChild) dom.chips.removeChild(dom.chips.firstChild);
  if (state.selection.length === 0 || resolved.length === 0) {
    dom.chips.hidden = true;
    return;
  }
  dom.chips.hidden = false;
  for (const item of resolved) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.title = item.subtitle;
    const kind = document.createElement("span");
    kind.className = "chip-kind";
    kind.textContent = targetKindLabel(item.target);
    chip.appendChild(kind);
    const title = document.createElement("span");
    title.className = "chip-title";
    title.textContent = item.title;
    chip.appendChild(title);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "chip-remove";
    remove.dataset.removeKey = item.key;
    remove.setAttribute("aria-label", "Remove " + item.title);
    remove.title = "Remove from selection";
    const cross = svgEl("svg", { viewBox: "0 0 12 12", fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round" });
    cross.appendChild(svgEl("path", { d: "M2.5 2.5l7 7m0-7l-7 7" }));
    remove.appendChild(cross);
    chip.appendChild(remove);
    dom.chips.appendChild(chip);
  }
  if (resolved.length > 1) {
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "chips-clear";
    clear.textContent = "Clear all";
    clear.dataset.clearChips = "1";
    dom.chips.appendChild(clear);
  }
}

// ---------------------------------------------------------------------------
// Composer and attaching to the chat
// ---------------------------------------------------------------------------

function updateComposer(): void {
  const snapshot = state.snapshot;
  const ready = snapshot?.state === "ready" && snapshot.project != null;
  const hasInput = state.selection.length > 0 || dom.instruction.value.trim().length > 0;
  const canSend = state.bridge?.canSendMessage() ?? false;
  const showStop = state.mode === "host" && !state.connected;
  dom.btnCheck.disabled = !ready || !hasInput || !canSend || state.busyCheck || showStop;
  dom.btnCheck.classList.toggle("is-busy", state.busyCheck);
  dom.checkLabel.textContent = state.busyCheck ? "Attaching…" : "Check";
  let hint = "";
  if (state.mode === "loading" && !state.connected) hint = "Connecting to the NinoCut server…";
  else if (!ready) hint = "Open a NinoCut project to attach instructions to the chat.";
  else if (!canSend) hint = "This host does not expose the chat composer for app messages.";
  else if (!hasInput) hint = "Select an element or type an instruction, then hit Check.";
  else if (state.selection.length > 0) hint = "Adds the current frame, selected elements and instruction to the active chat draft.";
  else hint = "Adds the current frame and instruction to the active chat draft.";
  dom.composerHint.textContent = hint;
}

function currentPreviewImage(): ContextImage | undefined {
  const preview = state.preview;
  const snapshot = state.snapshot;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  if (!preview || !project) return undefined;
  if (state.previewFrame !== state.frame) return undefined;
  if (preview.info.projectWidth !== project.width || preview.info.projectHeight !== project.height) return undefined;
  const comma = preview.src.indexOf(",");
  if (comma < 0 || !preview.src.startsWith("data:")) return undefined;
  const header = preview.src.slice(5, comma);
  const mimeType = header.split(";")[0] || "image/png";
  const data = preview.src.slice(comma + 1);
  if (!data) return undefined;
  return { data, mimeType };
}

async function attachToChat(): Promise<void> {
  const bridge = state.bridge;
  const snapshot = state.snapshot;
  const project = snapshot?.state === "ready" ? snapshot.project : null;
  if (!bridge || !snapshot || !project) return;
  if (state.busyCheck) return;
  const selection = resolveCurrentSelection();
  const instruction = dom.instruction.value;
  if (selection.length === 0 && instruction.trim().length === 0) return;
  if (!bridge.canSendMessage()) {
    showToast("This host cannot attach messages to the chat.", "error");
    return;
  }
  state.busyCheck = true;
  updateComposer();
  try {
    const content = buildModelContextContent(snapshot, selection, instruction, currentPreviewImage());
    const structuredContent = buildContextStructuredContent(snapshot, selection, instruction);
    let contextUpdated = false;
    if (bridge.canUpdateContext()) {
      contextUpdated = await bridge.updateModelContext({ content, structuredContent });
    }
    await bridge.sendMessage({
      role: "user",
      content: [{ type: "text", text: buildMessageText(snapshot, selection, instruction) }],
      _meta: { "openai/message": { target: "active", send: false } },
    });
    dom.instruction.value = "";
    state.selection = [];
    state.hoverNodeId = null;
    afterSelectionChange();
    if (state.mode === "demo") {
      showToast("Demo preview: selection, instruction and frame attached to the simulated draft.", "success");
    } else if (contextUpdated) {
      showToast("Attached to the chat draft — press Enter in the chat to send.", "success");
    } else {
      showToast("Added to the chat draft — press Enter in the chat to send.", "success");
    }
  } catch (error) {
    showToast("Could not attach to the chat: " + errorMessage(error), "error");
  } finally {
    state.busyCheck = false;
    updateComposer();
  }
}
// ---------------------------------------------------------------------------
// Tabs, resize and events
// ---------------------------------------------------------------------------

function setTab(tab: "timeline" | "elements"): void {
  state.tab = tab;
  const timeline = tab === "timeline";
  dom.tabTimeline.setAttribute("aria-selected", timeline ? "true" : "false");
  dom.tabTimeline.tabIndex = timeline ? 0 : -1;
  dom.tabElements.setAttribute("aria-selected", timeline ? "false" : "true");
  dom.tabElements.tabIndex = timeline ? -1 : 0;
  dom.panelTimeline.hidden = !timeline;
  dom.panelElements.hidden = timeline;
}

function handleResize(): void {
  const snapshot = state.snapshot;
  if (snapshot?.state !== "ready" || !snapshot.project) return;
  layoutCanvas();
  renderOverlay();
  const width = previewWidth();
  if (width !== state.renderWidth) {
    state.renderWidth = width;
    requestRender(false);
  }
  updateRenderInfo();
}

function onStageResize(): void {
  if (state.resizeTimer) return;
  state.resizeTimer = requestAnimationFrame(() => {
    state.resizeTimer = 0;
    handleResize();
  });
}

let hoverRaf = 0;
let hoverPoint: { x: number; y: number } | null = null;

function onCanvasPointerMove(event: PointerEvent): void {
  hoverPoint = { x: event.clientX, y: event.clientY };
  if (hoverRaf) return;
  hoverRaf = requestAnimationFrame(() => {
    hoverRaf = 0;
    if (!hoverPoint) return;
    const hit = nodeAt(hoverPoint.x, hoverPoint.y);
    dom.canvasBox.classList.toggle("hit", hit !== null);
    const id = hit?.id ?? null;
    if (id !== state.hoverNodeId) {
      state.hoverNodeId = id;
      renderOverlay();
    }
  });
}

function onCanvasPointerLeave(): void {
  if (hoverRaf) cancelAnimationFrame(hoverRaf);
  hoverRaf = 0;
  hoverPoint = null;
  dom.canvasBox.classList.remove("hit");
  if (state.hoverNodeId !== null) {
    state.hoverNodeId = null;
    renderOverlay();
  }
}

function onCanvasClick(event: MouseEvent): void {
  if (state.snapshot?.state !== "ready") return;
  const hit = nodeAt(event.clientX, event.clientY);
  const additive = event.shiftKey || event.ctrlKey || event.metaKey;
  if (hit) {
    toggleSelection({ kind: "node", id: hit.id }, additive);
  } else if (!additive) {
    clearSelection();
  }
}

function wireEvents(): void {
  dom.btnRefresh.addEventListener("click", manualRefresh);
  dom.btnRetry.addEventListener("click", manualRefresh);
  dom.frameSlider.addEventListener("input", () => setFrame(Number(dom.frameSlider.value)));
  dom.btnPrev.addEventListener("click", () => setFrame(state.frame - 1));
  dom.btnNext.addEventListener("click", () => setFrame(state.frame + 1));
  dom.btnPlay.addEventListener("click", togglePlayback);

  dom.tabTimeline.addEventListener("click", () => setTab("timeline"));
  dom.tabElements.addEventListener("click", () => setTab("elements"));
  const tabs = dom.tabTimeline.parentElement;
  tabs?.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const target = event.target as HTMLElement | null;
    if (!target?.classList.contains("tab")) return;
    event.preventDefault();
    const next = state.tab === "timeline" ? "elements" : "timeline";
    setTab(next);
    (next === "timeline" ? dom.tabTimeline : dom.tabElements).focus();
  });

  dom.canvasBox.addEventListener("pointermove", onCanvasPointerMove);
  dom.canvasBox.addEventListener("pointerleave", onCanvasPointerLeave);
  dom.canvasBox.addEventListener("click", onCanvasClick);

  dom.elementsList.addEventListener("click", (event) => {
    const row = (event.target as Element | null)?.closest<HTMLElement>(".el-row");
    const id = row?.dataset.nodeId;
    if (!id) return;
    toggleSelection({ kind: "node", id }, event.shiftKey || event.ctrlKey || event.metaKey);
  });

  dom.tlRuler.addEventListener("pointerdown", beginScrub);
  dom.tlRows.addEventListener("pointerdown", beginScrub);
  dom.tlRows.addEventListener("click", (event) => {
    const clip = (event.target as Element | null)?.closest<HTMLElement>(".tl-clip");
    const clipId = clip?.dataset.clipId;
    const trackId = clip?.dataset.trackId;
    if (!clip || !clipId || !trackId) return;
    toggleSelection({ kind: "clip", id: clipId, trackId }, event.shiftKey || event.ctrlKey || event.metaKey);
  });

  dom.chips.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const remove = target?.closest<HTMLElement>(".chip-remove");
    if (remove?.dataset.removeKey) {
      removeSelection(remove.dataset.removeKey);
      return;
    }
    if (target?.closest("[data-clear-chips]")) clearSelection();
  });

  dom.instruction.addEventListener("input", updateComposer);
  dom.instruction.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      void attachToChat();
    }
  });
  dom.btnCheck.addEventListener("click", () => void attachToChat());

  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT" || target?.isContentEditable) return;
    if (event.key === " " || event.code === "Space") {
      if (tag === "BUTTON") return;
      event.preventDefault();
      togglePlayback();
    } else if (event.key === "ArrowLeft" && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      setFrame(state.frame - 1);
    } else if (event.key === "ArrowRight" && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      setFrame(state.frame + 1);
    } else if (event.key === "Escape" && state.selection.length > 0) {
      clearSelection();
    }
  });

  window.addEventListener("focus", refreshFromHost);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshFromHost();
  });

  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(onStageResize);
    observer.observe(dom.stage);
  }
  window.addEventListener("resize", onStageResize);
}

function startDemo(): void {
  state.mode = "demo";
  state.connected = true;
  state.bridge = createDemoBridge();
  dom.badgeDemo.hidden = false;
  dom.btnRefresh.disabled = false;
  startPolling();
  queueStateLoad(0, { quiet: false });
  updateComposer();
}

function boot(): void {
  wireEvents();
  const params = new URLSearchParams(window.location.search);
  const forceDemo = params.get("demo") === "1";
  if (forceDemo || window.parent === window) {
    startDemo();
    return;
  }
  state.mode = "host";
  dom.btnRefresh.disabled = true;
  updateComposer();
  connectHost().catch((error) => {
    showFatal(errorMessage(error));
  });
}

boot();