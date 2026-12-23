import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NinocutService } from "../plugins/ninocut/src/server/service.ts";
import { sessionIdForFolder } from "../plugins/ninocut/src/server/sessions.ts";
import { getSnapshot, inspectProject, pngDimensions, renderPreviewFrame } from "../plugins/ninocut/src/server/snapshot.ts";
import { runSetup } from "../plugins/ninocut/src/server/setup.ts";
import { buildStatus, setupSummary, snapshotSummary } from "../plugins/ninocut/src/server/tools.ts";
import { loadConfig, standardInstallRoot } from "../plugins/ninocut/src/server/config.ts";
import {
  SAMPLE_NODES,
  SAMPLE_TIMELINE,
  fakeBinary,
  makeTempDir,
  setupFake,
  writeJson,
  zipStored,
} from "./helpers/fixtures.mjs";

function makeService(fake, options = {}) {
  return new NinocutService({
    env: fake.env,
    stateDir: fake.stateDir,
    home: fake.dir,
    platform: process.platform,
    fetchImpl:
      options.fetchImpl ??
      (async (url) => {
        throw new Error("Unexpected network request in test: " + url);
      }),
    now: options.now,
  });
}

function makeProject(dir, name = "Demo Project") {
  const folder = path.join(dir, "Demo-Project");
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "project.json");
  writeJson(file, { name, width: 1920, height: 1080, fps: "30/1" });
  return { folder, file };
}

function logCount(fake, ...prefix) {
  return fake.readState().log.filter((entry) => prefix.every((part, index) => entry[index] === part)).length;
}

test("session manager starts the deterministic session once, owns it and stops it on shutdown", async (t) => {
  const fake = setupFake(t, {});
  const folder = path.join(fake.dir, "project");
  fs.mkdirSync(folder, { recursive: true });
  const service = makeService(fake);

  const session = await service.sessions.ensure(folder);
  assert.equal(session.id, sessionIdForFolder(folder));
  assert.equal(session.owned, true);
  assert.equal(session.folder, path.resolve(folder));
  assert.equal(fake.readState().sessions[session.id].active, true);
  assert.equal(logCount(fake, "session", "show"), 1);
  assert.equal(logCount(fake, "session", "start"), 1);
  const startArgs = fake.readState().log.find((entry) => entry[0] === "session" && entry[1] === "start");
  assert.ok(startArgs.includes("--no-limit"), "sessions must be started with --no-limit");
  assert.ok(startArgs.includes(session.id));

  // Cached on the second call: no new CLI invocations.
  const again = await service.sessions.ensure(folder);
  assert.equal(again.id, session.id);
  assert.equal(logCount(fake, "session", "show"), 1);
  assert.equal(service.sessions.cached(folder).id, session.id);

  await service.stop();
  assert.equal(fake.readState().sessions[session.id], undefined);
  assert.deepEqual(fake.readState().stopped, [session.id]);
});

test("session manager adopts another live session for the folder and never stops it", async (t) => {
  const projectDir = makeTempDir(t);
  const folder = path.join(projectDir, "agent-owned");
  fs.mkdirSync(folder, { recursive: true });
  const fake = setupFake(t, { sessionOwner: { [folder]: "agent-sess-42" } });
  const service = makeService(fake);

  const session = await service.sessions.ensure(folder);
  assert.equal(session.id, "agent-sess-42");
  assert.equal(session.owned, false);
  assert.deepEqual(service.sessions.ownedIds(), []);

  await service.stop();
  assert.equal(logCount(fake, "session", "stop"), 0);
});

test("session manager replaces a stale session record once when the id already exists", async (t) => {
  const fake = setupFake(t, {});
  const folder = path.join(fake.dir, "stale-folder");
  fs.mkdirSync(folder, { recursive: true });
  const preferred = sessionIdForFolder(folder);
  writeJson(fake.stateFile, { sessions: { [preferred]: { active: false, folder } }, log: [], counts: {} });
  const service = makeService(fake);

  const session = await service.sessions.ensure(folder);
  assert.equal(session.id, preferred);
  assert.equal(session.owned, true);
  assert.equal(fake.readState().sessions[preferred].active, true);
  assert.deepEqual(fake.readState().stopped, [preferred]);
  assert.equal(logCount(fake, "session", "start"), 2);
});

