/**
 * NinoCut setup: locate or install the CLI, update it when a newer release is
 * available, refresh the NinoCut skills from the latest release assets, and
 * install or update the official effect plugins.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readTarGz, readZip, safeJoin } from "./archive.ts";
import { compareVersions, isDirectory, normalizeVersion } from "./config.ts";
import type { LatestRelease, NinocutService, ReleaseAsset } from "./service.ts";
import type { SetupResult } from "../shared/contracts.ts";
import type { Envelope } from "./ninocut.ts";

export type SetupInput = {
  /** Check for and install a newer NinoCut release. Defaults to true. */
  update?: boolean;
  /** Refresh the NinoCut skills in the plugin state directory. Defaults to true. */
  refreshSkills?: boolean;
  /** Install or update the official NinoCut-MainFX effect plugins. Defaults to true. */
  refreshPlugins?: boolean;
  /** Ignore freshness windows and force network checks. Defaults to false. */
  force?: boolean;
  /** Pin a specific NinoCut executable in the plugin config. Pass an empty string to clear. */
  binaryPath?: string;
};

const PLUGIN_CHECK_TTL_SECONDS = 6 * 60 * 60;
const UPDATE_WAIT_MS = 20000;
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;

type MutableResult = SetupResult;

function emptyResult(): MutableResult {
  return {
    ok: false,
    binary: { path: null, source: null, version: null, pinned: false, managed: false },
    update: {
      checked: false,
      current: null,
      latest: null,
      updateAvailable: false,
      action: "none",
      message: null,
    },
    skills: { dir: "", refreshed: false, count: 0, names: [], error: null },
    plugins: {
      checked: false,
      installed: null,
      refreshed: false,
      updated: null,
      installedNew: null,
      failed: null,
      message: null,
    },
    notes: [],
  };
}

async function download(service: NinocutService, url: string, timeoutMs = 120000): Promise<Buffer> {
  const headers: Record<string, string> = { "User-Agent": "ninocut-codex-plugin" };
  const token = service.env.GITHUB_TOKEN || service.env.GH_TOKEN;
  if (token && /github/i.test(url)) headers.Authorization = "Bearer " + token;
  const response = await service.fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error("Download failed with HTTP " + response.status + " for " + url);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_DOWNLOAD_BYTES) throw new Error("Download exceeds the " + MAX_DOWNLOAD_BYTES + " byte limit.");
  return buffer;
}

function expectedDigest(asset: ReleaseAsset): { algorithm: "sha256"; hex: string } | null {
  if (!asset.digest) return null;
  const match = /^sha256:([0-9a-fA-F]{64})$/.exec(asset.digest.trim());
  return match ? { algorithm: "sha256", hex: match[1].toLowerCase() } : null;
}

export function sha256Hex(buffer: Buffer | Uint8Array): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function verifyDigest(asset: ReleaseAsset, bytes: Buffer): void {
  const expected = expectedDigest(asset);
  if (!expected) return;
  const actual = sha256Hex(bytes);
  if (actual !== expected.hex) {
    throw new Error("Checksum mismatch for " + asset.name + ": expected " + expected.hex + ", got " + actual + ".");
  }
}

export function pickInstallerAsset(release: LatestRelease, platform: NodeJS.Platform): ReleaseAsset | null {
  const byName = (name: string) => release.assets.find((asset) => asset.name === name) || null;
  if (platform === "win32") {
    return byName("NinoCut-Setup.exe") || byName("NinoCut-Portable.exe") || byName("ninocut.exe");
  }
  const version = release.version || "";
  if (platform === "linux") {
    return (
      byName("NinoCut-" + version + "-linux-x86_64.tar.gz") ||
      release.assets.find((asset) => /^NinoCut-.*-linux-x86_64\.tar\.gz$/.test(asset.name)) ||
      null
    );
  }
  return release.assets.find((asset) => /macos|darwin|universal/i.test(asset.name) && /\.(tar\.gz|zip)$/.test(asset.name)) || null;
}

export function pickSkillsAsset(release: LatestRelease | null): ReleaseAsset | null {
  if (!release) return null;
  const preferred = release.version ? "NinoCut-" + release.version + "-skills.zip" : "";
  return (
    (preferred && release.assets.find((asset) => asset.name === preferred)) ||
    release.assets.find((asset) => /-skills\.zip$/i.test(asset.name)) ||
    null
  );
}

