/**
 * Local demo backend used when the panel is opened standalone with ?demo=1.
 * It produces a synthetic project, animated SVG preview frames and accepts
 * context/draft calls without a Codex host. Never used inside the host.
 */
import { PANEL_SCHEMA, PLUGIN_DISPLAY_NAME, PLUGIN_VERSION } from "../shared/constants.ts";
import type {
  ClipInfo,
  NodeInfo,
  PanelSnapshot,
  ProjectSummary,
  RenderFrameInfo,
  TrackInfo,
} from "../shared/contracts.ts";

export type ToolOutcome = {
  ok: boolean;
  data?: Record<string, unknown>;
  content?: Array<Record<string, unknown>>;
  error?: string;
};

export type ModelContextUpdate = {
  content: unknown[];
  structuredContent?: Record<string, unknown>;
};

export type MessageDraft = {
  role: "user";
  content: unknown[];
  _meta?: Record<string, unknown>;
};

export type HostBridge = {
  kind: "host" | "demo";
  callTool(name: string, args: Record<string, unknown>): Promise<ToolOutcome>;
  updateModelContext(params: ModelContextUpdate): Promise<boolean>;
  sendMessage(params: MessageDraft): Promise<boolean>;
  canUpdateContext(): boolean;
  canSendMessage(): boolean;
};

const DEMO_WIDTH = 1920;
const DEMO_HEIGHT = 1080;
const DEMO_FPS = 30;
const DEMO_FRAMES = 240;
const DEMO_DURATION = 8;
const DEMO_PROJECT_PATH = "/Users/demo/NinoCut/Demo-Reel/project.json";
const DEMO_PROJECT_FOLDER = "/Users/demo/NinoCut/Demo-Reel";

function clip(
  id: string,
  name: string,
  kind: string,
  trackId: string,
  trackName: string,
  start: number,
  duration: number,
  extra: Partial<ClipInfo> = {},
): ClipInfo {
  return {
    id,
    name,
    kind,
    trackId,
    trackName,
    asset: extra.asset ?? null,
    start,
    duration,
    sourceIn: extra.sourceIn ?? 0,
    speed: extra.speed ?? 1,
    gain: extra.gain ?? 1,
    fadeIn: extra.fadeIn ?? 0,
    fadeOut: extra.fadeOut ?? 0,
    muted: extra.muted ?? false,
  };
}

const DEMO_TRACKS: TrackInfo[] = [
  {
    id: "t_title",
    name: "Titles",
    kind: "text",
    muted: false,
    locked: false,
    gain: 1,
    clips: [
      clip("c_title_main", "Main Title", "text", "t_title", "Titles", 0.1, 2.4),
      clip("c_title_end", "Call to Action", "text", "t_title", "Titles", 5.9, 1.9),
    ],
  },
  {
    id: "t_video",
    name: "B-Roll",
    kind: "video",
    muted: false,
    locked: false,
    gain: 1,
    clips: [
      clip("c_video_open", "Opening Shot", "video", "t_video", "B-Roll", 0, 2.8, { asset: "assets/opening.mp4" }),
      clip("c_video_prod", "Feature Showcase", "video", "t_video", "B-Roll", 2.8, 2.8, { asset: "assets/showcase.mp4" }),
      clip("c_video_outro", "Outro Shot", "video", "t_video", "B-Roll", 5.6, 2.4, { asset: "assets/outro.mp4" }),
    ],
  },
  {
    id: "t_vo",
    name: "Dialogue",
    kind: "audio",
    muted: false,
    locked: false,
    gain: 1,
    clips: [
      clip("c_vo_hook", "Voiceover — Hook", "audio", "t_vo", "Dialogue", 0.2, 2.4, { asset: "assets/vo_hook.wav", fadeIn: 0.08, fadeOut: 0.15 }),
      clip("c_vo_feat", "Voiceover — Feature", "audio", "t_vo", "Dialogue", 2.8, 2.6, { asset: "assets/vo_feature.wav", fadeIn: 0.08, fadeOut: 0.15 }),
      clip("c_vo_cta", "Voiceover — CTA", "audio", "t_vo", "Dialogue", 5.7, 2.1, { asset: "assets/vo_cta.wav", fadeIn: 0.08, fadeOut: 0.2 }),
    ],
  },
  {
    id: "t_music",
    name: "Music Bed",
    kind: "audio",
    muted: false,
    locked: false,
    gain: 0.8,
    clips: [
      clip("c_music_bed", "Warm Synth Bed", "audio", "t_music", "Music Bed", 0, 8, { asset: "assets/music_bed.wav", gain: 0.35, fadeIn: 0.6, fadeOut: 1.4 }),
    ],
  },
];

