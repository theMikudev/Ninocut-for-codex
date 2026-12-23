/**
 * Shared service context: configuration, state, NinoCut binary resolution,
 * GitHub release metadata, and session-aware command helpers.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  configPath,
  defaultStateDir,
  loadConfig,
  managedBinaryPath,
  normalizeVersion,
  resolveBinary,
  saveConfig,
  skillsDir,
  type BinaryResolution,
  type Env,
  type PluginConfig,
} from "./config.ts";
import { NINOCUT_GITHUB_API, NINOCUT_REPOSITORY } from "../shared/constants.ts";
import { failureEnvelope, NinocutRunner, type Envelope, type RunOptions } from "./ninocut.ts";
import { isSessionGoneError, SessionError, SessionManager } from "./sessions.ts";
import { StateStore } from "./state.ts";

export class ToolError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}

export type ReleaseAsset = { name: string; url: string; size: number | null; digest: string | null };

export type LatestRelease = {
  tag: string | null;
  version: string | null;
  assets: ReleaseAsset[];
  htmlUrl: string | null;
  tarballUrl: string | null;
  checkedAt: number;
};

export type ServiceOptions = {
  env?: Env;
  stateDir?: string;
  platform?: NodeJS.Platform;
  home?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  runner?: NinocutRunner;
};

const RELEASE_TTL_MS = 5 * 60 * 1000;

export class NinocutService {
  readonly env: Env;
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly stateDir: string;
  readonly runner: NinocutRunner;
  readonly state: StateStore;
  readonly sessions: SessionManager;
  readonly now: () => number;
  private readonly fetchImpl: typeof fetch;
  private config: PluginConfig;
  private releaseCache: { release: LatestRelease | null; error: string | null; at: number } | null = null;
  private readonly versionCache = new Map<string, { version: string | null; mtimeMs: number; checkedAt: number }>();

  constructor(options: ServiceOptions = {}) {
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.home = options.home ?? os.homedir();
    this.stateDir = options.stateDir ?? defaultStateDir(this.env);
    this.now = options.now ?? (() => Date.now());
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.runner = options.runner ?? new NinocutRunner();
    this.state = new StateStore(this.stateDir);
    this.config = loadConfig(this.stateDir);
    this.sessions = new SessionManager({ runner: this.runner, getBinary: () => this.binary() });
  }

  getConfig(): PluginConfig {
    return { ...this.config };
  }

  saveConfig(patch: PluginConfig): void {
    this.config = { ...this.config, ...patch };
    saveConfig(this.stateDir, this.config);
  }

  configFile(): string {
    return configPath(this.stateDir);
  }

  skillsFolder(): string {
    return skillsDir(this.stateDir);
  }

  managedBinary(): string {
    return managedBinaryPath(this.stateDir, this.platform);
  }

  resolveBinary(): BinaryResolution {
    return resolveBinary({
      env: this.env,
      stateDir: this.stateDir,
      config: this.config,
      platform: this.platform,
      home: this.home,
    });
  }

  binary(): string | null {
    return this.resolveBinary().path;
  }

  run(args: string[], options: RunOptions = {}): Promise<Envelope> {
    return this.runner.run(this.binary(), args, options);
  }

  runWith(binary: string | null, args: string[], options: RunOptions = {}): Promise<Envelope> {
    return this.runner.run(binary, args, options);
  }

  /**
   * Run one or more NinoCut commands against the folder-scoped session for
   * `folder`. If the session vanished between calls (stopped by the user or the
   * agent), the command is retried once with a fresh session.
   */
  async runInSession(folder: string, task: (sessionId: string) => Promise<Envelope>): Promise<Envelope> {
    let session;
    try {
      session = await this.sessions.ensure(folder);
    } catch (error) {
      if (error instanceof SessionError) return failureEnvelope("session_unavailable", error.message);
      throw error;
    }
    let envelope = await task(session.id);
    if (!envelope.ok && isSessionGoneError(envelope)) {
      this.sessions.invalidate(folder);
      try {
        session = await this.sessions.ensure(folder);
      } catch (error) {
        if (error instanceof SessionError) return failureEnvelope("session_unavailable", error.message);
        throw error;
      }
      envelope = await task(session.id);
    }
    return envelope;
  }

  async sessionIdFor(folder: string): Promise<string | null> {
    try {
      return (await this.sessions.ensure(folder)).id;
    } catch {
      return null;
    }
  }

  /** Read `version --json` for a binary, cached by path and modification time. */
  async versionOf(binary: string | null, options: { refresh?: boolean } = {}): Promise<string | null> {
    if (!binary) return null;
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(binary).mtimeMs;
    } catch {
      return null;
    }
    const cached = this.versionCache.get(binary);
    if (!options.refresh && cached && cached.mtimeMs === mtimeMs) return cached.version;
    const envelope = await this.runner.run(binary, ["version", "--json"], { timeoutMs: 8000 });
    const version = envelope.ok && envelope.data && typeof envelope.data.version === "string" ? envelope.data.version : null;
    this.versionCache.set(binary, { version, mtimeMs, checkedAt: this.now() });
    return version;
  }

  fetch(input: string, init?: RequestInit): Promise<Response> {
    return this.fetchImpl(input, init);
  }

  githubApiBase(): string {
    const override = this.env.NINOCUT_CODEX_GITHUB_API;
    return (override && override.trim()) || NINOCUT_GITHUB_API;
  }

  repo(): string {
    return NINOCUT_REPOSITORY;
  }

  async latestRelease(options: { force?: boolean } = {}): Promise<{ release: LatestRelease | null; error: string | null }> {
    const now = this.now();
    if (!options.force && this.releaseCache && now - this.releaseCache.at < RELEASE_TTL_MS) {
      return { release: this.releaseCache.release, error: this.releaseCache.error };
    }
    const url = this.githubApiBase().replace(/\/$/, "") + "/repos/" + this.repo() + "/releases/latest";
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "ninocut-codex-plugin",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    const token = this.env.GITHUB_TOKEN || this.env.GH_TOKEN;
    if (token) headers.Authorization = "Bearer " + token;
    try {
      const response = await this.fetchImpl(url, { headers, signal: AbortSignal.timeout(8000) });
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error("GitHub API returned HTTP " + response.status + (body ? ": " + body.slice(0, 160) : ""));
      }
      const payload = (await response.json()) as Record<string, unknown>;
      const tag = typeof payload.tag_name === "string" ? payload.tag_name : null;
      const rawAssets = Array.isArray(payload.assets) ? payload.assets : [];
      const assets: ReleaseAsset[] = rawAssets
        .map((item) => {
          const record = item as Record<string, unknown>;
          return {
            name: typeof record.name === "string" ? record.name : "",
            url: typeof record.browser_download_url === "string" ? record.browser_download_url : "",
            size: typeof record.size === "number" ? record.size : null,
            digest: typeof record.digest === "string" ? record.digest : null,
          };
        })
        .filter((asset) => asset.name && asset.url);
      const release: LatestRelease = {
        tag,
        version: normalizeVersion(tag),
        assets,
        htmlUrl: typeof payload.html_url === "string" ? payload.html_url : null,
        tarballUrl: typeof payload.tarball_url === "string" ? payload.tarball_url : null,
        checkedAt: now,
      };
      this.releaseCache = { release, error: null, at: now };
      return { release, error: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.releaseCache = { release: null, error: message, at: now };
      return { release: null, error: message };
    }
  }

  async stop(): Promise<void> {
    try {
      await this.sessions.stopOwned();
    } finally {
      this.runner.killAll();
    }
  }
}
