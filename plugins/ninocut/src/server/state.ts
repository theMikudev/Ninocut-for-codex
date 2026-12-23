/**
 * Persistent plugin state shared across conversations and server restarts.
 * Stored at <stateDir>/state.json.
 */
import fs from "node:fs";
import path from "node:path";
import { STATE_SCHEMA } from "../shared/constants.ts";
import { statePath } from "./config.ts";

export type PluginState = {
  schema: typeof STATE_SCHEMA;
  /** Absolute path of the project shown in the NinoCut panel. */
  activeProject: string | null;
  recentProjects: string[];
  /** Unix seconds of the last successful plugin (effect) refresh. */
  lastPluginRefresh: number | null;
  /** Unix seconds of the last NinoCut update installation. */
  lastUpdateAt: number | null;
};

function freshState(): PluginState {
  return {
    schema: STATE_SCHEMA,
    activeProject: null,
    recentProjects: [],
    lastPluginRefresh: null,
    lastUpdateAt: null,
  };
}

export class StateStore {
  private readonly dir: string;
  private state: PluginState;

  constructor(stateDir: string) {
    this.dir = stateDir;
    this.state = this.read();
  }

  private read(): PluginState {
    try {
      const raw = JSON.parse(fs.readFileSync(statePath(this.dir), "utf8")) as Record<string, unknown>;
      const state = freshState();
      if (typeof raw.activeProject === "string" && raw.activeProject.trim()) state.activeProject = raw.activeProject.trim();
      if (Array.isArray(raw.recentProjects)) state.recentProjects = raw.recentProjects.filter((item): item is string => typeof item === "string");
      if (typeof raw.lastPluginRefresh === "number") state.lastPluginRefresh = raw.lastPluginRefresh;
      if (typeof raw.lastUpdateAt === "number") state.lastUpdateAt = raw.lastUpdateAt;
      return state;
    } catch {
      return freshState();
    }
  }

  private write(): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const target = statePath(this.dir);
    const temp = target + ".tmp-" + process.pid;
    fs.writeFileSync(temp, JSON.stringify(this.state, null, 2) + "\n", "utf8");
    fs.renameSync(temp, target);
  }

  snapshot(): PluginState {
    return { ...this.state, recentProjects: [...this.state.recentProjects] };
  }

  activeProject(): string | null {
    return this.state.activeProject;
  }

  setActiveProject(projectPath: string | null): void {
    if (!projectPath) {
      this.state.activeProject = null;
      this.write();
      return;
    }
    const resolved = path.resolve(projectPath);
    this.state.activeProject = resolved;
    this.state.recentProjects = [resolved, ...this.state.recentProjects.filter((item) => samePath(item, resolved))].slice(0, 10);
    this.write();
  }

  update(patch: Partial<Pick<PluginState, "lastPluginRefresh" | "lastUpdateAt">>): void {
    if (patch.lastPluginRefresh !== undefined) this.state.lastPluginRefresh = patch.lastPluginRefresh;
    if (patch.lastUpdateAt !== undefined) this.state.lastUpdateAt = patch.lastUpdateAt;
    this.write();
  }
}

function samePath(left: string, right: string): boolean {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