/** Install NinoCut from the latest GitHub release asset into the standard layout. */
async function bootstrapInstall(service: NinocutService, release: LatestRelease, notes: string[]): Promise<{ ok: boolean; message: string }> {
  const asset = pickInstallerAsset(release, service.platform);
  if (!asset) {
    return {
      ok: false,
      message: "Release " + (release.tag || "(unknown)") + " has no installer asset for " + service.platform + "/" + process.arch + ".",
    };
  }
  const downloads = path.join(service.stateDir, "downloads");
  fs.mkdirSync(downloads, { recursive: true });
  const target = path.join(downloads, asset.name);
  let bytes: Buffer;
  try {
    bytes = await download(service, asset.url, 300000);
    verifyDigest(asset, bytes);
  } catch (error) {
    return { ok: false, message: "Could not download " + asset.name + ": " + describe(error) };
  }
  fs.writeFileSync(target, bytes);
  if (service.platform !== "win32") {
    try {
      fs.chmodSync(target, 0o755);
    } catch {
      // Executable bit may not be supported on this filesystem.
    }
  }
  try {
    if (service.platform === "win32") {
      // The setup executable is the NinoCut engine under the installer name and
      // defaults to `install` when the first argument is an install flag.
      const envelope = await service.runWith(
        target,
        ["install", "--no-path", "--no-official-plugins", "--json"],
        { timeoutMs: 300000 },
      );
      if (!envelope.ok) return { ok: false, message: envelope.error?.message || "The NinoCut installer failed." };
      notes.push("Installed NinoCut " + (envelope.data?.version || release.version || "") + " into " + (envelope.data?.root || "the standard location") + ".");
      return { ok: true, message: "Installed NinoCut " + (envelope.data?.version || release.version || "") + "." };
    }
    const extracted = path.join(downloads, "ninocut-" + (release.version || "latest"));
    fs.rmSync(extracted, { recursive: true, force: true });
    fs.mkdirSync(extracted, { recursive: true });
    const entries = asset.name.endsWith(".zip") ? readZip(bytes) : readTarGz(bytes);
    for (const entry of entries) {
      const destination = safeJoin(extracted, entry.name, path);
      if (!destination) continue;
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, entry.data);
    }
    const executable = locateExecutable(extracted);
    if (!executable) return { ok: false, message: "The downloaded " + asset.name + " did not contain a NinoCut executable." };
    const payloadRoot = path.dirname(path.dirname(executable));
    if (isDirectory(path.join(payloadRoot, "app")) && isDirectory(path.join(payloadRoot, "bin"))) {
      try {
        fs.chmodSync(executable, 0o755);
      } catch {
        // Ignore.
      }
      const envelope = await service.runWith(
        executable,
        ["install", "--from", payloadRoot, "--no-path", "--no-official-plugins", "--json"],
        { timeoutMs: 300000 },
      );
      if (!envelope.ok) return { ok: false, message: envelope.error?.message || "The NinoCut installer failed." };
      notes.push("Installed NinoCut " + (envelope.data?.version || release.version || "") + " into " + (envelope.data?.root || "the standard location") + ".");
      return { ok: true, message: "Installed NinoCut " + (envelope.data?.version || release.version || "") + "." };
    }
    // Fall back to a plugin-managed copy of the standalone executable.
    const managed = service.managedBinary();
    fs.mkdirSync(path.dirname(managed), { recursive: true });
    fs.copyFileSync(executable, managed);
    fs.chmodSync(managed, 0o755);
    notes.push("Stored a plugin-managed NinoCut executable at " + managed + ".");
    return { ok: true, message: "Installed NinoCut " + (release.version || "") + " (managed copy)." };
  } catch (error) {
    return { ok: false, message: "NinoCut installation failed: " + describe(error) };
  }
}

function locateExecutable(root: string): string | null {
  const wanted = process.platform === "win32" ? "ninocut.exe" : "ninocut";
  const queue = [root];
  let best: string | null = null;
  while (queue.length > 0) {
    const current = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (queue.length < 500) queue.push(full);
      } else if (entry.name.toLowerCase() === wanted) {
        best = full;
        return best;
      }
    }
  }
  return best;
}

async function waitForVersion(service: NinocutService, binary: string, previous: string | null, target: string | null, timeoutMs: number): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  let latest = await service.versionOf(binary, { refresh: true });
  while (Date.now() < deadline) {
    if (latest && latest !== previous && (!target || compareVersions(latest, target) >= 0)) return latest;
    await new Promise((resolve) => setTimeout(resolve, 900));
    latest = await service.versionOf(binary, { refresh: true });
  }
  return latest;
}

type UpdateOutcome = { action: SetupResult["update"]["action"]; message: string; version: string | null };