test("runInSession retries once with a fresh session when the session vanished", async (t) => {
  const fake = setupFake(t, { goneOnce: true, nodes: SAMPLE_NODES });
  const { folder, file } = makeProject(fake.dir);
  const service = makeService(fake);
  const binary = service.binary();
  assert.equal(binary, fakeBinary);

  const envelope = await service.runInSession(folder, (sessionId) =>
    service.runWith(binary, ["project", "info", "--project", file, "--session-id", sessionId, "--json"]),
  );
  assert.equal(envelope.ok, true);
  assert.equal(envelope.data.name, "Demo Project");
  assert.equal(logCount(fake, "project", "info"), 2);
  assert.equal(fake.readState().goneFired, true);
  const session = service.sessions.cached(folder);
  assert.equal(fake.readState().sessions[session.id].active, true);
  await service.stop();
});

test("getSnapshot reports no-project, ready and cached frames and renders previews once", async (t) => {
  const fake = setupFake(t, {
    projectInfo: { animations: { clips: 2, channels: 4, keyframes: 9, nodes: 2 } },
    timeline: SAMPLE_TIMELINE,
    nodes: SAMPLE_NODES,
    validation: { valid: true, errors: 0, warnings: 1, diagnostics: [{ severity: "warning", code: "W001", message: "Text is close to the edge." }] },
  });
  const { folder, file } = makeProject(fake.dir);
  const service = makeService(fake);

  // No active project yet.
  let snapshot = await getSnapshot(service);
  assert.equal(snapshot.state, "no-project");
  assert.equal(snapshot.project, null);
  assert.equal(snapshot.ninocutVersion, "2.0.0");

  // Active project file removed -> still no-project with a clear message.
  service.state.setActiveProject(file);
  snapshot = await getSnapshot(service, { frame: 0 });
  assert.equal(snapshot.state, "ready");
  assert.equal(snapshot.project.name, "Demo Project");
  assert.equal(snapshot.project.path, file);
  assert.equal(snapshot.project.folder, folder);
  assert.equal(snapshot.project.width, 1920);
  assert.equal(snapshot.project.height, 1080);
  assert.equal(snapshot.project.fpsText, "30/1");
  assert.equal(snapshot.project.sceneHash, "scenehash0123456789");
  assert.equal(snapshot.project.hasTimeline, true);
  assert.equal(snapshot.project.duration, 8);
  assert.equal(snapshot.project.durationFrames, 240);
  assert.equal(snapshot.project.frameRate.numerator, 30);
  assert.equal(snapshot.project.timeline.tracks, 2);
  assert.equal(snapshot.project.timeline.clips, 2);
  assert.equal(snapshot.project.nodeCount, 3);
  assert.equal(snapshot.project.validation.valid, true);
  assert.equal(snapshot.project.validation.warnings, 1);
  assert.equal(snapshot.frameCount, 240);
  assert.equal(snapshot.frame, 0);
  assert.equal(snapshot.nodes.length, 3);
  assert.equal(snapshot.nodes.find((node) => node.id === "card").bounds.width, 590.4);
  assert.equal(snapshot.nodes.find((node) => node.id === "title").visible, false);
  assert.equal(snapshot.tracks.length, 2);
  assert.equal(snapshot.tracks[1].clips[0].duration, 2.6);
  assert.deepEqual(snapshot.markers, [{ time: 2, name: "Hook" }]);
  assert.equal(snapshot.error, null);
  assert.equal(snapshot.ninocutVersion, "2.0.0");

  const infoCalls = logCount(fake, "project", "info");
  const queryCalls = logCount(fake, "node", "query");
  assert.equal(infoCalls, 1);

  // Same file state + frame -> served from the cache.
  snapshot = await inspectProject(service, file, 0);
  assert.equal(logCount(fake, "project", "info"), infoCalls);
  assert.equal(logCount(fake, "node", "query"), queryCalls);

  // Another frame -> card only exists on frames 0 and 60.
  snapshot = await getSnapshot(service, { frame: 120 });
  assert.equal(snapshot.frame, 120);
  assert.equal(snapshot.nodes.length, 2);
  assert.equal(snapshot.nodes.some((node) => node.id === "card"), false);
  assert.equal(logCount(fake, "project", "info"), infoCalls + 1);
  const queryArgs = fake.readState().log.filter((entry) => entry[0] === "node" && entry[1] === "query").pop();
  assert.ok(queryArgs.includes("120"), "node query must run at the requested frame");
  assert.equal(logCount(fake, "project", "validate"), 2);

  // Preview rendering at frame 120: fake CLI writes a 500x281 PNG.
  const rendered = await renderPreviewFrame(service, { frame: 120, width: 500 });
  assert.equal(rendered.info.frame, 120);
  assert.equal(rendered.info.width, 500);
  assert.equal(rendered.info.height, 281);
  assert.equal(rendered.info.projectWidth, 1920);
  assert.equal(rendered.info.projectHeight, 1080);
  assert.equal(rendered.info.cached, false);
  assert.equal(rendered.info.sceneHash, "scenehash0123456789");
  const bytes = Buffer.from(rendered.data, "base64");
  assert.deepEqual(pngDimensions(bytes), { width: 500, height: 281 });
  const previewFile = path.join(folder, ".ninocut", "codex-panel", "preview-scenehash012-120-500.png");
  assert.equal(fs.existsSync(previewFile), true);
  assert.equal(fs.existsSync(path.join(folder, ".ninocut", "codex-panel", "preview-scenehash012-120-500.partial.png")), false);
  assert.equal(logCount(fake, "render", "start"), 1);
  const renderArgs = fake.readState().log.find((entry) => entry[0] === "render" && entry[1] === "start");
  assert.ok(renderArgs.includes("--quality") && renderArgs.includes("preview") && renderArgs.includes("cpu"));
  assert.ok(renderArgs.includes("--frame") && renderArgs.includes("120"));

  // On-disk preview is reused unless force is set.
  const cached = await renderPreviewFrame(service, { frame: 120, width: 500 });
  assert.equal(cached.info.cached, true);
  assert.equal(cached.info.renderMs, 0);
  assert.equal(logCount(fake, "render", "start"), 1);
  const forced = await renderPreviewFrame(service, { frame: 120, width: 500, force: true });
  assert.equal(forced.info.cached, false);
  assert.equal(logCount(fake, "render", "start"), 2);

  // Width is clamped to 160..1280.
  const wide = await renderPreviewFrame(service, { frame: 0, width: 5000 });
  assert.equal(wide.info.width, 1280);
  assert.equal(wide.info.height, 720);
  const narrow = await renderPreviewFrame(service, { frame: 0, width: 10 });
  assert.equal(narrow.info.width, 160);
  assert.equal(narrow.info.height, 90);

  // Summaries carry the important facts for the model.
  const summary = snapshotSummary(snapshot);
  assert.match(summary, /NinoCut project "Demo Project" is active in the NinoCut panel\./);
  assert.match(summary, /File: .*project\.json/);
  assert.match(summary, /Canvas: 1920x1080 @ 30\/1 fps; 8s \(240 frames\)\./);
  assert.match(summary, /Validation: valid \(0 error\(s\), 1 warning\(s\)\)\./);
  await service.stop();
});

