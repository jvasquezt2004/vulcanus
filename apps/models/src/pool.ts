/** The worker pool: one process per model, started on first use, stopped when idle.
 *
 * `call(model, op, params, ctx)` starts the model's worker if it is not running, sends the request
 * and resolves with the result. Progress from the worker reaches `ctx.progress`. Cancelling the
 * request (ctx.signal) stops the worker: a long transcription has no cheaper way out, and the next
 * call starts a fresh one. A worker with nothing in flight is stopped after the idle TTL.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { NO_CONTEXT, type ToolContext } from "vulcanus-kit";
import { idleUnloadSeconds } from "./config.ts";
import type { ModelName } from "./models/index.ts";

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; ctx: ToolContext };

/** The worker entry next to this file: worker.js in a build, worker.ts in a checkout. */
export function workerEntry(dir = import.meta.dir): string {
  const built = path.join(dir, "worker.js");
  return fs.existsSync(built) ? built : path.join(dir, "worker.ts");
}

class Worker {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private idle: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly model: ModelName,
    private readonly entry: string,
    private readonly idleMs: number,
  ) {}

  get running(): boolean {
    return this.proc !== null;
  }

  get pid(): number | null {
    return this.proc?.pid ?? null;
  }

  private start() {
    const proc = Bun.spawn([process.execPath, this.entry, this.model], {
      stdin: "ignore",
      // stdout is the MCP channel in the server; a native library that prints must not reach it.
      stdout: "pipe",
      stderr: "inherit",
      env: process.env,
      ipc: (message) => this.receive(message),
      onExit: (_p, code, signal) => {
        if (this.proc !== proc) return;
        this.proc = null;
        this.failAll(new Error(`the ${this.model} model stopped unexpectedly (${signal ?? `exit ${code}`})`));
      },
    });
    void (async () => {
      for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) process.stderr.write(chunk);
    })().catch(() => {});
    this.proc = proc;
  }

  private receive(message: { id?: number; result?: unknown; error?: string; progress?: [number, number?, string?] }) {
    const entry = message.id !== undefined ? this.pending.get(message.id) : undefined;
    if (!entry) return;
    if (message.progress) {
      entry.ctx.progress(...message.progress);
      return;
    }
    this.pending.delete(message.id!);
    if (message.error !== undefined) entry.reject(new Error(message.error));
    else entry.resolve(message.result);
    this.scheduleIdle();
  }

  private failAll(error: Error) {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) entry.reject(error);
  }

  private scheduleIdle() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    if (this.pending.size > 0 || this.idleMs <= 0) return;
    this.idle = setTimeout(() => this.stop(), this.idleMs);
    this.idle.unref?.();
  }

  call(op: string, params: unknown, ctx: ToolContext): Promise<unknown> {
    if (ctx.signal.aborted) return Promise.reject(new Error("cancelled"));
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    if (!this.proc) this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        // The only way to interrupt a model mid-run: stop its process. The next call starts a new one.
        if (this.pending.has(id)) this.stop(new Error("cancelled"));
      };
      ctx.signal.addEventListener("abort", onAbort, { once: true });
      const done = <T>(fn: (v: T) => void) => (v: T) => {
        ctx.signal.removeEventListener("abort", onAbort);
        fn(v);
      };
      this.pending.set(id, { resolve: done(resolve), reject: done(reject), ctx });
      this.proc!.send({ id, op, params });
    });
  }

  stop(reason = new Error(`the ${this.model} model was stopped`)) {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const proc = this.proc;
    this.proc = null;
    this.failAll(reason);
    proc?.kill();
  }
}

export class Pool {
  private workers = new Map<ModelName, Worker>();
  private readonly idleMs: number;

  constructor(
    private readonly entry = workerEntry(),
    idleSeconds = idleUnloadSeconds(),
  ) {
    this.idleMs = idleSeconds * 1000;
  }

  call<T = unknown>(model: ModelName, op: string, params: unknown, ctx: ToolContext = NO_CONTEXT): Promise<T> {
    let worker = this.workers.get(model);
    if (!worker) this.workers.set(model, (worker = new Worker(model, this.entry, this.idleMs)));
    return worker.call(op, params, ctx) as Promise<T>;
  }

  /** The models with a live worker, and their pids (for tests and diagnostics). */
  running(): Record<string, number> {
    return Object.fromEntries([...this.workers.values()].filter((w) => w.running).map((w) => [w.model, w.pid!]));
  }

  stopAll() {
    for (const worker of this.workers.values()) worker.stop();
  }
}
