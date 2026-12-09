/** The worker pool: lazy start, one process per model, progress, errors, cancellation, idle stop. */
import { afterEach, describe, expect, test } from "bun:test";
import * as path from "node:path";
import { Pool, workerEntry } from "../src/pool.ts";

const FAKE = path.join(import.meta.dir, "fixtures/echo-worker.ts");
const pools: Pool[] = [];
const make = (idleSeconds = 600) => {
  const pool = new Pool(FAKE, idleSeconds);
  pools.push(pool);
  return pool;
};
afterEach(() => pools.splice(0).forEach((p) => p.stopAll()));

const ctx = (signal = new AbortController().signal, progress: (...a: any[]) => void = () => {}) => ({ signal, progress });
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitFor = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await Bun.sleep(20);
  return cond();
};

describe("Pool", () => {
  test("starts nothing until a call, then one worker per model", async () => {
    const pool = make();
    expect(pool.running()).toEqual({});
    expect(await pool.call("emo", "echo", { a: 1 })).toEqual({ model: "emo", params: { a: 1 } });
    expect(Object.keys(pool.running())).toEqual(["emo"]);
    await pool.call("gist", "echo", {});
    const running = pool.running();
    expect(Object.keys(running).sort()).toEqual(["emo", "gist"]);
    expect(running.emo).not.toBe(running.gist);
    // A second call reuses the same process.
    const pid = await pool.call<number>("emo", "pid", {});
    expect(pid).toBe(running.emo);
  });

  test("forwards progress and rejects with the worker's error", async () => {
    const pool = make();
    const seen: unknown[] = [];
    expect(await pool.call("emo", "progress", {}, ctx(undefined, (...a) => seen.push(a)))).toBe("ok");
    expect(seen).toEqual([
      [1, 2, "halfway"],
      [2, 2, "done"],
    ]);
    await expect(pool.call("emo", "fail", {})).rejects.toThrow("it broke");
  });

  test("cancelling a call stops its worker; the next call starts a fresh one", async () => {
    const pool = make();
    const first = await pool.call<number>("voz", "pid", {});
    const abort = new AbortController();
    const pending = pool.call("voz", "sleep", {}, ctx(abort.signal));
    abort.abort();
    await expect(pending).rejects.toThrow("cancelled");
    expect(await waitFor(() => !alive(first))).toBe(true);
    const second = await pool.call<number>("voz", "pid", {});
    expect(second).not.toBe(first);
  });

  test("a worker that dies fails its calls and is replaced", async () => {
    const pool = make();
    await expect(pool.call("eye", "crash", {})).rejects.toThrow(/stopped unexpectedly/);
    expect(await pool.call("eye", "echo", 1)).toEqual({ model: "eye", params: 1 });
  });

  test("an idle worker is stopped after the TTL", async () => {
    const pool = make(0.2);
    const pid = await pool.call<number>("emo", "pid", {});
    expect(await waitFor(() => !alive(pid))).toBe(true);
    expect(pool.running()).toEqual({});
  });

  test("worker entry resolves to the source file in a checkout", () => {
    expect(workerEntry(path.join(import.meta.dir, "../src"))).toEndWith("src/worker.ts");
  });
});