test("scene animation projects without a timeline use the scene animation length", async (t) => {
  const fake = setupFake(t, {
    timeline: { exists: false },
    animationClips: { clips: [{ clip: { start: { numerator: 1, denominator: 1 }, duration: { numerator: 3, denominator: 1 } } }] },
    nodes: SAMPLE_NODES,
  });
  const { file } = makeProject(fake.dir);
  const service = makeService(fake);
  const snapshot = await inspectProject(service, file, 0);
  assert.equal(snapshot.project.hasTimeline, false);
  assert.equal(snapshot.project.duration, 4);
  assert.equal(snapshot.project.durationFrames, 120);
  assert.equal(snapshot.frameCount, 120);
  assert.deepEqual(snapshot.tracks, []);
  assert.equal(snapshotSummary(snapshot).includes("No timeline yet"), true);
});

test("getSnapshot surfaces unavailable, missing-file and session failure states cleanly", async (t) => {
  // Unavailable: no binary anywhere.
  const bareDir = makeTempDir(t);
  const bareEnv = { NINOCUT_CODEX_STATE_DIR: path.join(bareDir, "state"), LOCALAPPDATA: path.join(bareDir, "local"), XDG_DATA_HOME: path.join(bareDir, "data"), HOME: bareDir };
  const bareService = new NinocutService({ env: bareEnv, stateDir: path.join(bareDir, "state"), home: bareDir, platform: process.platform });
  const unavailable = await getSnapshot(bareService);
  assert.equal(unavailable.state, "unavailable");
  assert.match(unavailable.message, /NinoCut CLI was not found/);
  assert.throws(() => fs.statSync("-"), /ENOENT/);

  // Session failure: fake refuses to start sessions.
  const fake = setupFake(t, { startError: "sessions are broken", nodes: SAMPLE_NODES });
  const { file } = makeProject(fake.dir);
  const service = makeService(fake);
  await assert.rejects(() => inspectProject(service, file, 0), /sessions are broken/);
  service.state.setActiveProject(file);
  const errored = await getSnapshot(service, { frame: 0 });
  assert.equal(errored.state, "error");
  assert.match(errored.message, /Could not read the NinoCut project: sessions are broken/);
  assert.equal(errored.error, "sessions are broken");

  // Active project deleted -> no-project, not an error.
  fs.rmSync(file);
  const gone = await getSnapshot(service, { frame: 0 });
  assert.equal(gone.state, "no-project");
  assert.match(gone.message, /no longer exists/);
});