function demoNodes(frame: number): NodeInfo[] {
  const t = frame / DEMO_FRAMES;
  const wave = Math.sin(t * Math.PI * 2);
  const titleY = 470 + Math.round(wave * 8);
  const ringX = 1040 + Math.round(Math.sin(t * Math.PI * 4) * 18);
  const ringY = 190 + Math.round(Math.cos(t * Math.PI * 4) * 12);
  const visibleTitle = t < 0.36 || t > 0.72;
  const visibleCta = t >= 0.72;
  return [
    { id: "n_bg", name: "Backdrop", kind: "shape", parent: null, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, visible: true, opacity: 1, animated: false, hasEffects: true, hasMasks: false, childCount: 8, anchorMode: "top-left" },
    { id: "n_hero", name: "Hero Card", kind: "image", parent: null, bounds: { x: 110, y: 150, width: 850, height: 640 }, visible: true, opacity: 1, animated: true, hasEffects: true, hasMasks: true, childCount: 0, anchorMode: "top-left" },
    { id: "n_ring", name: "Accent Ring", kind: "ellipse", parent: null, bounds: { x: ringX, y: ringY, width: 230, height: 230 }, visible: true, opacity: 1, animated: true, hasEffects: true, hasMasks: false, childCount: 0, anchorMode: "center" },
    { id: "n_title", name: "Title — NinoCut", kind: "text", parent: null, bounds: { x: 1010, y: titleY, width: 760, height: 150 }, visible: visibleTitle, opacity: visibleTitle ? 1 : 0, animated: true, hasEffects: true, hasMasks: false, childCount: 0, anchorMode: "top-left" },
    { id: "n_subtitle", name: "Subtitle", kind: "text", parent: null, bounds: { x: 1014, y: 650, width: 760, height: 72 }, visible: visibleTitle, opacity: visibleTitle ? 0.95 : 0, animated: true, hasEffects: false, hasMasks: false, childCount: 0, anchorMode: "top-left" },
    { id: "n_lower", name: "Lower Third Panel", kind: "shape", parent: null, bounds: { x: 110, y: 830, width: 680, height: 112 }, visible: true, opacity: 0.96, animated: false, hasEffects: true, hasMasks: false, childCount: 2, anchorMode: "top-left" },
    { id: "n_logo", name: "NinoCut Mark", kind: "image", parent: "n_lower", bounds: { x: 160, y: 852, width: 70, height: 68 }, visible: true, opacity: 1, animated: false, hasEffects: false, hasMasks: false, childCount: 0, anchorMode: "top-left" },
    { id: "n_caption", name: "Caption", kind: "text", parent: "n_lower", bounds: { x: 260, y: 858, width: 500, height: 56 }, visible: true, opacity: 1, animated: false, hasEffects: false, hasMasks: false, childCount: 0, anchorMode: "top-left" },
  ];
}

function demoProject(frame: number): ProjectSummary {
  return {
    path: DEMO_PROJECT_PATH,
    folder: DEMO_PROJECT_FOLDER,
    root: DEMO_PROJECT_FOLDER,
    name: "Demo Reel",
    width: DEMO_WIDTH,
    height: DEMO_HEIGHT,
    fps: { numerator: DEMO_FPS, denominator: 1 },
    fpsText: "30",
    background: "#0B1020",
    duration: DEMO_DURATION,
    durationFrames: DEMO_FRAMES,
    frameRate: { numerator: DEMO_FPS, denominator: 1 },
    hasTimeline: true,
    sceneHash: "demo0reel" + frame,
    nodeCount: 8,
    assetCount: 9,
    animations: { clips: 8, channels: 8, keyframes: 42, nodes: 3 },
    timeline: { tracks: DEMO_TRACKS.length, clips: DEMO_TRACKS.reduce((sum, track) => sum + track.clips.length, 0) },
    validation: { valid: true, errors: 0, warnings: 1, diagnostics: [{ severity: "warning", code: "demo_note", message: "Demo preview data — open the panel from Codex for a real project." }] },
    modifiedAt: "2026-12-23T10:00:00.000Z",
    fileSizeBytes: 18342,
  };
}

