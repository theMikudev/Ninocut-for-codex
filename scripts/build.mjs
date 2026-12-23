#!/usr/bin/env node
/**
 * Builds the NinoCut Codex plugin into plugins/ninocut/dist:
 *
 *   dist/server.js     bundled stdio MCP server (ESM, Node >= 22, no node_modules needed)
 *   dist/app.html      single-file panel app (base styles + app styles + bundled script inlined)
 *   dist/icon.svg      monochrome MCP icon (light)
 *   dist/icon-dark.svg monochrome MCP icon (dark)
 *
 * Usage: node scripts/build.mjs [--check]
 */
import { build } from "esbuild";
import { readFile, writeFile, mkdir, copyFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const plugin = path.join(root, "plugins", "ninocut");
const srcDir = path.join(plugin, "src");
const distDir = path.join(plugin, "dist");
const assetsDir = path.join(plugin, "assets");

function fail(message) {
  console.error("[build] " + message);
  process.exit(1);
}

async function readBaseStyles() {
  const candidates = [];
  try {
    const resolved = import.meta.resolve("@openai/mcp-extensions/app/styles.css");
    candidates.push(fileURLToPath(resolved));
  } catch {
    // Older package exports fall back to the dist copy below.
  }
  candidates.push(path.join(root, "node_modules", "@openai", "mcp-extensions", "dist", "styles.css"));
  for (const candidate of candidates) {
    try {
      return await readFile(candidate, "utf8");
    } catch {
      // Try the next candidate.
    }
  }
  fail("could not locate @openai/mcp-extensions styles.css; run npm install first");
}

function inlineStyle(css) {
  return css.replace(/<\/style/gi, "<\\/style");
}

function inlineScript(code) {
  return code.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
}

async function buildApp() {
  const result = await build({
    absWorkingDir: root,
    entryPoints: [path.join(srcDir, "app", "main.ts")],
    bundle: true,
    platform: "browser",
    format: "iife",
    target: ["es2022"],
    minify: true,
    write: false,
    legalComments: "none",
    logLevel: "warning",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (result.outputFiles.length !== 1) fail("the panel app must bundle into a single script");
  const code = result.outputFiles[0].text;
  const [template, baseCss, appCss] = await Promise.all([
    readFile(path.join(srcDir, "app", "index.html"), "utf8"),
    readBaseStyles(),
    readFile(path.join(srcDir, "app", "styles.css"), "utf8"),
  ]);
  const styles = inlineStyle(baseCss + "\n" + appCss);
  if (!template.includes("/* APP_STYLES */") || !template.includes("<!-- APP_SCRIPT -->")) {
    fail("index.html is missing the APP_STYLES or APP_SCRIPT placeholder");
  }
  const html = template
    .replace("/* APP_STYLES */", () => styles)
    .replace("<!-- APP_SCRIPT -->", () => "<script>\n" + inlineScript(code) + "\n</script>");
  await writeFile(path.join(distDir, "app.html"), html, "utf8");
  return { htmlBytes: Buffer.byteLength(html), scriptBytes: Buffer.byteLength(code) };
}

async function buildServer() {
  const outfile = path.join(distDir, "server.js");
  await build({
    absWorkingDir: root,
    entryPoints: [path.join(srcDir, "server", "index.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: ["node22"],
    outfile,
    legalComments: "none",
    logLevel: "warning",
    banner: {
      js: 'import { createRequire as __ncCreateRequire } from "node:module"; const require = __ncCreateRequire(import.meta.url);',
    },
  });
  const info = await stat(outfile);
  return { serverBytes: info.size };
}

async function copyAssets() {
  await mkdir(distDir, { recursive: true });
  for (const name of ["icon.svg", "icon-dark.svg"]) {
    await copyFile(path.join(assetsDir, name), path.join(distDir, name));
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / (1024 * 1024)).toFixed(2) + " MiB";
}

async function main() {
  await mkdir(distDir, { recursive: true });
  const server = await buildServer();
  const app = await buildApp();
  await copyAssets();
  console.log(
    "[build] dist/server.js " + formatBytes(server.serverBytes) + ", dist/app.html " + formatBytes(app.htmlBytes) + " (script " + formatBytes(app.scriptBytes) + ")",
  );
}

main().catch((error) => {
  console.error("[build] failed: " + (error instanceof Error ? error.stack || error.message : String(error)));
  process.exit(1);
});