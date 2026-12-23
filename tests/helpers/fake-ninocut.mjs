#!/usr/bin/env node
/**
 * Fake NinoCut CLI used by the test-suite. It speaks the ninocut.cli/v1
 * envelope, keeps a tiny session table in FAKE_NINOCUT_STATE, and reads
 * optional command outputs from the JSON file in FAKE_NINOCUT_SCENARIO.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const env = process.env;
const scenarioPath = env.FAKE_NINOCUT_SCENARIO || "";
let scenario = {};
if (scenarioPath) {
  try {
    scenario = JSON.parse(fs.readFileSync(scenarioPath, "utf8"));
  } catch {
    scenario = {};
  }
}
const statePath = env.FAKE_NINOCUT_STATE || path.join(path.dirname(scenarioPath || "."), "fake-state.json");
function loadState() {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return { sessions: {}, log: [], counts: {} };
  }
}
function saveState() {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

const args = process.argv.slice(2);
const state = loadState();
state.sessions ||= {};
state.log ||= [];
state.counts ||= {};
state.log.push(args);
state.counts.calls = (state.counts.calls || 0) + 1;
const command = args[0] && args[0] !== "--get-skills" ? args[0] : args[0] || "";

function flag(name) {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : null;
}
function has(name) {
  return args.includes(name);
}
function version() {
  return scenario.version || "2.0.0";
}
function ok(data, extra = {}) {
  saveState();
  process.stdout.write(JSON.stringify({ schema: "ninocut.cli/v1", ok: true, command: args.slice(0, 3).join(" "), data, error: null, warnings: scenario.warnings || [], version: version(), ...extra }));
  process.exit(0);
}
function fail(code, message, exitCode = 1) {
  saveState();
  process.stdout.write(JSON.stringify({ schema: "ninocut.cli/v1", ok: false, command: args.slice(0, 3).join(" "), data: null, error: { code, message }, warnings: [], version: version() }));
  process.exit(exitCode);
}
function setting(key, fallback) {
  return scenario[key] === undefined ? fallback : scenario[key];
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}
function fakePng(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

function readProject(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}
function sessionActive(sessionId) {
  const session = state.sessions[sessionId];
  if (!session || !session.active) fail("invalid_state", "session `" + sessionId + "` is not active");
  if (scenario.goneOnce && !state.goneFired) {
    state.goneFired = true;
    session.active = false;
    fail("invalid_state", "session `" + sessionId + "` is not active");
  }
  return session;
}

// ---- version -----------------------------------------------------------------
if (args[0] === "version") {
  ok({ version: version() });
}

// ---- session -----------------------------------------------------------------
if (args[0] === "session") {
  const sub = args[1];
  if (sub === "show") {
    const id = flag("--id");
    const session = state.sessions[id];
    if (session && session.active) ok({ id, folder: session.folder, status: "active" });
    fail("not_found", "session `" + id + "` is not active");
  }
  if (sub === "start") {
    const folder = path.resolve(flag("--folder") || ".");
    const id = flag("--id") || "sess-" + Object.keys(state.sessions).length;
    const ownerMap = setting("sessionOwner", {});
    const ownerKey = Object.keys(ownerMap).find((key) => path.resolve(key).toLowerCase() === folder.toLowerCase());
    if (ownerKey && !state.ownerStopped) {
      fail("invalid_state", "folder " + folder + " already has an active session `" + ownerMap[ownerKey] + "`; reuse it or stop it first");
    }
    if (state.sessions[id]) {
      fail("invalid_state", "session `" + id + "` already exists; stop it before starting it again");
    }
    if (scenario.startError) fail("invalid_state", scenario.startError);
    state.sessions[id] = { active: true, folder };
    state.owned = [...new Set([...(state.owned || []), id])];
    ok({ id, folder });
  }
  if (sub === "stop") {
    const id = flag("--id");
    delete state.sessions[id];
    const ownerMap = setting("sessionOwner", {});
    if (Object.values(ownerMap).includes(id)) state.ownerStopped = true;
    state.stopped = [...new Set([...(state.stopped || []), id])];
    ok({ id, stopped: true });
  }
  fail("unknown_command", "fake: unsupported session command " + args.join(" "));
}
if (args[0] === "list" || (args[0] === "plugin" && args[1] === "list")) {
  // `plugin list` is handled below; a bare `list` behaves like `session list`.
  if (args[0] === "list") fail("unknown_command", "fake: use explicit commands");
}

// ---- project create ------------------------------------------------------------
if (args[0] === "project" && args[1] === "create") {
  sessionActive(flag("--session-id"));
  const name = args[2] || "Fake Project";
  const parent = path.resolve(flag("--path") || ".");
  const slug = name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "Project";
  const dir = path.join(parent, slug);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "project.json");
  fs.writeFileSync(file, JSON.stringify({ name, width: 1920, height: 1080, fps: "30/1" }, null, 2));
  state.counts["project create"] = (state.counts["project create"] || 0) + 1;
  ok({ project: file, name, root: dir });
}

// ---- project-scoped commands ---------------------------------------------------
const sessionId = flag("--session-id");
if (sessionId) sessionActive(sessionId);

if (args[0] === "project" && args[1] === "info") {
  const file = path.resolve(flag("--project") || ".");
  const project = readProject(file);
  const over = setting("projectInfo", {});
  ok({
    project: file,
    name: project.name || over.name || "Fake Project",
    width: project.width || over.width || 1920,
    height: project.height || over.height || 1080,
    fps: over.fps || { numerator: 30, denominator: 1 },
    fps_text: over.fps_text || "30/1",
    background_hex: over.background_hex || "#101014",
    scene_hash: over.scene_hash || "scenehash0123456789",
    nodes: over.nodes !== undefined ? over.nodes : (scenario.nodes || []).length,
    assets: over.assets !== undefined ? over.assets : 0,
    animations: over.animations !== undefined ? over.animations : null,
  });
}
if (args[0] === "timeline" && args[1] === "info") {
  ok(setting("timeline", { exists: false }));
}
if (args[0] === "animation" && args[1] === "clip" && args[2] === "list") {
  ok(setting("animationClips", { clips: [] }));
}
if (args[0] === "node" && args[1] === "query") {
  const frame = Number(flag("--frame") || 0);
  const nodes = (setting("nodes", []) || []).filter((node) => !node.frames || node.frames.includes(frame));
  state.counts["node query"] = (state.counts["node query"] || 0) + 1;
  ok({ nodes });
}
if (args[0] === "project" && args[1] === "validate") {
  ok(setting("validation", { valid: true, errors: 0, warnings: 0, diagnostics: [] }));
}
if (args[0] === "render" && args[1] === "start") {
  const output = flag("--output");
  const width = Number(flag("--width") || 320);
  const height = Math.max(1, Math.round((width * 9) / 16));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  if (scenario.renderFails) fail("render_failed", "fake render failed");
  fs.writeFileSync(output, fakePng(width, height));
  state.counts["render start"] = (state.counts["render start"] || 0) + 1;
  ok({ width, height, frame: Number(flag("--frame") || 0), output });
}
if (args[0] === "update") {
  ok(setting("update", { outcome: "updated", version: scenario.latestVersion || version() }));
}

// ---- plugins -------------------------------------------------------------------
if (args[0] === "plugin" && args[1] === "list") {
  ok(setting("pluginsInstalled", []));
}
if (args[0] === "plugin" && args[1] === "install-official") {
  if (has("--dry-run")) ok({ plugins: setting("pluginsOfficial", []), counts: { total: (setting("pluginsOfficial", []) || []).length } });
  state.counts["plugin install-official"] = (state.counts["plugin install-official"] || 0) + 1;
  ok(setting("pluginsInstall", { counts: { updated: 1, installed: 2, failed: 0 } }));
}

// ---- bundled skills fallback ---------------------------------------------------
if (args[0] === "--get-skills") {
  const dir = path.resolve(flag("--dir") || ".");
  const skills = setting("bundledSkills", null);
  if (!skills) fail("unsupported", "fake: no bundled skills configured");
  for (const [name, text] of Object.entries(skills)) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, "SKILL.md"), text);
  }
  ok({ dir, skills: Object.keys(skills).length });
}

fail("unknown_command", "fake: unsupported command: " + args.join(" "));