async function updateBinary(service: NinocutService, release: LatestRelease | null, releaseError: string | null, notes: string[]): Promise<UpdateOutcome> {
  const resolution = service.resolveBinary();
  const binary = resolution.path;
  const current = await service.versionOf(binary, { refresh: true });
  const latest = release?.version || null;

  if (!binary) {
    if (releaseError || !release) {
      return { action: "unavailable", message: "NinoCut is not installed and the latest release could not be checked: " + (releaseError || "unknown error"), version: null };
    }
    const installed = await bootstrapInstall(service, release, notes);
    if (!installed.ok) return { action: "failed", message: installed.message, version: null };
    const after = service.resolveBinary();
    const version = await service.versionOf(after.path, { refresh: true });
    return { action: "installed", message: installed.message, version };
  }

  if (!release || !latest) {
    return { action: "skipped", message: "Latest release could not be checked" + (releaseError ? ": " + releaseError : "."), version: current };
  }
  if (compareVersions(current, latest) >= 0 && current === latest) {
    return { action: "none", message: "NinoCut " + current + " is up to date.", version: current };
  }
  if (compareVersions(current, latest) >= 0) {
    return { action: "none", message: "NinoCut " + current + " is up to date (latest release: " + latest + ").", version: current };
  }
  if (resolution.pinned) {
    return {
      action: "pinned",
      message:
        "NinoCut " + (current || "unknown") + " is older than the latest release " + latest + ", but the binary is pinned by " +
        (resolution.source === "env" ? "NINOCUT_BIN" : "the plugin config (binaryPath)") + " and was not changed.",
      version: current,
    };
  }

  // Stop sessions started by this process so the updater can replace files cleanly.
  await service.sessions.stopOwned();
  const envelope = await service.runWith(binary, ["update", "--json"], { timeoutMs: 300000 });
  if (!envelope.ok) {
    return { action: "failed", message: "NinoCut update failed: " + (envelope.error?.message || "unknown error"), version: current };
  }
  const data = (envelope.data || {}) as Record<string, unknown>;
  const outcome = typeof data.outcome === "string" ? data.outcome : "";
  if (outcome === "scheduled") {
    const after = service.resolveBinary();
    const version = await waitForVersion(service, after.path || binary, current, latest, UPDATE_WAIT_MS);
    if (version && version !== current) {
      return { action: "updated", message: "Updated NinoCut from " + (current || "unknown") + " to " + version + ".", version };
    }
    notes.push("The NinoCut updater helper is still finishing; the new version " + latest + " becomes active once the remaining NinoCut engine processes exit.");
    return { action: "updated", message: "Update to NinoCut " + latest + " was scheduled and applies after the NinoCut engine exits.", version: current };
  }
  const after = service.resolveBinary();
  const version = (await service.versionOf(after.path || binary, { refresh: true })) || latest;
  return { action: "updated", message: "Updated NinoCut from " + (current || "unknown") + " to " + version + ".", version };
}

/** Refresh <stateDir>/skills from the latest release skills asset, with a CLI fallback. */
async function refreshSkills(service: NinocutService, release: LatestRelease | null, notes: string[]): Promise<SetupResult["skills"]> {
  const target = service.skillsFolder();
  const asset = pickSkillsAsset(release);
  let error: string | null = null;
  if (asset) {
    try {
      const bytes = await download(service, asset.url, 120000);
      verifyDigest(asset, bytes);
      const entries = readZip(bytes).filter((entry) => /^skills\//.test(entry.name) || entry.name.startsWith("./skills/"));
      if (entries.length === 0) throw new Error("The skills archive did not contain a skills/ directory.");
      const temp = target + ".tmp-" + process.pid + "-" + crypto.randomBytes(4).toString("hex");
      fs.rmSync(temp, { recursive: true, force: true });
      fs.mkdirSync(temp, { recursive: true });
      for (const entry of entries) {
        const relative = entry.name.replace(/^\.\//, "").replace(/^skills\//, "");
        if (!relative) continue;
        const destination = safeJoin(temp, relative, path);
        if (!destination) continue;
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.writeFileSync(destination, entry.data);
      }
      replaceSkillsDir(temp, target);
      return summarizeSkills(target, true, null);
    } catch (caught) {
      error = "Could not refresh skills from the release archive: " + describe(caught);
    }
  }

  // Fallback: extract the skills bundled inside the NinoCut binary.
  const binary = service.resolveBinary().path;
  if (binary) {
    try {
      const temp = target + ".tmp-" + process.pid + "-" + crypto.randomBytes(4).toString("hex");
      fs.rmSync(temp, { recursive: true, force: true });
      const envelope = await service.runWith(binary, ["--get-skills", "--dir", temp, "--json"], { timeoutMs: 120000 });
      if (envelope.ok && isDirectory(temp)) {
        replaceSkillsDir(temp, target);
        const summary = summarizeSkills(target, true, null);
        if (error) notes.push(error + " Used the skills bundled in the NinoCut binary instead.");
        return summary;
      }
      fs.rmSync(temp, { recursive: true, force: true });
      error = (error ? error + " " : "") + "Bundled skills extraction failed: " + (envelope.error?.message || "unknown error");
    } catch (caught) {
      error = (error ? error + " " : "") + "Bundled skills extraction failed: " + describe(caught);
    }
  } else if (!error) {
    error = "No skills archive and no NinoCut binary were available to refresh skills.";
  }
  return summarizeSkills(target, false, error);
}

function replaceSkillsDir(temp: string, target: string): void {
  const backup = target + ".old-" + process.pid;
  fs.rmSync(backup, { recursive: true, force: true });
  const hadTarget = isDirectory(target);
  if (hadTarget) fs.renameSync(target, backup);
  try {
    fs.renameSync(temp, target);
  } catch (error) {
    if (hadTarget) {
      try {
        fs.renameSync(backup, target);
      } catch {
        // Keep the original error.
      }
    }
    throw error;
  }
  if (hadTarget) fs.rmSync(backup, { recursive: true, force: true });
}

function summarizeSkills(dir: string, refreshed: boolean, error: string | null): SetupResult["skills"] {
  const names: string[] = [];
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, "SKILL.md"))) names.push(entry.name);
    }
  } catch {
    // Directory missing or unreadable: report zero skills.
  }
  names.sort();
  return { dir, refreshed, count: names.length, names, error };
}

