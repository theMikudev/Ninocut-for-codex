/** Shared fixtures for the NinoCut plugin test-suite. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const fakeBinary = path.join(repoRoot, "tests", "helpers", "fake-ninocut.mjs");
export const pluginDir = path.join(repoRoot, "plugins", "ninocut");
export const distDir = path.join(pluginDir, "dist");

export function makeTempDir(t, prefix = "ninocut-codex-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows can keep a handle open briefly; leave the temp folder behind.
    }
  });
  return dir;
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
  return file;
}

/** Create a temp folder with a fake NinoCut scenario and state file. */
export function setupFake(t, scenario = {}) {
  const dir = makeTempDir(t);
  const scenarioFile = writeJson(path.join(dir, "scenario.json"), scenario);
  const stateFile = path.join(dir, "fake-state.json");
  const stateDir = path.join(dir, "state");
  const env = {
    FAKE_NINOCUT_SCENARIO: scenarioFile,
    FAKE_NINOCUT_STATE: stateFile,
    NINOCUT_CODEX_STATE_DIR: stateDir,
    NINOCUT_BIN: fakeBinary,
  };
  // NinocutService spawns child processes with process.env plus per-run options,
  // so the fake CLI reads its scenario from process.env. Tests in one file run
  // sequentially, and each setupFake call points the child at its own files.
  process.env.FAKE_NINOCUT_SCENARIO = scenarioFile;
  process.env.FAKE_NINOCUT_STATE = stateFile;
  return {
    dir,
    scenarioFile,
    stateFile,
    stateDir,
    env,
    writeScenario(next) {
      writeJson(scenarioFile, next);
    },
    readState() {
      try {
        return JSON.parse(fs.readFileSync(stateFile, "utf8"));
      } catch {
        return { sessions: {}, log: [], counts: {} };
      }
    },
  };
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Build a small stored (uncompressed) ZIP archive: { "path/in/zip": "text" | Buffer }. */
export function zipStored(files) {
  const entries = Object.entries(files);
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const content = Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8");
    const crc = crc32(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, content);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(content.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + content.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

export const SAMPLE_NODES = [
  {
    id: "backdrop",
    name: "Backdrop",
    kind: "rect",
    parent: null,
    world_bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    visible: true,
    effective_visible: true,
    effective_opacity: 1,
    animated: false,
    has_effects: false,
    has_masks: false,
    child_count: 3,
    anchor_mode: "center",
  },
  {
    id: "card",
    name: "Hero Card",
    kind: "image",
    parent: "backdrop",
    world_bounds: { x: 364.8, y: 225.6, width: 590.4, height: 332 },
    visible: true,
    effective_visible: true,
    effective_opacity: 1,
    animated: true,
    effective_effects: [],
    has_effects: true,
    has_masks: false,
    child_count: 0,
    anchor_mode: "pivot",
    frames: [0, 60],
  },
  {
    id: "title",
    name: "Title \u2014 NinoCut",
    kind: "text",
    parent: "backdrop",
    world_bounds: { x: 1000, y: 300, width: 760, height: 72 },
    visible: false,
    effective_visible: false,
    opacity: 0.5,
    animated: true,
    has_effects: true,
    has_masks: true,
    child_count: 0,
    anchor_mode: "center",
  },
];

/** Panel-shape nodes (parseNodes output) used by the attach tests. */
export const SAMPLE_NODE_INFOS = [
  { id: "backdrop", name: "Backdrop", kind: "rect", parent: null, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, visible: true, opacity: 1, animated: false, hasEffects: false, hasMasks: false, childCount: 3, anchorMode: "center" },
  { id: "card", name: "Hero Card", kind: "image", parent: "backdrop", bounds: { x: 364.8, y: 225.6, width: 590.4, height: 332 }, visible: true, opacity: 1, animated: true, hasEffects: true, hasMasks: false, childCount: 0, anchorMode: "pivot" },
  { id: "title", name: "Title \u2014 NinoCut", kind: "text", parent: "backdrop", bounds: { x: 1000, y: 300, width: 760, height: 72 }, visible: false, opacity: 0.5, animated: true, hasEffects: true, hasMasks: true, childCount: 0, anchorMode: "center" },
];

export const SAMPLE_TIMELINE = {
  exists: true,
  summary: { duration: { numerator: 8, denominator: 1 }, duration_frames: 240, clips: 2 },
  timeline: {
    frame_rate: { numerator: 30, denominator: 1 },
    markers: [{ time: { numerator: 2, denominator: 1 }, name: "Hook" }],
    tracks: [
      {
        id: "t-video",
        name: "B-Roll",
        kind: "video",
        clips: [
          { id: "c-open", name: "Opening Shot", kind: "video", start: { numerator: 0, denominator: 1 }, duration: { numerator: 4, denominator: 1 }, asset: "opening.mp4" },
        ],
      },
      {
        id: "t-voice",
        name: "Dialogue",
        kind: "audio",
        muted: true,
        gain: 0.8,
        clips: [
          { id: "c-voice", name: "Voiceover Hook", kind: "audio", start: { numerator: 1, denominator: 5 }, duration: { numerator: 26, denominator: 10 }, source_in: { numerator: 0, denominator: 1 }, gain: 1.2, fade_in: { numerator: 1, denominator: 10 }, fade_out: { numerator: 2, denominator: 10 } },
        ],
      },
    ],
  },
};

export function sampleProject(overrides = {}) {
  return {
    path: "C:\\videos\\Demo\\project.json",
    folder: "C:\\videos\\Demo",
    root: "C:\\videos\\Demo",
    name: "Demo Reel",
    width: 1920,
    height: 1080,
    fps: { numerator: 30, denominator: 1 },
    fpsText: "30/1",
    background: "#0b1020",
    duration: 8,
    durationFrames: 240,
    frameRate: { numerator: 30, denominator: 1 },
    hasTimeline: true,
    sceneHash: "hash-demo-123456",
    nodeCount: 3,
    assetCount: 1,
    animations: { clips: 2, channels: 4, keyframes: 12, nodes: 2 },
    timeline: { tracks: 2, clips: 2 },
    validation: { valid: true, errors: 0, warnings: 1, diagnostics: [{ severity: "warning", code: "W001", message: "Text is close to the edge." }] },
    modifiedAt: "2026-01-01T00:00:00.000Z",
    fileSizeBytes: 1234,
    ...overrides,
  };
}

export function sampleSnapshot(overrides = {}) {
  return {
    schema: "ninocut.codex.panel/v1",
    state: "ready",
    message: null,
    generatedAt: "2026-01-01T00:00:00.000Z",
    panelVersion: "0.1.0",
    ninocutVersion: "1.17.0",
    project: sampleProject(),
    frame: 0,
    frameCount: 240,
    nodes: SAMPLE_NODE_INFOS,
    tracks: [
      {
        id: "t-video",
        name: "B-Roll",
        kind: "video",
        muted: false,
        locked: false,
        gain: 1,
        clips: [{ id: "c-open", name: "Opening Shot", kind: "video", trackId: "t-video", trackName: "B-Roll", asset: "opening.mp4", start: 0, duration: 4, sourceIn: 0, speed: 1, gain: 1, fadeIn: 0, fadeOut: 0, muted: false }],
      },
      {
        id: "t-voice",
        name: "Dialogue",
        kind: "audio",
        muted: true,
        locked: false,
        gain: 0.8,
        clips: [{ id: "c-voice", name: "Voiceover Hook", kind: "audio", trackId: "t-voice", trackName: "Dialogue", asset: "voice.wav", start: 0.2, duration: 2.6, sourceIn: 0, speed: 1, gain: 1.2, fadeIn: 0.1, fadeOut: 0.2, muted: true }],
      },
    ],
    markers: [{ time: 2, name: "Hook" }],
    error: null,
    ...overrides,
  };
}