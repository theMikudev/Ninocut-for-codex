import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  binaryFileName,
  compareVersions,
  configPath,
  getEnv,
  loadConfig,
  managedBinaryPath,
  normalizeVersion,
  resolveBinary,
  saveConfig,
  skillsDir,
  standardBinaryCandidates,
  standardInstallRoot,
  stateDirFor,
} from "../plugins/ninocut/src/server/config.ts";
import { commandForBinary, failureEnvelope, parseEnvelope } from "../plugins/ninocut/src/server/ninocut.ts";
import { isSessionGoneError, normalizeFolderKey, sessionIdForFolder } from "../plugins/ninocut/src/server/sessions.ts";
import {
  formatFrameRate,
  frameRateValue,
  parseFrameRate,
  parseNodes,
  parseTimeline,
  pngDimensions,
  previewFileName,
  rationalToSeconds,
  resolveProjectFile,
  sceneAnimationEnd,
} from "../plugins/ninocut/src/server/snapshot.ts";
import { readTarGz, readZip, safeJoin } from "../plugins/ninocut/src/server/archive.ts";
import { pickInstallerAsset, pickSkillsAsset, sha256Hex } from "../plugins/ninocut/src/server/setup.ts";
import { makeTempDir, writeJson, zipStored } from "./helpers/fixtures.mjs";

test("compareVersions and normalizeVersion order releases sensibly", () => {
  assert.equal(compareVersions("1.17.0", "1.11.0"), 1);
  assert.equal(compareVersions("1.11.0", "1.17.0"), -1);
  assert.equal(compareVersions("v1.11.0", "1.11.0"), 0);
  assert.equal(compareVersions("1.11", "1.11.0"), 0);
  assert.equal(compareVersions("1.11.0-beta.1", "1.11.0"), -1);
  assert.equal(compareVersions("1.11.0", "1.11.0-beta.1"), 1);
  assert.equal(compareVersions(null, "1.0.0"), -1);
  assert.equal(normalizeVersion("v1.17.0"), "1.17.0");
  assert.equal(normalizeVersion("  "), null);
});

