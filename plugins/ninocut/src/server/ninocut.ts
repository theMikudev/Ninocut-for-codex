/**
 * NinoCut CLI process runner.
 *
 * Every NinoCut invocation runs with --json and answers with one ninocut.cli/v1
 * envelope ({ ok, command, data, error, schema, version, warnings }). This module
 * spawns the executable, enforces timeouts, serializes commands, and parses the
 * envelope tolerantly.
 */
import { spawn, type ChildProcess } from "node:child_process";

export type EnvelopeError = { code: string; message: string; hint?: string };

export type Envelope<T = any> = {
  ok: boolean;
  command: string | null;
  data: T | null;
  error: EnvelopeError | null;
  warnings: unknown[];
  schema: string | null;
  version: string | null;
  raw: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
};

export type RunOptions = {
  timeoutMs?: number;
  cwd?: string;
  env?: Record<string, string | undefined>;
};

const MAX_OUTPUT_BYTES = 128 * 1024 * 1024;

export function commandForBinary(binary: string, args: string[]): { command: string; args: string[] } {
  if (/\.(?:mjs|cjs|js)$/i.test(binary)) {
    return { command: process.execPath, args: [binary, ...args] };
  }
  return { command: binary, args };
}

function parseLooseJson(raw: string): unknown {
  const text = raw.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // Fall through: some commands may emit a leading notice before the envelope.
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeError(value: unknown): EnvelopeError | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const code = typeof record.code === "string" ? record.code : "error";
  const message = typeof record.message === "string" ? record.message : JSON.stringify(value);
  const error: EnvelopeError = { code, message };
  if (typeof record.hint === "string") error.hint = record.hint;
  return error;
}

export function failureEnvelope(code: string, message: string, extra: Partial<Envelope> = {}): Envelope {
  return {
    ok: false,
    command: null,
    data: null,
    error: { code, message },
    warnings: [],
    schema: null,
    version: null,
    raw: "",
    stderr: "",
    exitCode: null,
    durationMs: 0,
    timedOut: false,
    ...extra,
  };
}

/** Parse a ninocut.cli/v1 envelope from raw stdout. Never throws. */
export function parseEnvelope(
  raw: string,
  meta: { stderr?: string; exitCode?: number | null; durationMs?: number; timedOut?: boolean } = {},
): Envelope {
  const stderr = meta.stderr ?? "";
  const exitCode = meta.exitCode ?? null;
  const durationMs = meta.durationMs ?? 0;
  const timedOut = meta.timedOut ?? false;
  const parsed = parseLooseJson(raw);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    const looksLikeEnvelope = "ok" in record || "schema" in record || "command" in record || "data" in record || "error" in record;
    if (looksLikeEnvelope) {
      const error = normalizeError(record.error);
      const ok = record.ok === true;
      return {
        ok,
        command: typeof record.command === "string" ? record.command : null,
        data: (record.data as Envelope["data"]) ?? null,
        error: ok ? null : error || { code: "error", message: "NinoCut command failed." },
        warnings: Array.isArray(record.warnings) ? record.warnings : [],
        schema: typeof record.schema === "string" ? record.schema : null,
        version: typeof record.version === "string" ? record.version : null,
        raw,
        stderr,
        exitCode,
        durationMs,
        timedOut,
      };
    }
  }
  let message: string;
  if (timedOut) {
    message = "NinoCut command timed out after " + Math.round(durationMs) + " ms.";
  } else {
    const detail = (stderr || raw).trim();
    message = detail
      ? "NinoCut did not return a JSON envelope: " + detail.slice(0, 600)
      : "NinoCut returned no output" + (exitCode === null ? "." : " (exit code " + exitCode + ").");
  }
  return {
    ok: false,
    command: null,
    data: null,
    error: { code: timedOut ? "timeout" : "invalid_output", message },
    warnings: [],
    schema: null,
    version: null,
    raw,
    stderr,
    exitCode,
    durationMs,
    timedOut,
  };
}

export class NinocutRunner {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly active = new Set<ChildProcess>();
  private readonly defaultTimeoutMs: number;

  constructor(options: { defaultTimeoutMs?: number } = {}) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 20000;
  }

  /** Run one NinoCut command. Commands are serialized to avoid session file races. */
  run(binary: string | null, args: string[], options: RunOptions = {}): Promise<Envelope> {
    if (!binary) {
      return Promise.resolve(
        failureEnvelope(
          "binary_not_found",
          "The NinoCut CLI was not found. Call ninocut.setup to install or locate it, or set NINOCUT_BIN.",
        ),
      );
    }
    const task = this.tail.then(
      () => this.exec(binary, args, options),
      () => this.exec(binary, args, options),
    );
    this.tail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private exec(binary: string, args: string[], options: RunOptions): Promise<Envelope> {
    const { command, args: commandArgs } = commandForBinary(binary, args);
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const startedAt = Date.now();
    return new Promise<Envelope>((resolve) => {
      let stdout = "";
      let stdoutBytes = 0;
      let stderr = "";
      let truncated = false;
      let timedOut = false;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      let child: ChildProcess;
      try {
        child = spawn(command, commandArgs, {
          cwd: options.cwd,
          env: { ...process.env, ...options.env },
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
      } catch (error) {
        resolve(failureEnvelope("spawn_failed", "Could not start NinoCut: " + describeError(error)));
        return;
      }
      this.active.add(child);

      const finish = (exitCode: number | null, spawnError?: unknown) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        this.active.delete(child);
        if (spawnError) {
          resolve(failureEnvelope("spawn_failed", "Could not start NinoCut: " + describeError(spawnError), { durationMs: Date.now() - startedAt }));
          return;
        }
        if (truncated) stderr += "\n[output truncated]";
        const envelope = parseEnvelope(stdout, {
          stderr,
          exitCode,
          durationMs: Date.now() - startedAt,
          timedOut,
        });
        if (timedOut && envelope.ok) {
          envelope.ok = false;
          envelope.error = { code: "timeout", message: "NinoCut command timed out after " + timeoutMs + " ms." };
        }
        resolve(envelope);
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdoutBytes >= MAX_OUTPUT_BYTES) {
          truncated = true;
          return;
        }
        stdoutBytes += chunk.length;
        stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderr.length < 200_000) stderr += chunk.toString("utf8");
      });
      child.on("error", (error) => finish(null, error));
      child.on("close", (code) => finish(code));
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          timedOut = true;
          try {
            child.kill();
          } catch {
            // The process may have exited already.
          }
          // Do not wait forever for a wedged child on Windows.
          setTimeout(() => finish(null), 2500).unref?.();
        }, timeoutMs);
        timer.unref?.();
      }
    });
  }

  killAll(): void {
    for (const child of this.active) {
      try {
        child.kill();
      } catch {
        // Ignore.
      }
    }
    this.active.clear();
  }
}

export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