type PluginCheck = { checked: boolean; installed: number | null; outdated: number; missing: number; installedNew: number; skipped: number; total: number };

function parsePluginCounts(data: unknown): Record<string, number> {
  const counts = (data as { counts?: Record<string, unknown> } | null)?.counts;
  const result: Record<string, number> = {};
  if (counts && typeof counts === "object") {
    for (const [key, value] of Object.entries(counts)) {
      if (typeof value === "number") result[key] = value;
    }
  }
  return result;
}

/** Check installed effect plugins against the official suite and update if needed. */
async function refreshPlugins(service: NinocutService, force: boolean, notes: string[]): Promise<SetupResult["plugins"]> {
  const result: SetupResult["plugins"] = {
    checked: false,
    installed: null,
    refreshed: false,
    updated: null,
    installedNew: null,
    failed: null,
    message: null,
  };
  const binary = service.resolveBinary().path;
  if (!binary) {
    result.message = "No NinoCut binary is available to manage effect plugins.";
    return result;
  }

  const last = service.state.snapshot().lastPluginRefresh;
  const nowSeconds = Math.floor(service.now() / 1000);
  if (!force && last && nowSeconds - last < PLUGIN_CHECK_TTL_SECONDS) {
    result.message = "Plugin check skipped; the official effect plugins were checked within the last 6 hours.";
    return result;
  }

  const list = await service.runWith(binary, ["plugin", "list", "--json"], { timeoutMs: 60000 });
  const local = new Map<string, { tag: string | null; version: string | null; asset: string | null }>();
  if (list.ok && Array.isArray(list.data)) {
    for (const item of list.data) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (typeof record.id !== "string") continue;
      local.set(record.id, {
        tag: typeof record.tag === "string" ? record.tag : null,
        version: typeof record.version === "string" ? record.version : null,
        asset: typeof record.asset === "string" ? record.asset : null,
      });
    }
    result.installed = local.size;
  } else if (list.ok && list.data && Array.isArray((list.data as { plugins?: unknown }).plugins)) {
    for (const item of (list.data as { plugins: unknown[] }).plugins) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (typeof record.id !== "string") continue;
      local.set(record.id, {
        tag: typeof record.tag === "string" ? record.tag : null,
        version: typeof record.version === "string" ? record.version : null,
        asset: typeof record.asset === "string" ? record.asset : null,
      });
    }
    result.installed = local.size;
  }

  const dry = await service.runWith(binary, ["plugin", "install-official", "--dry-run", "--json"], { timeoutMs: 120000 });
  if (!dry.ok || !dry.data || typeof dry.data !== "object") {
    result.message = "Could not check the official effect plugins: " + (dry.error?.message || "unknown error");
    return result;
  }
  result.checked = true;
  const planned = Array.isArray((dry.data as { plugins?: unknown }).plugins) ? ((dry.data as { plugins: unknown[] }).plugins) : [];
  let outdated = 0;
  let missing = 0;
  let newer = 0;
  for (const item of planned) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id : "";
    const status = typeof record.status === "string" ? record.status : "";
    if (!id || status === "missing") continue;
    const targetTag = typeof record.tag === "string" ? record.tag : null;
    const targetVersion = targetTag ? normalizeVersion(targetTag) : null;
    const installed = local.get(id);
    if (!installed) {
      missing += 1;
      continue;
    }
    const installedVersion = normalizeVersion(installed.tag) || normalizeVersion(installed.version);
    if (targetVersion && installedVersion && compareVersions(targetVersion, installedVersion) > 0) {
      newer += 1;
    } else if (targetTag && installed.tag && targetTag !== installed.tag) {
      outdated += 1;
    }
  }
  if (result.installed === null) result.installed = new Set(planned.map((item) => (item as { id?: unknown })?.id).filter((id): id is string => typeof id === "string")).size - missing;

  if (newer === 0 && missing === 0 && outdated === 0) {
    service.state.update({ lastPluginRefresh: nowSeconds });
    result.message = planned.length
      ? "All official effect plugins are up to date (" + (result.installed ?? 0) + " installed)."
      : "No official effect plugins were reported by the marketplace.";
    return result;
  }

  const install = await service.runWith(binary, ["plugin", "install-official", "--json"], { timeoutMs: 900000 });
  if (!install.ok) {
    result.message = "Effect plugin update failed: " + (install.error?.message || "unknown error");
    return result;
  }
  const counts = parsePluginCounts(install.data);
  result.refreshed = true;
  result.updated = counts.updated ?? 0;
  result.installedNew = counts.installed ?? 0;
  result.failed = counts.failed ?? 0;
  service.state.update({ lastPluginRefresh: nowSeconds });
  // Reload: restart sessions owned by this process so the new plugin set is picked up.
  const owned = service.sessions.ownedIds();
  if (owned.length > 0) {
    await service.sessions.stopOwned();
    notes.push("Restarted " + owned.length + " NinoCut session" + (owned.length === 1 ? "" : "s") + " to reload the updated effect plugins.");
  }
  result.message =
    "Official effect plugins refreshed: " + result.updated + " updated, " + result.installedNew + " installed" +
    (result.failed ? ", " + result.failed + " failed" : "") + ".";
  return result;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Run the complete setup sequence. Never throws for expected failures. */