function releasePayload(version, assets) {
  return {
    tag_name: "v" + version,
    html_url: "https://github.com/theMikudev/NinoCut/releases/tag/v" + version,
    tarball_url: "https://api.github.com/repos/theMikudev/NinoCut/tarball/v" + version,
    assets: assets.map((asset) => ({ name: asset.name, browser_download_url: asset.url, size: asset.bytes?.length ?? 10, digest: null })),
  };
}

function makeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const key = Object.keys(routes).find((pattern) => String(url).includes(pattern));
    if (!key) return new Response("not found", { status: 404 });
    const route = routes[key];
    if (route instanceof Response) return route;
    if (route && typeof route === "object" && !(route instanceof Uint8Array)) {
      return new Response(JSON.stringify(route), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(route, { status: 200 });
  };
  return { fetchImpl, calls };
}

test("runSetup keeps a pinned older CLI, refreshes skills and reports plugin status", async (t) => {
  const skillsZip = zipStored({
    "skills/editor-cli/SKILL.md": "# Editor CLI\n",
    "skills/video-creation/SKILL.md": "# Video Creation\n",
    "README.txt": "ignored",
  });
  const official = [
    { id: "mainfx.blur", tag: "v3.0.1", status: "planned" },
    { id: "mainfx.glow", tag: "v3.0.1", status: "planned" },
  ];
  const installed = [
    { id: "mainfx.blur", tag: "v3.0.1", version: "3.0.1", asset: "blur.wasm" },
    { id: "mainfx.glow", tag: "v3.0.1", version: "3.0.1", asset: "glow.wasm" },
  ];
  const fake = setupFake(t, { version: "1.11.0", latestVersion: "1.17.0", pluginsInstalled: installed, pluginsOfficial: official });
  const { fetchImpl, calls } = makeFetch({
    "/releases/latest": releasePayload("1.17.0", [
      { name: "NinoCut-Setup.exe", url: "https://example.test/NinoCut-Setup.exe" },
      { name: "NinoCut-1.17.0-linux-x86_64.tar.gz", url: "https://example.test/linux.tar.gz" },
      { name: "NinoCut-1.17.0-skills.zip", url: "https://example.test/NinoCut-1.17.0-skills.zip", bytes: skillsZip },
    ]),
    "NinoCut-1.17.0-skills.zip": skillsZip,
  });
  const service = makeService(fake, { fetchImpl });

  const result = await runSetup(service);
  assert.equal(result.binary.path, fakeBinary);
  assert.equal(result.binary.version, "1.11.0");
  assert.equal(result.binary.pinned, true);
  assert.equal(result.binary.source, "env");
  assert.equal(result.update.action, "pinned");
  assert.match(result.update.message, /older than the latest release 1\.17\.0/);
  assert.match(result.update.message, /NINOCUT_BIN/);
  assert.equal(result.update.updateAvailable, true);
  assert.equal(result.update.latest, "1.17.0");
  assert.equal(result.update.current, "1.11.0");

  assert.equal(result.skills.refreshed, true);
  assert.equal(result.skills.count, 2);
  assert.deepEqual(result.skills.names, ["editor-cli", "video-creation"]);
  assert.equal(result.skills.error, null);
  assert.equal(result.skills.dir, path.join(fake.stateDir, "skills"));
  assert.equal(fs.readFileSync(path.join(result.skills.dir, "editor-cli", "SKILL.md"), "utf8"), "# Editor CLI\n");
  assert.equal(fs.existsSync(path.join(result.skills.dir, "README.txt")), false);

  assert.equal(result.plugins.checked, true);
  assert.equal(result.plugins.installed, 2);
  assert.equal(result.plugins.refreshed, false);
  assert.equal(result.plugins.updated, null);
  assert.match(result.plugins.message, /up to date \(2 installed\)/);
  assert.equal(result.ok, true);
  assert.equal(logCount(fake, "update"), 0, "a pinned binary must not be updated");
  assert.equal(logCount(fake, "plugin", "install-official"), 1, "only the dry-run check runs when plugins are current");
  assert.ok(calls.some((url) => url.includes("/releases/latest")));
  assert.ok(calls.some((url) => url.endsWith("NinoCut-1.17.0-skills.zip")));

  const summary = setupSummary(result);
  assert.match(summary, /NinoCut setup finished\./);
  assert.match(summary, /Update: NinoCut 1\.11\.0 is older than the latest release 1\.17\.0/);
  assert.match(summary, /Skills: 2 skill\(s\) in .* \(refreshed\) — editor-cli, video-creation/);
  assert.match(summary, /Effect plugins: All official effect plugins are up to date \(2 installed\)\./);

  // Plugin checks are cached for six hours unless forced.
  const second = await runSetup(service, { refreshPlugins: true, refreshSkills: false, force: false });
  assert.equal(second.plugins.checked, false);
  assert.match(second.plugins.message, /skipped/);
  assert.equal(second.skills.refreshed, false);
  assert.equal(second.skills.count, 2);
  assert.equal(second.update.action, "pinned");
  const forced = await runSetup(service, { refreshPlugins: true, refreshSkills: false, force: true });
  assert.equal(forced.plugins.checked, true);
  assert.equal(logCount(fake, "plugin", "install-official", "--dry-run"), 2);
});

