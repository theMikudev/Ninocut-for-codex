import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PLUGIN_VERSION, PLUGIN_NAME, PANEL_URI, CONTEXT_SCHEMA, PANEL_SCHEMA } from "../plugins/ninocut/src/shared/constants.ts";
import { distDir, pluginDir, repoRoot } from "./helpers/fixtures.mjs";

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const rootManifest = readJson(path.join(pluginDir, "plugin.json"));
const codexManifest = readJson(path.join(pluginDir, ".codex-plugin", "plugin.json"));
const mcp = readJson(path.join(pluginDir, "mcp.json"));
const dotMcp = readJson(path.join(pluginDir, ".mcp.json"));
const marketplace = readJson(path.join(repoRoot, ".agents", "plugins", "marketplace.json"));
const pkg = readJson(path.join(repoRoot, "package.json"));
const ALLOWED_CATEGORIES = ["Productivity", "Creativity", "Developer Tools", "Business & Operations", "Data & Analytics", "Communication", "Education & Research", "Security", "Finance", "Healthcare", "Travel", "Entertainment", "Other"];

test("plugin manifest follows the Agent Plugins 1.0.0 schema and stays in sync with the codex overlay", () => {
  assert.equal(rootManifest.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
  assert.equal(rootManifest.name, "ninocut");
  assert.equal(rootManifest.version, PLUGIN_VERSION);
  assert.equal(rootManifest.version, pkg.version);
  assert.ok(rootManifest.description.length > 20 && rootManifest.description.length <= 4000);
  assert.equal(rootManifest.author.name, "theMikudev");
  assert.equal(rootManifest.license, "MIT");
  assert.equal(rootManifest.repository, "https://github.com/theMikudev/Ninocut-for-codex");
  assert.equal(rootManifest.homepage, rootManifest.repository);
  assert.ok(Array.isArray(rootManifest.keywords) && rootManifest.keywords.length > 0 && rootManifest.keywords.length <= 25);
  // The portable schema only allows these root keys.
  const allowedRootKeys = ["$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions"];
  assert.deepEqual(Object.keys(rootManifest).filter((key) => !allowedRootKeys.includes(key)), []);

  const iface = rootManifest.extensions["com.openai"].interface;
  assert.deepEqual(codexManifest.interface, iface, "both manifests must present the same interface");
  for (const key of ["name", "version", "description", "author", "homepage", "repository", "license", "keywords"]) {
    assert.deepEqual(codexManifest[key], rootManifest[key], "codex overlay field " + key + " must match the root manifest");
  }
  assert.equal("$schema" in codexManifest, false, "Codex compatibility manifests omit $schema");
  assert.equal(codexManifest.skills, "./skills/");
  assert.equal(codexManifest.mcpServers, "./.mcp.json");
  assert.equal(fs.existsSync(path.join(pluginDir, "skills", "ninocut", "SKILL.md")), true);
  assert.equal(fs.existsSync(path.join(pluginDir, ".mcp.json")), true);
  assert.equal(fs.existsSync(path.join(pluginDir, "mcp.json")), true);
});

test("interface metadata, brand assets and links are valid", () => {
  const iface = rootManifest.extensions["com.openai"].interface;
  assert.equal(iface.displayName, "NinoCut");
  assert.ok(iface.shortDescription.length > 0 && iface.shortDescription.length <= 80);
  assert.ok(iface.longDescription.length > 80);
  assert.equal(iface.developerName, "theMikudev");
  assert.ok(ALLOWED_CATEGORIES.includes(iface.category));
  assert.ok(Array.isArray(iface.capabilities) && iface.capabilities.every((item) => typeof item === "string" && item.length > 0));
  for (const key of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"]) assert.match(iface[key], /^https:\/\//, key + " must be https");
  assert.ok(Array.isArray(iface.defaultPrompt) && iface.defaultPrompt.length >= 1 && iface.defaultPrompt.every((prompt) => typeof prompt === "string" && prompt.length > 0));
  assert.match(iface.brandColor, /^#[0-9a-fA-F]{6}$/);
  assert.match(iface.brandColorDark, /^#[0-9a-fA-F]{6}$/);
  assert.equal(iface.brandColor, "#FF4533");
  assert.equal("composerIconDark" in iface, true);

  for (const key of ["composerIcon", "composerIconDark", "logo", "logoDark"]) {
    const value = iface[key];
    assert.ok(typeof value === "string" && value.startsWith("./assets/"), key + " must live under ./assets/");
    const file = path.join(pluginDir, value);
    assert.equal(fs.existsSync(file), true, key + " file is missing: " + value);
    assert.ok(fs.statSync(file).size < 5 * 1024 * 1024, key + " must stay below 5 MiB");
  }
  for (const link of [iface.privacyPolicyURL, iface.termsOfServiceURL]) {
    const relative = link.replace("https://github.com/theMikudev/Ninocut-for-codex/blob/main/", "");
    assert.equal(fs.existsSync(path.join(repoRoot, relative)), true, "linked file must exist in the repo: " + relative);
  }
});

test("icons are monochrome 32x32 stroke SVGs for light and dark themes", () => {
  for (const [file, color] of [
    ["assets/icon.svg", "#27272a"],
    ["assets/icon-dark.svg", "#f4f4f5"],
  ]) {
    const svg = fs.readFileSync(path.join(pluginDir, file), "utf8");
    assert.match(svg, /viewBox="0 0 32 32"/);
    assert.match(svg, /fill="none"/);
    assert.match(svg, new RegExp('stroke="' + color + '"'));
    const colors = [...svg.matchAll(/(?:stroke|fill)="(#[0-9a-fA-F]{3,8})"/g)].map((match) => match[1].toLowerCase());
    for (const used of colors) assert.ok([color, "#27272a", "#f4f4f5"].includes(used), file + " uses an unexpected colour " + used);
  }
  for (const file of ["assets/logo.svg", "assets/logo-dark.svg"]) {
    const svg = fs.readFileSync(path.join(pluginDir, file), "utf8");
    assert.match(svg, /width="256" height="256" viewBox="0 0 256 256"/);
    assert.match(svg, /linearGradient/);
  }
});

test("bundled MCP configuration points at the bundled stdio server", () => {
  assert.equal(mcp.$schema, "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json");
  assert.deepEqual(Object.keys(mcp.mcpServers), ["ninocut"]);
  const server = mcp.mcpServers.ninocut;
  assert.equal(server.type, "stdio");
  assert.equal(server.command, "node");
  assert.deepEqual(server.args, ["${PLUGIN_ROOT}/dist/server.js"]);
  assert.equal(server.cwd, "${PLUGIN_ROOT}");
  assert.deepEqual(dotMcp.mcpServers.ninocut, { command: "node", args: ["./dist/server.js"], cwd: "." });
  assert.equal(fs.existsSync(path.join(distDir, "server.js")), true, "run npm run build first");
});

test("marketplace registers the plugin from ./plugins/ninocut", () => {
  assert.equal(marketplace.name, "ninocut");
  assert.equal(marketplace.interface.displayName, "NinoCut");
  assert.equal(marketplace.plugins.length, 1);
  const entry = marketplace.plugins[0];
  assert.equal(entry.name, "ninocut");
  assert.equal(entry.source.source, "local");
  assert.equal(entry.source.path, "./plugins/ninocut");
  assert.ok(entry.source.path.startsWith("./"));
  assert.equal(path.resolve(repoRoot, entry.source.path), path.resolve(pluginDir));
  assert.equal(fs.existsSync(path.resolve(repoRoot, entry.source.path, "plugin.json")), true);
  assert.equal(entry.policy.installation, "AVAILABLE");
  assert.equal(entry.policy.authentication, "ON_INSTALL");
  assert.equal(entry.category, rootManifest.extensions["com.openai"].interface.category);
  assert.ok(ALLOWED_CATEGORIES.includes(entry.category));
});

test("bundled dist artifacts are complete and self-contained", () => {
  const html = fs.readFileSync(path.join(distDir, "app.html"), "utf8");
  assert.ok(html.startsWith("<!doctype html>"));
  assert.equal(html.includes("/* APP_STYLES */"), false, "styles must be inlined");
  assert.equal(html.includes("<!-- APP_SCRIPT -->"), false, "the app script must be inlined");
  assert.equal((html.match(/<\/script>/g) || []).length, 1, "exactly one closing script tag");
  assert.equal(html.split("<script>").length - 1, 1, "exactly one inline script");
  assert.match(html, /@layer base/, "the @openai/mcp-extensions base styles are inlined");
  assert.match(html, /NinoCut panel/, "the app code is inlined");
  assert.match(html, /ui\/update-model-context|updateModelContext/);
  assert.ok(html.length > 200_000 && html.length < 2_000_000);
  for (const name of ["icon.svg", "icon-dark.svg"]) {
    assert.equal(fs.readFileSync(path.join(distDir, name), "utf8"), fs.readFileSync(path.join(pluginDir, "assets", name), "utf8"));
  }
  const server = fs.readFileSync(path.join(distDir, "server.js"), "utf8");
  assert.match(server, /^import \{ createRequire as __ncCreateRequire \} from "node:module";/);
  assert.match(server, /ninocut\.panel/);
  assert.match(server, /ui:\/\/ninocut\/panel/);
  assert.equal(/from "@modelcontextprotocol\/sdk/.test(server) && /from "@openai\//.test(server), false, "server.js must not import bare packages");
  assert.ok(fs.statSync(path.join(distDir, "server.js")).size > 100_000);
  assert.equal(PANEL_URI, "ui://ninocut/panel");
  assert.equal(PANEL_SCHEMA, "ninocut.codex.panel/v1");
  assert.equal(CONTEXT_SCHEMA, "ninocut.codex.context/v1");
  assert.equal(PLUGIN_NAME, "ninocut");
});

test("the bundled skill and its references are complete", () => {
  const skillFile = path.join(pluginDir, "skills", "ninocut", "SKILL.md");
  // Normalise CRLF so the test behaves the same on Windows checkouts.
  const skill = fs.readFileSync(skillFile, "utf8").replace(/\r\n/g, "\n");
  assert.ok(skill.startsWith("---\n"));
  const frontmatter = skill.slice(4, skill.indexOf("\n---", 4));
  const fields = Object.fromEntries(frontmatter.split("\n").map((line) => [line.slice(0, line.indexOf(":")).trim(), line.slice(line.indexOf(":") + 1).trim()]));
  assert.equal(fields.name, "ninocut");
  assert.ok(fields.description.length > 100 && fields.description.length <= 1024, "skill description must fit the skill limit");
  for (const topic of ["ninocut.setup", "One-Shot", "interview", "ElevenLabs", "Fish Audio", "references/one-shot.md", "references/interview.md", "references/voice-and-tts.md", "references/panel-workflow.md"]) {
    assert.ok(skill.includes(topic), "SKILL.md must mention " + topic);
  }
  for (const name of ["interview.md", "one-shot.md", "voice-and-tts.md", "panel-workflow.md"]) {
    const file = path.join(pluginDir, "skills", "ninocut", "references", name);
    assert.equal(fs.existsSync(file), true, "missing reference " + name);
    assert.ok(fs.statSync(file).size > 1200, "reference " + name + " looks empty");
  }
  const voice = fs.readFileSync(path.join(pluginDir, "skills", "ninocut", "references", "voice-and-tts.md"), "utf8");
  assert.match(voice, /kitten-tts-nano-0\.8/);
  assert.match(voice, /kokoro-82m/);
  assert.match(voice, /runtime.*"bundled"|"runtime": "bundled"/);
  assert.match(voice, /ai models install-preset/);
  assert.match(voice, /ai tts --provider/);
  assert.match(voice, /never print the key/i);
  const oneShot = fs.readFileSync(path.join(pluginDir, "skills", "ninocut", "references", "one-shot.md"), "utf8");
  assert.match(oneShot, /one continuous, flowing shot/i);
  assert.match(oneShot, /unless the user explicitly asks/i);
  const interview = fs.readFileSync(path.join(pluginDir, "skills", "ninocut", "references", "interview.md"), "utf8");
  for (const topic of ["background sound", "assets", "co-development", "sound effects", "voice", "weak PC"]) {
    assert.ok(interview.toLowerCase().includes(topic.toLowerCase()), "interview reference must cover " + topic);
  }
});

test("repository docs required by the plugin are present", () => {
  for (const name of ["README.md", "LICENSE", "PRIVACY.md", "AGENTS.md", "CHANGELOG.md", "docs/architecture.md", "docs/development.md", ".github/workflows/ci.yml"]) {
    const file = path.join(repoRoot, name);
    assert.equal(fs.existsSync(file), true, "missing " + name);
    assert.ok(fs.statSync(file).size > 100, name + " looks empty");
  }
  const license = fs.readFileSync(path.join(repoRoot, "LICENSE"), "utf8");
  assert.match(license, /MIT License/);
  assert.match(license, /Copyright \(c\) 2026 theMikudev/);
});