export async function runSetup(service: NinocutService, input: SetupInput = {}): Promise<SetupResult> {
  const result = emptyResult();
  const notes = result.notes;
  const wantUpdate = input.update !== false;
  const wantSkills = input.refreshSkills !== false;
  const wantPlugins = input.refreshPlugins !== false;
  const force = input.force === true;

  if (typeof input.binaryPath === "string") {
    service.saveConfig({ binaryPath: input.binaryPath.trim() });
  }

  let release: LatestRelease | null = null;
  let releaseError: string | null = null;
  const needRelease = wantUpdate || wantSkills;
  if (needRelease) {
    const latest = await service.latestRelease({ force });
    release = latest.release;
    releaseError = latest.error;
  }

  if (wantUpdate) {
    result.update.checked = true;
    result.update.latest = release?.version || null;
    const outcome = await updateBinary(service, release, releaseError, notes);
    result.update.action = outcome.action;
    result.update.message = outcome.message;
    result.update.current = outcome.version;
    if (outcome.action === "updated" || outcome.action === "installed") {
      service.state.update({ lastUpdateAt: Math.floor(service.now() / 1000) });
    }
  }

  const resolution = service.resolveBinary();
  const version = await service.versionOf(resolution.path, { refresh: true });
  result.binary = {
    path: resolution.path,
    source: resolution.source,
    version,
    pinned: resolution.pinned,
    managed: resolution.managed,
  };
  if (result.update.current === null) result.update.current = version;
  result.update.latest = release?.version || result.update.latest;
  result.update.updateAvailable = Boolean(version && result.update.latest && compareVersions(result.update.latest, version) > 0);

  if (wantSkills) {
    result.skills = await refreshSkills(service, release, notes);
  } else {
    result.skills = summarizeSkills(service.skillsFolder(), false, null);
  }

  if (wantPlugins) {
    result.plugins = await refreshPlugins(service, force, notes);
  }

  result.ok = Boolean(result.binary.path) && (result.update.action !== "failed" || !wantUpdate ? true : result.binary.path !== null) && result.skills.error === null;
  if (!wantUpdate && !result.binary.path) result.ok = false;
  if (result.binary.path && result.update.action !== "failed") result.ok = wantSkills ? result.skills.error === null : true;
  if (result.binary.path && result.update.action === "failed" && version) result.ok = true;
  return result;
}