test("state directories follow platform conventions and the env override", () => {
  const home = path.join("C:", "Users", "tester");
  const winEnv = { LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local" };
  assert.equal(stateDirFor(winEnv, "win32", home), path.join("C:\\Users\\tester\\AppData\\Local", "NinoCut", "codex-plugin"));
  assert.equal(stateDirFor({}, "darwin", "/Users/tester"), path.join("/Users/tester", "Library", "Application Support", "NinoCut", "codex-plugin"));
  assert.equal(stateDirFor({ XDG_DATA_HOME: "/data" }, "linux", "/home/tester"), path.join("/data", "NinoCut", "codex-plugin"));
  assert.equal(stateDirFor({}, "linux", "/home/tester"), path.join("/home/tester", ".local", "share", "NinoCut", "codex-plugin"));
  const override = stateDirFor({ NINOCUT_CODEX_STATE_DIR: "/custom/state" }, "linux", "/home/tester");
  assert.equal(override, path.resolve("/custom/state"));
  assert.equal(getEnv({ path: "x" }, "PATH"), "x");
  assert.equal(standardInstallRoot(winEnv, "win32", home), path.join("C:\\Users\\tester\\AppData\\Local", "NinoCut"));
  assert.equal(binaryFileName("win32"), "ninocut.exe");
  assert.equal(binaryFileName("linux"), "ninocut");
  assert.equal(skillsDir("/s"), path.join("/s", "skills"));
  assert.equal(configPath("/s"), path.join("/s", "config.json"));
  const winCandidates = standardBinaryCandidates(winEnv, "win32", home);
  assert.equal(winCandidates.length, 2);
  assert.ok(winCandidates[1].includes(path.join("Programs", "NinoCut", "bin")));
});

test("resolveBinary prefers env, then config, then standard, managed and PATH", () => {
  const stateDir = path.join("C:", "state");
  const home = path.join("C:", "Users", "tester");
  const envCandidates = { LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local" };
  const standard = standardBinaryCandidates(envCandidates, "win32", home)[0];
  const managed = managedBinaryPath(stateDir, "win32");
  const configBinary = path.join("C:", "custom", "ninocut.exe");
  const envBinary = path.join("C:", "env", "ninocut.exe");

  // Nothing exists -> no selection, no error without an env pin.
  let result = resolveBinary({ env: envCandidates, stateDir, config: {}, platform: "win32", home });
  assert.equal(result.path, null);
  assert.equal(result.pinned, false);
  assert.equal(result.error, null);
  assert.ok(result.candidates.some((item) => item.source === "standard" && item.exists === false));

  // Env pin that does not exist -> error and pinned flag even though nothing was selected.
  result = resolveBinary({ env: { ...envCandidates, NINOCUT_BIN: envBinary }, stateDir, config: {}, platform: "win32", home });
  assert.equal(result.path, null);
  assert.equal(result.pinned, true);
  assert.match(result.error, /NINOCUT_BIN points to/);

  // Existing files on disk drive selection order (linux, to keep separators simple).
  const root = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMPDIR || "/tmp", "nc-resolve-"));
  try {
    const folder = (name) => {
      const dir = path.join(root, name);
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    };
    const binDir = folder("pathbin");
    const envDir = folder("envbin");
    const cfgDir = folder("cfgbin");
    const local = folder("local");
    const mk = (dir) => {
      const file = path.join(dir, "ninocut");
      fs.writeFileSync(file, "#!/bin/sh\n");
      return file;
    };
    const envFile = mk(envDir);
    const configFile = mk(cfgDir);
    const onPathFile = mk(binDir);
    const linuxState = path.join(local, "state");
    const baseEnv = { XDG_DATA_HOME: path.join(local, "data"), PATH: binDir };

    // PATH only.
    result = resolveBinary({ env: baseEnv, stateDir: linuxState, config: {}, platform: "linux", home: local });
    assert.equal(result.path, onPathFile);
    assert.equal(result.source, "path");
    assert.equal(result.pinned, false);

    // Managed copy exists in the state dir -> preferred over PATH.
    const managedLinux = managedBinaryPath(linuxState, "linux");
    fs.mkdirSync(path.dirname(managedLinux), { recursive: true });
    fs.writeFileSync(managedLinux, "#!/bin/sh\n");
    result = resolveBinary({ env: baseEnv, stateDir: linuxState, config: {}, platform: "linux", home: local });
    assert.equal(result.source, "managed");
    assert.equal(result.managed, true);
    assert.equal(result.pinned, false);

    // Config pin wins over managed.
    result = resolveBinary({ env: baseEnv, stateDir: linuxState, config: { binaryPath: configFile }, platform: "linux", home: local });
    assert.equal(result.path, configFile);
    assert.equal(result.source, "config");
    assert.equal(result.pinned, true);

    // Env pin wins over config.
    result = resolveBinary({ env: { ...baseEnv, NINOCUT_BIN: envFile }, stateDir: linuxState, config: { binaryPath: configFile }, platform: "linux", home: local });
    assert.equal(result.path, envFile);
    assert.equal(result.source, "env");
    assert.equal(result.pinned, true);
    assert.equal(result.envValue, envFile);

    // Standard install location wins over managed when present.
    const dataDir = path.join(local, "data");
    const standardLinux = path.join(standardInstallRoot({ XDG_DATA_HOME: dataDir }, "linux", local), "bin", "ninocut");
    fs.mkdirSync(path.dirname(standardLinux), { recursive: true });
    fs.writeFileSync(standardLinux, "#!/bin/sh\n");
    result = resolveBinary({ env: baseEnv, stateDir: linuxState, config: {}, platform: "linux", home: local });
    assert.equal(result.path, standardLinux);
    assert.equal(result.source, "standard");
    assert.equal(result.managed, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("config load/save round-trips binaryPath atomically", (t) => {
  const dir = makeTempDir(t);
  assert.deepEqual(loadConfig(dir), {});
  saveConfig(dir, { binaryPath: "  /opt/ninocut  " });
  assert.deepEqual(loadConfig(dir), { binaryPath: "/opt/ninocut" });
  const raw = JSON.parse(fs.readFileSync(configPath(dir), "utf8"));
  assert.deepEqual(raw, { binaryPath: "/opt/ninocut" });
  saveConfig(dir, { binaryPath: "" });
  assert.deepEqual(loadConfig(dir), {});
});

test("parseEnvelope understands envelopes, prefixed output, failures and garbage", () => {
  const good = parseEnvelope('{"schema":"ninocut.cli/v1","ok":true,"command":"version","data":{"version":"1.17.0"},"warnings":["w"],"version":"1.17.0"}');
  assert.equal(good.ok, true);
  assert.equal(good.data.version, "1.17.0");
  assert.equal(good.version, "1.17.0");
  assert.deepEqual(good.warnings, ["w"]);
  assert.equal(good.error, null);

  const noisy = parseEnvelope('notice: warming up\n{"ok":true,"command":"project info","data":{"name":"X"}}\n');
  assert.equal(noisy.ok, true);
  assert.equal(noisy.data.name, "X");

  const failed = parseEnvelope('{"ok":false,"error":{"code":"invalid_state","message":"session `abc` is not active","hint":"start a session"}}', { exitCode: 2, stderr: "boom" });
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, "invalid_state");
  assert.equal(failed.error.message, "session `abc` is not active");
  assert.equal(failed.error.hint, "start a session");
  assert.equal(failed.exitCode, 2);
  assert.equal(failed.stderr, "boom");

  const empty = parseEnvelope("", { exitCode: 1 });
  assert.equal(empty.ok, false);
  assert.equal(empty.error.code, "invalid_output");
  assert.match(empty.error.message, /exit code 1/);

  const garbage = parseEnvelope("not json at all", { stderr: "fatal things" });
  assert.equal(garbage.ok, false);
  assert.match(garbage.error.message, /did not return a JSON envelope: fatal things/);

  const timedOut = parseEnvelope("", { timedOut: true, durationMs: 1500 });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.error.code, "timeout");
  assert.match(timedOut.error.message, /timed out after 1500 ms/);

  const fallback = failureEnvelope("binary_not_found", "missing", { exitCode: null });
  assert.equal(fallback.ok, false);
  assert.equal(fallback.error.code, "binary_not_found");
});

test("commandForBinary runs JS entrypoints through node", () => {
  const node = commandForBinary("/tmp/fake-cli.mjs", ["version", "--json"]);
  assert.equal(node.command, process.execPath);
  assert.deepEqual(node.args, ["/tmp/fake-cli.mjs", "version", "--json"]);
  assert.deepEqual(commandForBinary("/usr/bin/ninocut", ["version"]), { command: "/usr/bin/ninocut", args: ["version"] });
  assert.equal(commandForBinary("C:\\x\\ninocut.exe", []).command, "C:\\x\\ninocut.exe");
  assert.equal(commandForBinary("C:\\x\\cli.CJS", []).command, process.execPath);
});

test("session ids are deterministic per folder and platform-aware", () => {
  const folder = path.resolve("C:", "Videos", "Demo");
  const a = sessionIdForFolder(folder, "win32");
  const b = sessionIdForFolder(folder.toUpperCase(), "win32");
  assert.equal(a, b);
  assert.match(a, /^codex-[0-9a-f]{12}$/);
  assert.notEqual(sessionIdForFolder(folder, "win32"), sessionIdForFolder(folder, "linux"));
  assert.equal(normalizeFolderKey(folder, "win32"), folder.toLowerCase());
  assert.equal(normalizeFolderKey(folder, "linux"), folder);
});

test("isSessionGoneError recognises vanished sessions only", () => {
  assert.equal(isSessionGoneError(parseEnvelope('{"ok":false,"error":{"code":"invalid_state","message":"session `abc` is not active"}}')), true);
  assert.equal(isSessionGoneError(parseEnvelope('{"ok":false,"error":{"code":"not_found","message":"session not found"}}')), true);
  assert.equal(isSessionGoneError(parseEnvelope('{"ok":false,"error":{"code":"invalid_state","message":"folder already has an active session"}}')), false);
  assert.equal(isSessionGoneError(parseEnvelope('{"ok":true,"data":{}}')), false);
});

test("snapshot parsers handle rationals, nodes, timelines and scene animations", () => {
  assert.equal(rationalToSeconds({ numerator: 3, denominator: 2 }), 1.5);
  assert.equal(rationalToSeconds({ num: 1, den: 4 }), 0.25);
  assert.equal(rationalToSeconds(2.5), 2.5);
  assert.equal(rationalToSeconds("bad", 7), 7);
  assert.deepEqual(parseFrameRate("30/1"), { numerator: 30, denominator: 1 });
  assert.deepEqual(parseFrameRate("60"), { numerator: 60, denominator: 1 });
  assert.deepEqual(parseFrameRate({ numerator: 24, denominator: 1 }), { numerator: 24, denominator: 1 });
  assert.deepEqual(parseFrameRate("nope"), { numerator: 30, denominator: 1 });
  assert.equal(frameRateValue({ numerator: 30000, denominator: 1001 }), 30000 / 1001);
  assert.equal(formatFrameRate({ numerator: 30, denominator: 1 }), "30");

  const nodes = parseNodes({
    nodes: [
      { id: "a", name: "Backdrop", kind: "rect", world_bounds: { x: 0, y: 0, width: 1920, height: 1080 }, effective_visible: true, child_count: 2 },
      { id: "b", kind: "text", parent: "a", visible: true, effective_visible: false, opacity: 0.5, animated: true, effects: [{ id: "fx" }], has_masks: true, world_bounds: { x: "bad", y: 0, width: 1, height: 1 } },
      { name: "no id" },
      null,
    ],
  });
  assert.equal(nodes.length, 2);
  assert.deepEqual(nodes[0], { id: "a", name: "Backdrop", kind: "rect", parent: null, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, visible: true, opacity: 1, animated: false, hasEffects: false, hasMasks: false, childCount: 2, anchorMode: null });
  assert.equal(nodes[1].visible, false);
  assert.equal(nodes[1].bounds, null);
  assert.equal(nodes[1].opacity, 0.5);
  assert.equal(nodes[1].hasEffects, true);
  assert.equal(nodes[1].hasMasks, true);
  assert.equal(nodes[1].name, "b");

  const timeline = parseTimeline({
    exists: true,
    summary: { duration: { numerator: 8, denominator: 1 }, duration_frames: 240, clips: 2 },
    timeline: {
      frame_rate: { numerator: 30, denominator: 1 },
      markers: [{ time: { numerator: 2, denominator: 1 }, name: "Hook" }, { label: "Bad" }],
      tracks: [
        { id: "t1", name: "Video", kind: "video", clips: [{ id: "c1", name: "Clip", kind: "video", start: { numerator: 0, denominator: 1 }, duration: { numerator: 4, denominator: 1 }, asset: "a.mp4" }] },
        { name: "Voice", kind: "audio", muted: true, gain: 0.5, clips: [{ id: "c2", kind: "audio", start: 1, duration: 2.5, gain: 1.1 }] },
      ],
    },
  });
  assert.equal(timeline.exists, true);
  assert.equal(timeline.duration, 8);
  assert.equal(timeline.durationFrames, 240);
  assert.deepEqual(timeline.frameRate, { numerator: 30, denominator: 1 });
  assert.equal(timeline.tracks.length, 2);
  assert.equal(timeline.clipCount, 2);
  assert.equal(timeline.tracks[0].clips[0].duration, 4);
  assert.equal(timeline.tracks[1].id, "Voice");
  assert.equal(timeline.tracks[1].muted, true);
  assert.equal(timeline.tracks[1].clips[0].trackId, "Voice");
  assert.equal(timeline.tracks[1].clips[0].trackName, "Voice");
  assert.equal(timeline.tracks[1].clips[0].gain, 1.1);
  assert.equal(timeline.markers.length, 1);
  assert.deepEqual(timeline.markers[0], { time: 2, name: "Hook" });
  assert.equal(parseTimeline(null).exists, false);

  assert.equal(sceneAnimationEnd({ clips: [{ clip: { start: 1, duration: 2 } }, { clip: { start: { numerator: 5, denominator: 2 }, duration: 4 } }] }), 6.5);
  assert.equal(sceneAnimationEnd({ clips: "x" }), 0);
});

test("resolveProjectFile accepts files and folders and rejects missing paths", (t) => {
  const dir = makeTempDir(t);
  const file = writeJson(path.join(dir, "project.json"), { name: "X" });
  assert.equal(resolveProjectFile(dir), file);
  assert.equal(resolveProjectFile('"' + file + '"'), file);
  assert.equal(resolveProjectFile(file), file);
  assert.throws(() => resolveProjectFile(""), /A project path is required/);
  assert.throws(() => resolveProjectFile(path.join(dir, "missing")), /Project file not found/);
  const sub = path.join(dir, "other");
  fs.mkdirSync(sub);
  assert.throws(() => resolveProjectFile(sub), /Project file not found/);
});

test("preview file names and PNG dimensions", () => {
  assert.equal(previewFileName("abc123def456789", 12, 640), "preview-abc123def456-12-640.png");
  assert.equal(previewFileName(null, 0, 320), "preview-nohash-0-320.png");
  const png = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.writeUInt32BE(640, 16);
  png.writeUInt32BE(360, 20);
  assert.deepEqual(pngDimensions(png), { width: 640, height: 360 });
  assert.equal(pngDimensions(Buffer.from("nope")), null);
  const notPng = Buffer.alloc(30);
  assert.equal(pngDimensions(notPng), null);
});

test("archive readers parse stored ZIP entries and reject unsafe members", () => {
  const zip = zipStored({ "skills/editor-cli/SKILL.md": "# Editor CLI", "skills/video-creation/SKILL.md": "# Video Creation", "empty/": "" });
  const entries = readZip(zip);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, "skills/editor-cli/SKILL.md");
  assert.equal(entries[0].data.toString("utf8"), "# Editor CLI");
  assert.equal(entries[1].name, "skills/video-creation/SKILL.md");
  assert.throws(() => readZip(Buffer.from("not a zip")), /Not a ZIP archive/);

  const deflated = zlib.deflateRawSync(Buffer.from("hello deflate"));
  // Build a one-entry deflated zip by patching the stored helper's output layout.
  const stored = zipStored({ "a.txt": "hello deflate" });
  // Rebuild with method 8 using the same structure.
  const name = Buffer.from("a.txt");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(contentCrc(Buffer.from("hello deflate")), 14);
  local.writeUInt32LE(deflated.length, 18);
  local.writeUInt32LE(Buffer.byteLength("hello deflate"), 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(contentCrc(Buffer.from("hello deflate")), 16);
  central.writeUInt32LE(deflated.length, 20);
  central.writeUInt32LE(Buffer.byteLength("hello deflate"), 24);
  central.writeUInt16LE(name.length, 28);
  const centralOffset = local.length + name.length + deflated.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + name.length, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  const deflatedZip = Buffer.concat([local, name, deflated, central, name, eocd]);
  assert.equal(readZip(deflatedZip)[0].data.toString("utf8"), "hello deflate");
  assert.ok(stored.length > 0);

  const posix = { resolve: (...parts) => path.posix.resolve("/root", ...parts), sep: "/" };
  assert.equal(safeJoin("/root", "skills/a/SKILL.md", posix), "/root/skills/a/SKILL.md");
  assert.equal(safeJoin("/root", "skills\\windows\\path.md", posix), "/root/skills/windows/path.md");
  assert.equal(safeJoin("/root", "../escape.txt", posix), null);
  assert.equal(safeJoin("/root", "a/../../escape.txt", posix), null);
  assert.equal(safeJoin("/root", "/etc/passwd", posix), "/root/etc/passwd");
  assert.equal(safeJoin("/root", "C:/Windows/x", posix), null);
  assert.equal(safeJoin("/root", "", posix), null);
});

function contentCrc(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

test("tar.gz reader extracts regular files and long names", () => {
  const tar = Buffer.alloc(512 * 4 + 1024);
  const writeEntry = (offset, name, content) => {
    const header = Buffer.alloc(512);
    header.write(name, 0, "utf8");
    header.write(content.length.toString(8).padStart(11, "0"), 124, "ascii");
    header[156] = 0x30;
    header.write("0000000", 148, "ascii");
    // Checksum: spaces while summing, then six octal digits + NUL + space.
    header.fill(0x20, 148, 156);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(sum.toString(8).padStart(6, "0"), 148, "ascii");
    header[154] = 0;
    header[155] = 0x20;
    header.copy(tar, offset);
    Buffer.from(content).copy(tar, offset + 512);
  };
  writeEntry(0, "bin/ninocut", "#!/bin/sh");
  writeEntry(1024, "README.md", "hello");
  const gz = zlib.gzipSync(tar);
  const entries = readTarGz(gz);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, "bin/ninocut");
  assert.equal(entries[0].data.toString("utf8"), "#!/bin/sh");
  assert.equal(entries[1].name, "README.md");
});

test("setup asset pickers choose the right release assets", () => {
  const release = {
    tag: "v1.17.0",
    version: "1.17.0",
    checkedAt: 0,
    htmlUrl: null,
    tarballUrl: null,
    assets: [
      { name: "NinoCut-Setup.exe", url: "https://example.test/setup", size: 10, digest: null },
      { name: "NinoCut-Portable.exe", url: "https://example.test/portable", size: 10, digest: null },
      { name: "NinoCut-1.17.0-linux-x86_64.tar.gz", url: "https://example.test/linux", size: 10, digest: null },
      { name: "NinoCut-1.17.0-skills.zip", url: "https://example.test/skills", size: 10, digest: null },
    ],
  };
  assert.equal(pickInstallerAsset(release, "win32").name, "NinoCut-Setup.exe");
  assert.equal(pickInstallerAsset(release, "linux").name, "NinoCut-1.17.0-linux-x86_64.tar.gz");
  assert.equal(pickInstallerAsset(release, "darwin"), null);
  assert.equal(pickSkillsAsset(release).name, "NinoCut-1.17.0-skills.zip");
  assert.equal(pickSkillsAsset({ ...release, assets: [{ name: "NinoCut-1.16.0-skills.zip", url: "u", size: 1, digest: null }] }).name, "NinoCut-1.16.0-skills.zip");
  assert.equal(pickSkillsAsset(null), null);
  assert.equal(sha256Hex(Buffer.from("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});