export function demoSnapshot(requestedFrame: number): PanelSnapshot {
  const frame = Math.max(0, Math.min(DEMO_FRAMES - 1, Math.floor(Number.isFinite(requestedFrame) ? requestedFrame : 0)));
  return {
    schema: PANEL_SCHEMA,
    state: "ready",
    message: null,
    generatedAt: new Date().toISOString(),
    panelVersion: PLUGIN_VERSION,
    ninocutVersion: "1.11.0",
    project: demoProject(frame),
    frame,
    frameCount: DEMO_FRAMES,
    nodes: demoNodes(frame),
    tracks: DEMO_TRACKS.map((track) => ({ ...track, clips: track.clips.map((item) => ({ ...item })) })),
    markers: [
      { time: 0.2, name: "Hook" },
      { time: 2.8, name: "Feature" },
      { time: 5.8, name: "Call to action" },
    ],
    error: null,
  };
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function demoSvg(frame: number): string {
  const nodes = demoNodes(frame);
  const t = frame / DEMO_FRAMES;
  const title = nodes.find((node) => node.id === "n_title")!;
  const ring = nodes.find((node) => node.id === "n_ring")!;
  const fade = title.visible ? 1 : 0;
  const sweep = ((t * 3) % 1) * 1700 - 400;
  const ringGrad = Math.round(40 + 200 * (0.5 + 0.5 * Math.sin(t * Math.PI * 4)));
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + DEMO_WIDTH + '" height="' + DEMO_HEIGHT + '" viewBox="0 0 1920 1080">',
    "<defs>",
    '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0B1020"/><stop offset="0.55" stop-color="#151A35"/><stop offset="1" stop-color="#2A1430"/></linearGradient>',
    '<linearGradient id="hero" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF6A3D"/><stop offset="0.5" stop-color="#E0245E"/><stop offset="1" stop-color="#5B2AFF"/></linearGradient>',
    '<radialGradient id="glow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#FF7A59" stop-opacity="0.55"/><stop offset="1" stop-color="#FF7A59" stop-opacity="0"/></radialGradient>',
    '<linearGradient id="ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFB36B"/><stop offset="0.5" stop-color="#FF4533"/><stop offset="1" stop-color="#7A1BFF"/></linearGradient>',
    '<linearGradient id="panel" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0E1226" stop-opacity="0.94"/><stop offset="1" stop-color="#1A1640" stop-opacity="0.82"/></linearGradient>',
    '<linearGradient id="metal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F3F4F7"/><stop offset="1" stop-color="#A6A6B4"/></linearGradient>',
    '<linearGradient id="blade" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF8261"/><stop offset="1" stop-color="#BF001B"/></linearGradient>',
    "</defs>",
    '<rect width="1920" height="1080" fill="url(#bg)"/>',
    '<circle cx="1380" cy="180" r="520" fill="url(#glow)" opacity="0.6"/>',
    '<circle cx="200" cy="1020" r="420" fill="#3B1DFF" opacity="0.16"/>',
    '<g><rect x="110" y="150" width="850" height="640" rx="36" fill="url(#hero)"/>',
    '<rect x="110" y="150" width="850" height="640" rx="36" fill="none" stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="2"/>',
    '<circle cx="400" cy="410" r="185" fill="#0B1020" opacity="0.28"/>',
    '<circle cx="400" cy="410" r="130" fill="none" stroke="#FFFFFF" stroke-opacity="0.5" stroke-width="3" stroke-dasharray="18 22" transform="rotate(' + Math.round(t * 360) + ' 400 410)"/>',
    '<path d="M365 340 L475 410 L365 480 Z" fill="#FFFFFF" opacity="0.92"/>',
    '<rect x="220" y="640" width="420" height="16" rx="8" fill="#FFFFFF" opacity="0.45"/>',
    '<rect x="220" y="674" width="280" height="16" rx="8" fill="#FFFFFF" opacity="0.28"/>',
    '<rect x="' + Math.round(sweep) + '" y="150" width="120" height="640" fill="#FFFFFF" opacity="0.08" transform="skewX(-18)"/>',
    "</g>",
    '<g><circle cx="' + (ring.bounds!.x + 115) + '" cy="' + (ring.bounds!.y + 115) + '" r="115" fill="none" stroke="url(#ring)" stroke-width="26"/>',
    '<circle cx="' + (ring.bounds!.x + 115) + '" cy="' + (ring.bounds!.y + 115) + '" r="66" fill="none" stroke="#FFFFFF" stroke-opacity="' + (0.2 + ringGrad / 400) + '" stroke-width="4" stroke-dasharray="10 14"/>',
    '<circle cx="' + (ring.bounds!.x + 115) + '" cy="' + (ring.bounds!.y + 115) + '" r="30" fill="#FFE3BC" opacity="0.9"/></g>',
    '<g opacity="' + fade + '"><text x="1010" y="' + (title.bounds!.y + 112) + '" font-family="Segoe UI, Inter, Arial, sans-serif" font-size="150" font-weight="800" fill="#FFFFFF" letter-spacing="-4">NinoCut</text>',
    '<rect x="1014" y="' + (title.bounds!.y + 146) + '" width="120" height="8" rx="4" fill="#FF6A3D"/>',
    '<text x="1014" y="706" font-family="Segoe UI, Inter, Arial, sans-serif" font-size="42" font-weight="500" fill="#D7D9F2" opacity="0.92">One-shot videos, built by AI agents.</text>',
    '<text x="1014" y="764" font-family="Segoe UI, Inter, Arial, sans-serif" font-size="28" font-weight="500" fill="#A7ADD8">Deterministic CLI · Native codecs · Live panel</text></g>',
    '<g><rect x="110" y="830" width="680" height="112" rx="26" fill="url(#panel)" stroke="#FFFFFF" stroke-opacity="0.16" stroke-width="2"/>',
    '<g transform="translate(172 860) scale(0.24) skewX(-11)"><rect x="0" y="21" width="31" height="83" rx="4" fill="url(#metal)"/><path d="M0 21L31 63V104H0Z" fill="url(#metal)"/><path d="M13 0H53L77 44.8L43.4 56.4Z" fill="url(#blade)"/><path d="M45.2 59.8L78.9 48.2L109 104H69Z" fill="url(#blade)"/></g>',
    '<text x="266" y="884" font-family="Segoe UI, Inter, Arial, sans-serif" font-size="30" font-weight="700" fill="#FFFFFF">' + escapeXml("Demo Reel · Panel Preview") + "</text>",
    '<text x="266" y="918" font-family="Segoe UI, Inter, Arial, sans-serif" font-size="23" font-weight="500" fill="#B8BDE0">Frame ' + frame + " / " + (DEMO_FRAMES - 1) + " · 8.0s · 30 fps</text></g>",
    '<path d="M60 90 V60 H90 M1830 60 H1860 V90 M60 990 V1020 H90 M1830 1020 H1860 V990" fill="none" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="4" stroke-linecap="round"/>',
    "</svg>",
  ].join("");
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

/** Create the demo bridge. lastContext/lastDraft remember context and draft calls for the status toast. */
export function createDemoBridge(): HostBridge & { lastContext: ModelContextUpdate | null; lastDraft: MessageDraft | null } {
  const bridge = {
    kind: "demo" as const,
    lastContext: null as ModelContextUpdate | null,
    lastDraft: null as MessageDraft | null,
    async callTool(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
      await new Promise((resolve) => setTimeout(resolve, 40));
      if (name === "ninocut.getState") {
        return { ok: true, data: demoSnapshot(Number(args.frame ?? 0)) as unknown as Record<string, unknown> };
      }
      if (name === "ninocut.renderFrame") {
        const frame = Math.max(0, Math.min(DEMO_FRAMES - 1, Math.floor(Number(args.frame ?? 0))));
        const requestedWidth = Number.isFinite(Number(args.width)) ? Math.round(Number(args.width)) : 960;
        const width = Math.max(160, Math.min(1280, requestedWidth || 960));
        const svg = demoSvg(frame);
        const info: RenderFrameInfo = {
          frame,
          width,
          height: Math.round(width * (DEMO_HEIGHT / DEMO_WIDTH)),
          bytes: svg.length,
          cached: false,
          projectWidth: DEMO_WIDTH,
          projectHeight: DEMO_HEIGHT,
          sceneHash: demoProject(frame).sceneHash,
          renderMs: 42,
        };
        return {
          ok: true,
          data: info as unknown as Record<string, unknown>,
          content: [{ type: "image", data: toBase64(svg), mimeType: "image/svg+xml" }],
        };
      }
      return { ok: false, error: "Demo bridge does not implement " + name + "." };
    },
    async updateModelContext(params: ModelContextUpdate): Promise<boolean> {
      bridge.lastContext = params;
      return true;
    },
    async sendMessage(params: MessageDraft): Promise<boolean> {
      bridge.lastDraft = params;
      return true;
    },
    canUpdateContext(): boolean {
      return true;
    },
    canSendMessage(): boolean {
      return true;
    },
  };
  return bridge;
}
