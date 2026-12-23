/**
 * MCP tool and resource registration for the NinoCut plugin.
 *
 * Model-visible tools: ninocut.panel (thread entrypoint), ninocut.status,
 * ninocut.setup, ninocut.openProject, ninocut.createProject.
 * App-only tools (hidden from the model): ninocut.getState, ninocut.renderFrame.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CallToolResult, Icon, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  PANEL_URI,
  PLUGIN_DISPLAY_NAME,
  PLUGIN_NAME,
  PLUGIN_VERSION,
} from "../shared/constants.ts";
import type {
  PanelSnapshot,
  SetupResult,
  StatusResult,
  TtsProviderSummary,
} from "../shared/contracts.ts";
import { compareVersions, isDirectory, standardInstallRoot } from "./config.ts";
import type { Envelope } from "./ninocut.ts";
import { runSetup, type SetupInput } from "./setup.ts";
import { ToolError, type NinocutService } from "./service.ts";
import { getSnapshot, inspectProject, renderPreviewFrame, resolveProjectFile } from "./snapshot.ts";

export type ToolResult = CallToolResult;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const READ_ONLY_NETWORK = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };
const MUTATING_NETWORK = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
const APP_ONLY = { ui: { visibility: ["app"] } } as const;

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function snapshotSummary(snapshot: PanelSnapshot): string {
  if (snapshot.state === "ready" && snapshot.project) {
    const project = snapshot.project;
    const seconds = Math.round(project.duration * 100) / 100;
    const lines = [
      PLUGIN_DISPLAY_NAME + ' project "' + project.name + '" is active in the NinoCut panel.',
      "File: " + project.path,
      "Canvas: " + project.width + "x" + project.height + " @ " + project.fpsText + " fps; " + formatSeconds(project.duration) + " (" + snapshot.frameCount + " frames).",
      "Panel frame: " + snapshot.frame + "; nodes at frame: " + snapshot.nodes.length + (project.nodeCount ? " (project total " + project.nodeCount + ")" : "") + "; timeline: " + project.timeline.tracks + " track(s), " + project.timeline.clips + " clip(s).",
      "Validation: " + (project.validation.valid ? "valid" : "invalid") + " (" + project.validation.errors + " error(s), " + project.validation.warnings + " warning(s)).",
      "NinoCut " + (snapshot.ninocutVersion || "unknown") + "; panel schema " + snapshot.schema + ".",
    ];
    if (!project.hasTimeline) lines.push("No timeline yet: the panel shows the scene output and animations up to " + formatSeconds(seconds) + ".");
    return lines.join("\n");
  }
  return snapshot.message || snapshot.error || "The NinoCut panel is not ready (" + snapshot.state + ").";
}

function formatSeconds(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0s";
  return Math.round(value * 100) / 100 + "s";
}

export function setupSummary(result: SetupResult): string {
  const lines: string[] = [];
  lines.push(result.ok ? "NinoCut setup finished." : "NinoCut setup finished with problems.");
  if (result.binary.path) {
    lines.push("CLI: " + result.binary.path + " (version " + (result.binary.version || "unknown") + ", source " + result.binary.source + (result.binary.pinned ? ", pinned" : "") + ")");
  } else {
    lines.push("CLI: not found. Use ninocut.setup with binaryPath or install NinoCut manually.");
  }
  lines.push("Update: " + (result.update.message || result.update.action) + (result.update.latest ? " (latest: " + result.update.latest + ")" : ""));
  if (result.skills.error) {
    lines.push("Skills: " + result.skills.error);
  } else {
    lines.push("Skills: " + result.skills.count + " skill(s) in " + result.skills.dir + (result.skills.refreshed ? " (refreshed)" : "") + (result.skills.names.length ? " — " + result.skills.names.slice(0, 12).join(", ") : ""));
  }
  if (result.plugins.message) lines.push("Effect plugins: " + result.plugins.message);
  for (const note of result.notes) lines.push("Note: " + note);
  return lines.join("\n");
}

function statusSummary(status: StatusResult): string {
  const lines: string[] = [];
  lines.push("NinoCut plugin " + status.plugin.version + " (state dir: " + status.stateDir + ")");
  lines.push(
    status.binary.path
      ? "NinoCut CLI: " + status.binary.path + " — version " + (status.binary.version || "unknown") + " (" + status.binary.source + (status.binary.pinned ? ", pinned" : "") + ")"
      : "NinoCut CLI: not found" + (status.binary.error ? " — " + status.binary.error : ""),
  );
  if (status.latest.error) {
    lines.push("Latest release check failed: " + status.latest.error);
  } else if (status.latest.version) {
    lines.push("Latest release: " + status.latest.tag + (status.latest.updateAvailable ? " (update available)" : " (up to date)"));
  }
  lines.push(status.activeProject ? "Active project: " + status.activeProject.path : "Active project: none");
  lines.push("Skills: " + (status.skills.exists ? status.skills.names.length + " available in " + status.skills.dir : "not fetched yet (run ninocut.setup)"));
  if (status.tts.error) lines.push("TTS providers: " + status.tts.error);
  else if (status.tts.providers.length === 0) lines.push("TTS providers: none configured in NinoCut yet (local bundled models can be installed with the NinoCut CLI).");
  else lines.push("TTS providers: " + status.tts.providers.map((provider) => provider.id + " [" + (provider.mode || "http") + (provider.hasApiKey ? ", api key" : "") + "]").join(", "));
  return lines.join("\n");
}

function textResult(text: string, structuredContent?: Record<string, unknown>, isError = false): ToolResult {
  const result: ToolResult = { content: [{ type: "text", text }] };
  if (structuredContent !== undefined) result.structuredContent = structuredContent;
  if (isError) result.isError = true;
  return result;
}

function errorText(error: unknown): string {
  if (error instanceof ToolError) return error.code + ": " + error.message;
  return error instanceof Error ? error.message : String(error);
}

function fail(error: unknown): ToolResult {
  return textResult(errorText(error), { error: errorText(error) }, true);
}

function parseAiProviders(service: NinocutService): StatusResult["tts"] {
  const file = path.join(standardInstallRoot(service.env, service.platform, service.home), "ai-providers.json");
  if (!fs.existsSync(file)) return { configPath: null, providers: [], error: null };
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const list = Array.isArray(raw.providers) ? raw.providers : [];
    const providers: TtsProviderSummary[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const kind = typeof record.kind === "string" ? record.kind : "";
      if (kind !== "tts") continue;
      const runtime = typeof record.runtime === "string" ? record.runtime : null;
      const hasCommand = Array.isArray(record.command) && record.command.length > 0;
      providers.push({
        id: typeof record.id === "string" ? record.id : "(unnamed)",
        kind,
        model: typeof record.model === "string" ? record.model : null,
        mode: runtime === "bundled" ? "bundled" : hasCommand ? "command" : "http",
        language: typeof record.language === "string" ? record.language : null,
        voice: typeof record.voice === "string" ? record.voice : null,
        hasApiKey: typeof record.api_key === "string" && record.api_key.length > 0,
      });
    }
    return { configPath: file, providers, error: null };
  } catch (error) {
    return { configPath: file, providers: [], error: "Could not read " + file + ": " + errorText(error) };
  }
}

function listSkillNames(dir: string): string[] {
  const names: string[] = [];
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, "SKILL.md"))) names.push(entry.name);
    }
  } catch {
    // Missing directory means no skills yet.
  }
  names.sort();
  return names;
}

/** Collect the read-only status report for the plugin. */
export async function buildStatus(service: NinocutService): Promise<StatusResult> {
  const resolution = service.resolveBinary();
  const version = await service.versionOf(resolution.path);
  const latest = await service.latestRelease();
  const latestVersion = latest.release?.version || null;
  const active = service.state.activeProject();
  const repos = service.state.snapshot().recentProjects;
  const skills = service.skillsFolder();
  const providers = parseAiProviders(service);
  return {
    ok: Boolean(resolution.path),
    plugin: { name: PLUGIN_NAME, version: PLUGIN_VERSION },
    binary: {
      path: resolution.path,
      source: resolution.source,
      version,
      managed: resolution.managed,
      pinned: resolution.pinned,
      envValue: resolution.envValue,
      candidates: resolution.candidates,
      error: resolution.error,
    },
    latest: {
      tag: latest.release?.tag || null,
      version: latestVersion,
      updateAvailable: Boolean(version && latestVersion && compareVersions(latestVersion, version) > 0),
      checkedAt: latest.release ? new Date(latest.release.checkedAt).toISOString() : null,
      error: latest.error,
    },
    activeProject: active
      ? { path: active, folder: path.dirname(active), sessionId: service.sessions.cached(path.dirname(active))?.id || null }
      : null,
    recentProjects: repos,
    skills: { dir: skills, exists: isDirectory(skills), names: listSkillNames(skills) },
    tts: providers,
    stateDir: service.stateDir,
  };
}

