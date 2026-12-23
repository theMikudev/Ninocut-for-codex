import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PANEL_URI } from "../plugins/ninocut/src/shared/constants.ts";
import { SAMPLE_NODES, SAMPLE_TIMELINE, distDir, repoRoot, setupFake } from "./helpers/fixtures.mjs";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function connectServer(t, fake) {
  const serverFile = path.join(distDir, "server.js");
  assert.equal(fs.existsSync(serverFile), true, "dist/server.js is missing; run npm run build first");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverFile],
    cwd: repoRoot,
    env: {
      ...process.env,
      ...fake.env,
      // Keep status/setup offline: an unreachable loopback port fails fast.
      NINOCUT_CODEX_GITHUB_API: "http://127.0.0.1:9",
    },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const client = new Client({ name: "ninocut-test", version: "0.0.1" });
  await client.connect(transport);
  t.after(async () => {
    try {
      await client.close();
    } catch {
      // Already closed.
    }
  });
  return { client, stderr: () => stderr };
}

test("stdio server registers the panel entrypoint, resource and tools with the expected metadata", async (t) => {
  const fake = setupFake(t, {
    version: "2.0.0",
    nodes: SAMPLE_NODES,
    timeline: SAMPLE_TIMELINE,
    validation: { valid: true, errors: 0, warnings: 1, diagnostics: [{ severity: "warning", code: "W001", message: "Text is close to the edge." }] },
    bundledSkills: { "editor-cli": "# Bundled editor CLI", "video-creation": "# Bundled video creation" },
    pluginsInstalled: [],
    pluginsOfficial: [],
  });
  const { client } = await connectServer(t, fake);

  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["ninocut.panel", "ninocut.status", "ninocut.setup", "ninocut.openProject", "ninocut.createProject", "ninocut.getState", "ninocut.renderFrame"],
  );
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));

  // Thread entrypoint panel tool.
  const panelTool = byName["ninocut.panel"];
  assert.equal(panelTool._meta.ui.resourceUri, PANEL_URI);
  assert.deepEqual(panelTool._meta["openai/ui"], { entrypoints: [{ type: "thread" }] });
  assert.equal(panelTool._meta["openai/iconStyle"], "monochrome");
  assert.deepEqual(panelTool.icons.map((icon) => icon.theme), ["light", "dark"]);
  for (const icon of panelTool.icons) {
    assert.equal(icon.mimeType, "image/svg+xml");
    assert.deepEqual(icon.sizes, ["any"]);
    assert.ok(icon.src.startsWith("data:image/svg+xml,"));
    assert.match(decodeURIComponent(icon.src.slice("data:image/svg+xml,".length)), /<svg[^>]+viewBox="0 0 32 32"/);
  }
  assert.deepEqual(Object.keys(panelTool.inputSchema.properties || {}), []);
  assert.equal(panelTool.annotations.readOnlyHint, true);

  // Schema conversion for a tool with arguments.
  const setupTool = byName["ninocut.setup"];
  assert.deepEqual(Object.keys(setupTool.inputSchema.properties).sort(), ["binaryPath", "force", "refreshPlugins", "refreshSkills", "update"]);
  assert.equal(setupTool.inputSchema.properties.update.type, "boolean");
  assert.equal(setupTool.inputSchema.properties.binaryPath.type, "string");
  assert.equal(setupTool.annotations.openWorldHint, true);
  assert.match(setupTool.description, /official NinoCut-MainFX effect plugins/);

  // App-only tools are hidden from the model.
  for (const name of ["ninocut.getState", "ninocut.renderFrame"]) {
    assert.deepEqual(byName[name]._meta, { ui: { visibility: ["app"] } });
  }
  assert.deepEqual(byName["ninocut.openProject"].inputSchema.required, ["path"]);
  assert.deepEqual(byName["ninocut.createProject"].inputSchema.required, ["name"]);

  // The UI resource carries the app HTML and host metadata.
  const { resources } = await client.listResources();
  assert.deepEqual(resources.map((resource) => resource.uri), [PANEL_URI]);
  const read = await client.readResource({ uri: PANEL_URI });
  assert.equal(read.contents.length, 1);
  const content = read.contents[0];
  assert.equal(content.uri, PANEL_URI);
  assert.equal(content.mimeType, "text/html;profile=mcp-app");
  assert.deepEqual(content._meta["openai/ui"], { preferredDisplayMode: "fullscreen", availableDisplayModes: ["fullscreen"] });
  assert.deepEqual(content._meta.ui, { prefersBorder: true });
  assert.equal(content.text, fs.readFileSync(path.join(distDir, "app.html"), "utf8"));
});

