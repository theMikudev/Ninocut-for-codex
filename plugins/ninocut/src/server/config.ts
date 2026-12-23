/**
 * Paths, persisted configuration, and NinoCut CLI binary discovery.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type Env = Record<string, string | undefined>;

export type PluginConfig = {
  /** Optional explicit path to the NinoCut executable (set by the user or by setup after a managed download). */
  binaryPath?: string;
};

export type BinaryCandidate = { path: string; source: string; exists: boolean };

export type BinaryResolution = {
  path: string | null;
  source: string | null;
  /** True when NINOCUT_BIN pins the binary. */
  pinned: boolean;
  /** True when the selected binary is the plugin-managed copy under the state directory. */
  managed: boolean;
  envValue: string | null;
  candidates: BinaryCandidate[];
  error: string | null;
};

export function getEnv(env: Env, name: string): string | undefined {
  if (env[name] !== undefined) return env[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower) return env[key];
  }
  return undefined;
}

export function stateDirFor(env: Env, platform: NodeJS.Platform, home: string): string {
  const override = getEnv(env, "NINOCUT_CODEX_STATE_DIR");
  if (override && override.trim()) return path.resolve(override.trim());
  if (platform === "win32") {
    const base = getEnv(env, "LOCALAPPDATA") || path.join(home, "AppData", "Local");
    return path.join(base, "NinoCut", "codex-plugin");
  }
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", "NinoCut", "codex-plugin");
  }
  const base = getEnv(env, "XDG_DATA_HOME") || path.join(home, ".local", "share");
  return path.join(base, "NinoCut", "codex-plugin");
}

export function defaultStateDir(env: Env = process.env): string {
  return stateDirFor(env, process.platform, os.homedir());
}

export function binaryFileName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "ninocut.exe" : "ninocut";
}

export function managedBinaryPath(stateDir: string, platform: NodeJS.Platform = process.platform): string {
  return path.join(stateDir, "bin", binaryFileName(platform));
}

export function standardInstallRoot(env: Env, platform: NodeJS.Platform, home: string): string {
  if (platform === "win32") {
    const base = getEnv(env, "LOCALAPPDATA") || path.join(home, "AppData", "Local");
    return path.join(base, "NinoCut");
  }
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", "NinoCut");
  }
  const base = getEnv(env, "XDG_DATA_HOME") || path.join(home, ".local", "share");
  return path.join(base, "NinoCut");
}

export function standardBinaryCandidates(env: Env, platform: NodeJS.Platform, home: string): string[] {
  const root = standardInstallRoot(env, platform, home);
  const list = [path.join(root, "bin", binaryFileName(platform))];
  if (platform === "win32") {
    const base = getEnv(env, "LOCALAPPDATA") || path.join(home, "AppData", "Local");
    list.push(path.join(base, "Programs", "NinoCut", "bin", "ninocut.exe"));
  }
  return list;
}

export function skillsDir(stateDir: string): string {
  return path.join(stateDir, "skills");
}

export function configPath(stateDir: string): string {
  return path.join(stateDir, "config.json");
}

export function statePath(stateDir: string): string {
  return path.join(stateDir, "state.json");
}

export function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export function isDirectory(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

export function findOnPath(name: string, env: Env, platform: NodeJS.Platform): string | null {
  const rawPath = getEnv(env, "PATH") || getEnv(env, "Path");
  if (!rawPath) return null;
  const dirs = rawPath.split(path.delimiter).map((entry) => entry.trim().replace(/^"|"$/g, "")).filter(Boolean);
  const extensions = platform === "win32" ? (getEnv(env, "PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, name + (platform === "win32" ? (name.toLowerCase().endsWith(ext.toLowerCase()) ? "" : ext) : ext));
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

export function loadConfig(stateDir: string): PluginConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(stateDir), "utf8")) as unknown;
    if (raw && typeof raw === "object") {
      const record = raw as Record<string, unknown>;
      const binaryPath = typeof record.binaryPath === "string" && record.binaryPath.trim() ? record.binaryPath.trim() : undefined;
      return binaryPath ? { binaryPath } : {};
    }
  } catch {
    // Missing or unreadable configuration falls back to defaults.
  }
  return {};
}

export function saveConfig(stateDir: string, config: PluginConfig): void {
  fs.mkdirSync(stateDir, { recursive: true });
  const target = configPath(stateDir);
  const temp = target + ".tmp-" + process.pid;
  const clean: PluginConfig = {};
  if (config.binaryPath && config.binaryPath.trim()) clean.binaryPath = config.binaryPath.trim();
  fs.writeFileSync(temp, JSON.stringify(clean, null, 2) + "\n", "utf8");
  fs.renameSync(temp, target);
}

export type ResolveOptions = {
  env: Env;
  stateDir: string;
  config: PluginConfig;
  platform: NodeJS.Platform;
  home: string;
};

/**
 * Resolve the NinoCut executable.
 * Order: NINOCUT_BIN -> config.binaryPath -> standard install -> managed copy -> PATH.
 */
export function resolveBinary(options: ResolveOptions): BinaryResolution {
  const { env, stateDir, config, platform, home } = options;
  const managedPath = managedBinaryPath(stateDir, platform);
  const envValue = (getEnv(env, "NINOCUT_BIN") || "").trim() || null;
  const ordered: { path: string; source: string }[] = [];
  const seen = new Set<string>();
  const push = (candidate: string | undefined | null, source: string) => {
    if (!candidate) return;
    const resolved = path.resolve(candidate);
    const key = platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) return;
    seen.add(key);
    ordered.push({ path: resolved, source });
  };
  push(envValue, "env");
  push(config.binaryPath, "config");
  for (const candidate of standardBinaryCandidates(env, platform, home)) push(candidate, "standard");
  push(managedPath, "managed");
  const onPath = findOnPath(binaryFileName(platform), env, platform);
  push(onPath, "path");

  const candidates: BinaryCandidate[] = ordered.map((item) => ({ ...item, exists: isFile(item.path) }));
  const selected = candidates.find((item) => item.exists) || null;
  let error: string | null = null;
  if (envValue && !isFile(path.resolve(envValue))) {
    error = "NINOCUT_BIN points to " + path.resolve(envValue) + ", which does not exist.";
  }
  return {
    path: selected ? selected.path : null,
    source: selected ? selected.source : null,
    pinned: selected ? selected.source === "env" || selected.source === "config" : Boolean(envValue || config.binaryPath),
    managed: selected ? path.resolve(selected.path) === path.resolve(managedPath) : false,
    envValue,
    candidates,
    error,
  };
}

/** Compare dotted numeric versions such as "1.11.0" and "v1.12.0-beta.1". */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): number {
  const parse = (value: string | null | undefined): { parts: number[]; prerelease: boolean } => {
    const text = String(value ?? "").trim().replace(/^v/i, "");
    const [core, ...rest] = text.split("-");
    const parts = core.split(".").map((piece) => {
      const match = /^\d+/.exec(piece);
      return match ? Number(match[0]) : 0;
    });
    while (parts.length < 3) parts.push(0);
    return { parts, prerelease: rest.length > 0 };
  };
  const left = parse(a);
  const right = parse(b);
  const length = Math.max(left.parts.length, right.parts.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (left.parts[index] || 0) - (right.parts[index] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (left.prerelease !== right.prerelease) return left.prerelease ? -1 : 1;
  return 0;
}

export function normalizeVersion(tag: string | null | undefined): string | null {
  const text = String(tag ?? "").trim().replace(/^v/i, "");
  return text || null;
}