async function openProject(service: NinocutService, input: { path: string; frame?: number }): Promise<ToolResult> {
  const file = resolveProjectFile(input.path);
  const snapshot = await inspectProject(service, file, input.frame ?? 0);
  if (snapshot.state !== "ready" || !snapshot.project) {
    throw new ToolError("project_error", snapshot.error || snapshot.message || "The project could not be opened.");
  }
  service.state.setActiveProject(snapshot.project.path || file);
  return textResult(snapshotSummary(snapshot), snapshot as unknown as Record<string, unknown>);
}

function moveDirectory(source: string, destination: string): void {
  if (fs.existsSync(destination)) {
    throw new ToolError("project_exists", "A project directory already exists at " + destination + ". Choose a different name or folder.");
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  try {
    fs.renameSync(source, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "EXDEV") throw error;
    fs.cpSync(source, destination, { recursive: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
}

async function createProject(service: NinocutService, input: { name: string; folder?: string }): Promise<ToolResult> {
  const name = String(input.name ?? "").trim();
  if (!name) throw new ToolError("invalid_argument", "A project name is required.");
  if (name.length > 120) throw new ToolError("invalid_argument", "The project name must be 120 characters or fewer.");
  const binary = service.binary();
  if (!binary) throw new ToolError("binary_not_found", "The NinoCut CLI was not found. Call ninocut.setup first.");

  const parentInput = (input.folder || "").trim();
  const parent = path.resolve(parentInput || path.join(service.home, "NinoCut"));
  fs.mkdirSync(parent, { recursive: true });
  // NinoCut allows one project per folder and `project create --path DIR`
  // creates DIR/<Slug>/project.json. Creating inside a temporary sibling keeps
  // repeated projects in the same parent folder possible; the slug directory
  // is then moved next to it.
  const staging = path.join(parent, ".ninocut-create-" + crypto.randomBytes(4).toString("hex"));
  fs.mkdirSync(staging, { recursive: true });
  let moved = false;
  try {
    const session = await service.sessions.ensure(staging).catch((error: unknown) => {
      throw new ToolError("session_unavailable", error instanceof Error ? error.message : String(error));
    });
    const envelope: Envelope = await service.runWith(
      binary,
      ["project", "create", name, "--path", staging, "--session-id", session.id, "--json"],
      { timeoutMs: 30000 },
    );
    await service.sessions.stopFolder(staging);
    if (!envelope.ok) {
      throw new ToolError(envelope.error?.code || "project_create_failed", envelope.error?.message || "NinoCut could not create the project.");
    }
    const children = fs.readdirSync(staging, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    const slugDir = children.length === 1 ? path.join(staging, children[0].name) : null;
    const reported = envelope.data && typeof envelope.data === "object" && typeof (envelope.data as { project?: unknown }).project === "string"
      ? path.resolve(String((envelope.data as { project: string }).project))
      : null;
    const sourceDir = slugDir && fs.existsSync(path.join(slugDir, "project.json")) ? slugDir : reported ? path.dirname(reported) : null;
    if (!sourceDir || !fs.existsSync(path.join(sourceDir, "project.json"))) {
      throw new ToolError("project_create_failed", "NinoCut reported success but no project.json was created.");
    }
    const destination = path.join(parent, path.basename(sourceDir));
    moveDirectory(sourceDir, destination);
    moved = true;
    const file = path.join(destination, "project.json");
    const snapshot = await inspectProject(service, file, 0);
    if (snapshot.state !== "ready" || !snapshot.project) {
      throw new ToolError("project_error", snapshot.error || snapshot.message || "The new project could not be opened.");
    }
    service.state.setActiveProject(file);
    return textResult("Created NinoCut project.\n" + snapshotSummary(snapshot), snapshot as unknown as Record<string, unknown>);
  } finally {
    if (!moved) {
      await service.sessions.stopFolder(staging);
      try {
        fs.rmSync(staging, { recursive: true, force: true });
      } catch {
        // Best effort cleanup of the staging directory.
      }
    } else {
      try {
        fs.rmSync(staging, { recursive: true, force: true });
      } catch {
        // Best effort cleanup of the now empty staging directory.
      }
    }
  }
}

export type RegisterToolsOptions = {
  html: string;
  icons: Icon[];
};

/** Register the UI resource and all NinoCut tools on an McpServer. */
export function registerNinocutTools(server: McpServer, service: NinocutService, options: RegisterToolsOptions): void {
  const { html, icons } = options;

  server.registerResource(
    "ninocut-panel",
    PANEL_URI,
    { title: PLUGIN_DISPLAY_NAME + " Project Panel", mimeType: "text/html;profile=mcp-app" },
    (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/html;profile=mcp-app",
          text: html,
          _meta: {
            "openai/ui": {
              preferredDisplayMode: "fullscreen",
              availableDisplayModes: ["fullscreen"],
            },
            ui: { prefersBorder: true },
          },
        },
      ],
    }),
  );

  server.registerTool(
    "ninocut.panel",
    {
      title: PLUGIN_DISPLAY_NAME + " Project Panel",
      description:
        "Open the NinoCut project panel beside this conversation. The panel shows the active NinoCut video project with a preview, timeline and element list; the user can select elements, type an instruction and attach it to the chat. Call this when the user wants to open, show or visually inspect the NinoCut project.",
      inputSchema: z.object({}),
      annotations: READ_ONLY,
      icons,
      _meta: {
        ui: { resourceUri: PANEL_URI },
        "openai/ui": { entrypoints: [{ type: "thread" }] },
        "openai/iconStyle": "monochrome",
      },
    },
    async () => {
      const snapshot = await getSnapshot(service, { frame: 0 });
      return textResult(snapshotSummary(snapshot), snapshot as unknown as Record<string, unknown>);
    },
  );

  server.registerTool(
    "ninocut.status",
    {
      title: "NinoCut status",
      description:
        "Inspect the NinoCut setup for this plugin without changing anything: CLI path, version and update availability, refreshed skills, configured TTS providers and the active project. Run this before a NinoCut task to see whether ninocut.setup is needed.",
      inputSchema: z.object({}),
      annotations: READ_ONLY_NETWORK,
      icons,
    },
    async () => {
      try {
        const status = await buildStatus(service);
        return textResult(statusSummary(status), status as unknown as Record<string, unknown>);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "ninocut.setup",
    {
      title: "Check and update NinoCut",
      description:
        "Check for a newer NinoCut release, install or update the NinoCut CLI, refresh the NinoCut skills into the plugin state directory (skills.dir in the result) and install or update the official NinoCut-MainFX effect plugins. Run this at the start of every NinoCut task. Pass binaryPath to pin a specific NinoCut executable (empty string clears the pin).",
      inputSchema: z.object({
        update: z.boolean().optional().describe("Check for and install a newer NinoCut release. Defaults to true."),
        refreshSkills: z.boolean().optional().describe("Refresh the NinoCut skills from the latest release. Defaults to true."),
        refreshPlugins: z.boolean().optional().describe("Install or update the official NinoCut-MainFX effect plugins. Defaults to true."),
        force: z.boolean().optional().describe("Ignore freshness caches and force network checks. Defaults to false."),
        binaryPath: z.string().optional().describe("Pin a NinoCut executable path in the plugin config; empty string clears the pin."),
      }),
      annotations: MUTATING_NETWORK,
      icons,
    },
    async (input) => {
      try {
        const result = await runSetup(service, input as SetupInput);
        return textResult(setupSummary(result), result as unknown as Record<string, unknown>, !result.ok);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "ninocut.openProject",
    {
      title: "Open NinoCut project",
      description:
        "Make an existing NinoCut project the active project shown in the NinoCut panel. Accepts the path to project.json or to the folder containing it. Returns the panel snapshot with the project summary, nodes at the requested frame and timeline tracks.",
      inputSchema: z.object({
        path: z.string().describe("Path to project.json or its folder."),
        frame: z.number().int().min(0).optional().describe("Frame to inspect (defaults to 0)."),
      }),
      annotations: READ_ONLY,
      icons,
    },
    async (input) => {
      try {
        return await openProject(service, input);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "ninocut.createProject",
    {
      title: "Create NinoCut project",
      description:
        "Create a new empty NinoCut project (1920x1080, 30 fps) and make it the active project in the NinoCut panel. The project is created at <folder>/<Slug>/project.json; folder defaults to ~/NinoCut and is created when missing.",
      inputSchema: z.object({
        name: z.string().describe("Project name."),
        folder: z.string().optional().describe("Parent folder for the project directory. Defaults to ~/NinoCut."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      icons,
    },
    async (input) => {
      try {
        return await createProject(service, input);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "ninocut.getState",
    {
      title: "Get NinoCut panel state",
      description: "App-only: read the panel snapshot for the active project at a specific frame.",
      inputSchema: z.object({
        frame: z.number().int().min(0).optional(),
        refresh: z.boolean().optional(),
      }),
      annotations: READ_ONLY,
      _meta: APP_ONLY,
    },
    async (input) => {
      try {
        const snapshot = await getSnapshot(service, { frame: input.frame ?? 0, refresh: input.refresh === true });
        return textResult(snapshotSummary(snapshot), snapshot as unknown as Record<string, unknown>);
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "ninocut.renderFrame",
    {
      title: "Render NinoCut preview frame",
      description: "App-only: render one frame of the active project as a preview PNG.",
      inputSchema: z.object({
        frame: z.number().int().min(0).optional(),
        width: z.number().int().min(160).max(1280).optional(),
        force: z.boolean().optional(),
      }),
      annotations: READ_ONLY,
      _meta: APP_ONLY,
    },
    async (input) => {
      try {
        const rendered = await renderPreviewFrame(service, { frame: input.frame ?? 0, width: input.width, force: input.force === true });
        return {
          content: [
            { type: "image", data: rendered.data, mimeType: "image/png" },
            { type: "text", text: "Rendered frame " + rendered.info.frame + " (" + rendered.info.width + "x" + rendered.info.height + (rendered.info.cached ? ", cached" : ", " + rendered.info.renderMs + " ms") + ")." },
          ],
          structuredContent: rendered.info as unknown as Record<string, unknown>,
        };
      } catch (error) {
        return fail(error);
      }
    },
  );
}