test("stdio server tools work end to end: status, setup, create/open project, state and preview frames", async (t) => {
  const fake = setupFake(t, {
    version: "2.0.0",
    nodes: SAMPLE_NODES,
    timeline: SAMPLE_TIMELINE,
    validation: { valid: true, errors: 0, warnings: 1, diagnostics: [{ severity: "warning", code: "W001", message: "Text is close to the edge." }] },
    bundledSkills: { "editor-cli": "# Bundled editor CLI", "video-creation": "# Bundled video creation" },
    pluginsInstalled: [],
    pluginsOfficial: [],
  });
  const { client } = await connectServer(t, fake);

  // status before anything is configured: CLI found, no project, offline release check.
  const status = await client.callTool({ name: "ninocut.status", arguments: {} });
  assert.equal(status.isError, undefined);
  assert.equal(status.structuredContent.ok, true);
  assert.equal(status.structuredContent.binary.version, "2.0.0");
  assert.equal(status.structuredContent.activeProject, null);
  assert.equal(status.structuredContent.skills.exists, false);
  assert.match(status.structuredContent.latest.error, /HTTP|fetch|ECONNREFUSED|connect|timeout|abort/i);
  assert.match(status.content[0].text, /NinoCut plugin 0\.1\.0/);
  assert.match(status.content[0].text, /NinoCut CLI: .*fake-ninocut\.mjs — version 2\.0\.0 \(env, pinned\)/);

  // setup with no reachable release: update skipped, skills come from the binary fallback, plugin dry-run is clean.
  const setup = await client.callTool({ name: "ninocut.setup", arguments: { force: true } });
  assert.equal(setup.isError, undefined);
  assert.equal(setup.structuredContent.ok, true);
  assert.equal(setup.structuredContent.update.action, "skipped");
  assert.equal(setup.structuredContent.skills.refreshed, true);
  assert.deepEqual(setup.structuredContent.skills.names, ["editor-cli", "video-creation"]);
  assert.equal(setup.structuredContent.plugins.checked, true);
  assert.equal(setup.structuredContent.plugins.refreshed, false);
  assert.match(setup.structuredContent.plugins.message, /No official effect plugins were reported/);
  assert.match(setup.content[0].text, /NinoCut setup finished\./);
  assert.equal(fs.existsSync(path.join(setup.structuredContent.skills.dir, "editor-cli", "SKILL.md")), true);

  // createProject stages inside the target folder, moves the slug project up and makes it active.
  const parent = path.join(fake.dir, "videos");
  const created = await client.callTool({ name: "ninocut.createProject", arguments: { name: "Server Test", folder: parent } });
  assert.equal(created.isError, undefined, created.content?.[0]?.text);
  const createdSnapshot = created.structuredContent;
  assert.equal(createdSnapshot.schema, "ninocut.codex.panel/v1");
  assert.equal(createdSnapshot.state, "ready");
  const projectFile = path.join(parent, "Server-Test", "project.json");
  assert.equal(createdSnapshot.project.path, projectFile);
  assert.equal(fs.existsSync(projectFile), true);
  assert.equal(fs.existsSync(path.join(parent, "Server-Test", "project.json")), true);
  assert.equal(fs.readdirSync(parent).some((entry) => entry.startsWith(".ninocut-create-")), false, "staging dir must be cleaned up");
  assert.equal(createdSnapshot.frameCount, 240);
  assert.equal(createdSnapshot.nodes.length, 3);
  assert.match(created.content[0].text, /Created NinoCut project\./);

  // Creating the same project again fails cleanly with project_exists and leaves no staging directory.
  const duplicate = await client.callTool({ name: "ninocut.createProject", arguments: { name: "Server Test", folder: parent } });
  assert.equal(duplicate.isError, true);
  assert.match(duplicate.content[0].text, /^project_exists:/);
  assert.equal(fs.readdirSync(parent).filter((entry) => entry.startsWith(".ninocut-create-")).length, 0);

  // getState returns snapshots per frame.
  const state0 = await client.callTool({ name: "ninocut.getState", arguments: { frame: 0 } });
  assert.equal(state0.isError, undefined);
  assert.equal(state0.structuredContent.frame, 0);
  assert.equal(state0.structuredContent.nodes.length, 3);
  assert.equal(state0.structuredContent.tracks.length, 2);
  const state120 = await client.callTool({ name: "ninocut.getState", arguments: { frame: 120 } });
  assert.equal(state120.structuredContent.frame, 120);
  assert.equal(state120.structuredContent.nodes.length, 2);
  assert.equal(state120.structuredContent.markers.length, 1);

  // renderFrame returns a PNG image block plus structured info; second call hits the frame cache.
  const rendered = await client.callTool({ name: "ninocut.renderFrame", arguments: { frame: 0, width: 320 } });
  assert.equal(rendered.isError, undefined, rendered.content?.[0]?.text);
  const image = rendered.content.find((block) => block.type === "image");
  assert.equal(image.mimeType, "image/png");
  assert.ok(Buffer.from(image.data, "base64").subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));
  assert.equal(rendered.structuredContent.width, 320);
  assert.equal(rendered.structuredContent.height, 180);
  assert.equal(rendered.structuredContent.cached, false);
  assert.equal(rendered.structuredContent.frame, 0);
  assert.equal(fs.existsSync(path.join(parent, "Server-Test", ".ninocut", "codex-panel", "preview-scenehash012-0-320.png")), true);
  const renderedAgain = await client.callTool({ name: "ninocut.renderFrame", arguments: { frame: 0, width: 320 } });
  assert.equal(renderedAgain.structuredContent.cached, true);
  assert.ok(renderedAgain.content.some((block) => block.type === "text" && /cached/.test(block.text)));

  // Invalid arguments are rejected by the input schema.
  const bad = await client.callTool({ name: "ninocut.renderFrame", arguments: { frame: -3, width: 9000 } });
  assert.equal(bad.isError, true);

  // openProject switches the active project by folder or file; missing paths fail with a clear error.
  const opened = await client.callTool({ name: "ninocut.openProject", arguments: { path: path.join(parent, "Server-Test"), frame: 60 } });
  assert.equal(opened.isError, undefined, opened.content?.[0]?.text);
  assert.equal(opened.structuredContent.frame, 60);
  assert.equal(opened.structuredContent.project.path, projectFile);
  const openedFile = await client.callTool({ name: "ninocut.openProject", arguments: { path: projectFile, frame: 0 } });
  assert.equal(openedFile.structuredContent.project.path, projectFile);
  const missing = await client.callTool({ name: "ninocut.openProject", arguments: { path: path.join(fake.dir, "does-not-exist") } });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /^project_not_found:/);

  // The panel entrypoint tool summarizes the active project and embeds the snapshot.
  const panel = await client.callTool({ name: "ninocut.panel", arguments: {} });
  assert.equal(panel.isError, undefined);
  assert.equal(panel.structuredContent.state, "ready");
  assert.equal(panel.structuredContent.project.path, projectFile);
  assert.match(panel.content[0].text, /NinoCut project "Server Test" is active in the NinoCut panel\./);
  assert.match(panel.content[0].text, /NinoCut 2\.0\.0; panel schema ninocut\.codex\.panel\/v1\./);

  // status now reports the active project and its session.
  const statusAfter = await client.callTool({ name: "ninocut.status", arguments: {} });
  assert.equal(statusAfter.structuredContent.activeProject.path, projectFile);
  assert.match(statusAfter.structuredContent.activeProject.sessionId, /^codex-[0-9a-f]{12}$/);
  assert.deepEqual(statusAfter.structuredContent.skills.names, ["editor-cli", "video-creation"]);
  assert.match(statusAfter.content[0].text, /Active project: .*Server-Test.*project\.json/);
  assert.match(statusAfter.content[0].text, /Skills: 2 available in /);

  // Closing the transport lets the server shut down and stop the sessions it owns.
  await client.close();
  let active = [];
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const state = fake.readState();
    active = Object.entries(state.sessions || {}).filter(([, session]) => session.active).map(([id]) => id);
    if (active.length === 0) break;
    await sleep(100);
  }
  assert.deepEqual(active, [], "owned NinoCut sessions must be stopped when the server exits");
});