test("runSetup installs missing/outdated effect plugins, restarts owned sessions and clears pins", async (t) => {
  const fake = setupFake(t, {
    version: "1.17.0",
    latestVersion: "1.17.0",
    pluginsInstalled: [{ id: "mainfx.blur", tag: "v3.0.0", version: "3.0.0", asset: "blur.wasm" }],
    pluginsOfficial: [
      { id: "mainfx.blur", tag: "v3.0.1", status: "planned" },
      { id: "mainfx.glow", tag: "v3.0.1", status: "planned" },
    ],
    pluginsInstall: { counts: { updated: 1, installed: 1, failed: 0 } },
  });
  const { fetchImpl } = makeFetch({
    "/releases/latest": releasePayload("1.17.0", [{ name: "NinoCut-1.17.0-skills.zip", url: "https://example.test/skills.zip" }]),
  });
  const service = makeService(fake, { fetchImpl });
  const folder = path.join(fake.dir, "proj");
  fs.mkdirSync(folder, { recursive: true });
  const owned = await service.sessions.ensure(folder);
  assert.equal(owned.owned, true);

  const result = await runSetup(service, { refreshSkills: false });
  assert.equal(result.update.action, "none");
  assert.match(result.update.message, /up to date/);
  assert.equal(result.update.updateAvailable, false);
  assert.equal(result.plugins.checked, true);
  assert.equal(result.plugins.refreshed, true);
  assert.equal(result.plugins.updated, 1);
  assert.equal(result.plugins.installedNew, 1);
  assert.equal(result.plugins.failed, 0);
  assert.match(result.plugins.message, /1 updated, 1 installed/);
  assert.equal(logCount(fake, "plugin", "install-official"), 2, "dry-run + real install");
  assert.ok(result.notes.some((note) => /Restarted 1 NinoCut session to reload the updated effect plugins\./.test(note)));
  assert.equal(fake.readState().sessions[owned.id], undefined);
  assert.equal(service.sessions.ownedIds().length, 0);
  assert.equal(result.ok, true);

  // Pinning a binaryPath through setup writes config.json; an empty string clears it.
  await runSetup(service, { update: false, refreshSkills: false, refreshPlugins: false, binaryPath: fakeBinary });
  assert.equal(service.getConfig().binaryPath, fakeBinary);
  assert.equal(JSON.parse(fs.readFileSync(path.join(fake.stateDir, "config.json"), "utf8")).binaryPath, fakeBinary);
  await runSetup(service, { update: false, refreshSkills: false, refreshPlugins: false, binaryPath: "" });
  assert.equal(service.getConfig().binaryPath || "", "");
  assert.equal(fs.existsSync(path.join(fake.stateDir, "config.json")), true);
  assert.deepEqual(loadConfig(fake.stateDir), {});
});

