/**
 * Folder-scoped NinoCut sessions.
 *
 * NinoCut allows exactly one live session per project folder. The panel and the
 * agent therefore share one session: the plugin prefers a deterministic
 * "codex-<hash>" session for the folder and adopts any other live session that
 * already owns the folder (for example one started by the agent).
 */
import crypto from "node:crypto";
import path from "node:path";
import { SESSION_PREFIX } from "../shared/constants.ts";
import type { Envelope, NinocutRunner } from "./ninocut.ts";

export type SessionInfo = { id: string; folder: string; owned: boolean };

export class SessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionError";
  }
}

export function normalizeFolderKey(folder: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = path.resolve(folder);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function sessionIdForFolder(folder: string, platform: NodeJS.Platform = process.platform): string {
  const normalized = path.resolve(folder);
  const key = platform === "win32" ? normalized.toLowerCase() : normalized;
  return SESSION_PREFIX + crypto.createHash("sha256").update(key).digest("hex").slice(0, 12);
}

export function isSessionGoneError(envelope: Envelope): boolean {
  if (envelope.ok || !envelope.error) return false;
  const message = envelope.error.message || "";
  if (/is not active/i.test(message)) return true;
  if (/session/i.test(message) && /(not found|does not exist|is unknown|expired|no longer active)/i.test(message)) return true;
  return envelope.error.code === "not_found" && /session/i.test(message);
}

export class SessionManager {
  private readonly sessions = new Map<string, SessionInfo>();
  private readonly owned = new Set<string>();
  private readonly runner: NinocutRunner;
  private readonly getBinary: () => string | null;

  constructor(options: { runner: NinocutRunner; getBinary: () => string | null }) {
    this.runner = options.runner;
    this.getBinary = options.getBinary;
  }

  cached(folder: string): SessionInfo | null {
    return this.sessions.get(normalizeFolderKey(folder)) || null;
  }

  async ensure(folder: string): Promise<SessionInfo> {
    const resolved = path.resolve(folder);
    const key = normalizeFolderKey(resolved);
    const cached = this.sessions.get(key);
    if (cached) return cached;

    const binary = this.getBinary();
    const preferredId = sessionIdForFolder(resolved);

    // 1. Is the deterministic session already live?
    const show = await this.runner.run(binary, ["session", "show", "--id", preferredId, "--json"], { timeoutMs: 8000 });
    if (show.ok && show.data && show.data.status === "active" && typeof show.data.folder === "string" && sameFolder(show.data.folder, resolved)) {
      return this.remember(key, { id: preferredId, folder: resolved, owned: false });
    }

    // 2. Start it.
    const startArgs = ["session", "start", "--folder", resolved, "--id", preferredId, "--no-limit", "--json"];
    const start = await this.runner.run(binary, startArgs, { timeoutMs: 15000 });
    if (start.ok) {
      this.owned.add(preferredId);
      return this.remember(key, { id: preferredId, folder: resolved, owned: true });
    }

    const message = start.error?.message || "Could not start a NinoCut session.";

    // 3. Another live session already owns this folder: adopt it.
    const active = /already has an active session `([^`]+)`/.exec(message);
    if (active && active[1]) {
      return this.remember(key, { id: active[1], folder: resolved, owned: this.owned.has(active[1]) });
    }

    // 4. A stale session record blocks the id: replace it once.
    if (/already exists/i.test(message)) {
      await this.runner.run(binary, ["session", "stop", "--id", preferredId, "--json"], { timeoutMs: 8000 });
      const retry = await this.runner.run(binary, startArgs, { timeoutMs: 15000 });
      if (retry.ok) {
        this.owned.add(preferredId);
        return this.remember(key, { id: preferredId, folder: resolved, owned: true });
      }
      const retryMessage = retry.error?.message || message;
      const adopted = /already has an active session `([^`]+)`/.exec(retryMessage);
      if (adopted && adopted[1]) {
        return this.remember(key, { id: adopted[1], folder: resolved, owned: false });
      }
      throw new SessionError(retryMessage);
    }

    throw new SessionError(message);
  }

  invalidate(folder: string): void {
    this.sessions.delete(normalizeFolderKey(folder));
  }

  /** Stop sessions started by this server process. Adopted sessions are left running. */
  async stopOwned(): Promise<void> {
    const binary = this.getBinary();
    const ids = [...this.owned];
    this.owned.clear();
    await Promise.all(
      ids.map((id) => this.runner.run(binary, ["session", "stop", "--id", id, "--json"], { timeoutMs: 8000 }).catch(() => undefined)),
    );
  }

  ownedIds(): string[] {
    return [...this.owned];
  }

  /** Stop and forget the session for one folder when this process started it. */
  async stopFolder(folder: string): Promise<void> {
    const key = normalizeFolderKey(folder);
    const info = this.sessions.get(key);
    this.sessions.delete(key);
    if (!info || !this.owned.has(info.id)) return;
    this.owned.delete(info.id);
    await this.runner.run(this.getBinary(), ["session", "stop", "--id", info.id, "--json"], { timeoutMs: 8000 }).catch(() => undefined);
  }

  private remember(key: string, info: SessionInfo): SessionInfo {
    this.sessions.set(key, info);
    return info;
  }
}

function sameFolder(left: string, right: string): boolean {
  return normalizeFolderKey(left) === normalizeFolderKey(right);
}