test("runSetup falls back to the CLI's bundled skills when no skills asset exists", async (t) => {
  const fake = setupFake(t, {
    version: "2.0.0",
    latestVersion: "2.0.0",
    bundledSkills: { "editor-cli": "# bundled cli", "rendering": "# bundled rendering" },
  });
  const { fetchImpl, calls } = makeFetch({
    "/releases/latest": releasePayload("2.0.0", [{ name: "NinoCut-Setup.exe", url: "https://example.test/setup.exe" }]),
  });
  const service = makeService(fake, { fetchImpl });
  const result = await runSetup(service, { refreshPlugins: false });
  assert.equal(result.update.action, "none");
  assert.equal(result.skills.refreshed, true);
  assert.equal(result.skills.error, null);
  assert.deepEqual(result.skills.names, ["editor-cli", "rendering"]);
  assert.equal(fs.readFileSync(path.join(result.skills.dir, "rendering", "SKILL.md"), "utf8"), "# bundled rendering");
  assert.equal(calls.length, 1);
  assert.equal(logCount(fake, "--get-skills"), 1);
  assert.equal(result.ok, true);
});

test("runSetup fails cleanly when no binary exists and the release has no installer asset", async (t) => {
  const dir = makeTempDir(t);
  const stateDir = path.join(dir, "state");
  const env = { NINOCUT_CODEX_STATE_DIR: stateDir, LOCALAPPDATA: path.join(dir, "local"), XDG_DATA_HOME: path.join(dir, "data"), HOME: dir, PATH: path.join(dir, "empty-path") };
  const { fetchImpl } = makeFetch({
    "/releases/latest": releasePayload("1.17.0", [{ name: "NinoCut-1.17.0-skills.zip", url: "https://example.test/skills.zip" }]),
  });
  const service = new NinocutService({ env, stateDir, home: dir, platform: process.platform, fetchImpl });
  const result = await runSetup(service, { refreshSkills: false, refreshPlugins: false });
  assert.equal(result.binary.path, null);
  assert.equal(result.update.action, "failed");
  assert.match(result.update.message, /has no installer asset for/);
  assert.equal(result.ok, false);
  const summary = setupSummary(result);
  assert.match(summary, /NinoCut setup finished with problems\./);
  assert.match(summary, /CLI: not found/);
});

test("buildStatus summarizes binary, release, skills, active project and TTS providers without leaking keys", async (t) => {
  const fake = setupFake(t, { version: "2.0.0", latestVersion: "2.1.0", nodes: SAMPLE_NODES });
  const { fetchImpl } = makeFetch({
    "/releases/latest": releasePayload("2.1.0", [{ name: "NinoCut-2.1.0-skills.zip", url: "https://example.test/skills.zip" }]),
  });
  writeJson(path.join(fake.stateDir, "skills", "editor-cli", "SKILL.md"), { ok: true });
  fs.writeFileSync(path.join(fake.stateDir, "skills", "editor-cli", "SKILL.md"), "# Editor");
  writeJson(path.join(fake.stateDir, "skills", "ignored", "notes.json"), {});
  writeJson(path.join(fake.stateDir, "skills", "rendering", "SKILL.md"), "# Rendering");

  const installRoot = standardInstallRoot(fake.env, process.platform, fake.dir);
  writeJson(path.join(installRoot, "ai-providers.json"), {
    schema: "ninocut.ai/v1",
    providers: [
      { id: "local-kitten", kind: "tts", model: "kitten-tts-nano-0.8", endpoint: "", runtime: "bundled", timeout_ms: 60000 },
      { id: "cloud-eleven", kind: "tts", model: "eleven_multilingual_v2", endpoint: "https://api.example.test/tts", api_key: "sk-super-secret-value", timeout_ms: 60000 },
      { id: "bridge", kind: "tts", model: "cli", endpoint: "", command: ["tts-cli", "{output}"], timeout_ms: 60000 },
      { id: "whisper", kind: "stt", model: "whisper-tiny", endpoint: "", runtime: "bundled", timeout_ms: 60000 },
    ],
  });

  const service = makeService(fake, { fetchImpl });
  const { folder, file } = makeProject(fake.dir);
  service.state.setActiveProject(file);
  await inspectProject(service, file, 0);

  const status = await buildStatus(service);
  assert.equal(status.ok, true);
  assert.equal(status.plugin.name, "ninocut");
  assert.equal(status.plugin.version, "0.1.0");
  assert.equal(status.binary.path, fakeBinary);
  assert.equal(status.binary.version, "2.0.0");
  assert.equal(status.binary.source, "env");
  assert.equal(status.binary.pinned, true);
  assert.equal(status.latest.version, "2.1.0");
  assert.equal(status.latest.updateAvailable, true);
  assert.equal(status.latest.error, null);
  assert.equal(status.activeProject.path, file);
  assert.equal(status.activeProject.folder, folder);
  assert.equal(status.activeProject.sessionId, sessionIdForFolder(folder));
  assert.deepEqual(status.recentProjects, [file]);
  assert.equal(status.skills.dir, path.join(fake.stateDir, "skills"));
  assert.equal(status.skills.exists, true);
  assert.deepEqual(status.skills.names, ["editor-cli", "rendering"]);
  assert.equal(status.tts.error, null);
  assert.deepEqual(
    status.tts.providers.map((provider) => [provider.id, provider.mode, provider.hasApiKey, provider.model]),
    [
      ["local-kitten", "bundled", false, "kitten-tts-nano-0.8"],
      ["cloud-eleven", "http", true, "eleven_multilingual_v2"],
      ["bridge", "command", false, "cli"],
    ],
  );
  assert.equal(JSON.stringify(status).includes("sk-super-secret-value"), false);
  assert.equal(status.stateDir, fake.stateDir);
  await service.stop();
});

test("buildStatus reports a missing CLI and release errors without throwing", async (t) => {
  const dir = makeTempDir(t);
  const stateDir = path.join(dir, "state");
  const env = { NINOCUT_CODEX_STATE_DIR: stateDir, LOCALAPPDATA: path.join(dir, "local"), XDG_DATA_HOME: path.join(dir, "data"), HOME: dir, PATH: path.join(dir, "empty-path") };
  const service = new NinocutService({
    env,
    stateDir,
    home: dir,
    platform: process.platform,
    fetchImpl: async () => new Response("rate limited", { status: 403 }),
  });
  const status = await buildStatus(service);
  assert.equal(status.ok, false);
  assert.equal(status.binary.path, null);
  assert.equal(status.latest.error.includes("HTTP 403"), true);
  assert.equal(status.skills.exists, false);
  assert.deepEqual(status.skills.names, []);
  assert.equal(status.tts.providers.length, 0);
  assert.equal(status.activeProject, null);
  const snapshot = await getSnapshot(service);
  assert.equal(snapshot.state, "unavailable");
  assert.equal(snapshotSummary(snapshot).includes("NinoCut CLI was not found"), true);
});