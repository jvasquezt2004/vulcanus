#!/usr/bin/env bun
/** A model worker: `bun worker.ts <model>` hosts one Desert Ant model and serves its operations over
 * Bun IPC to the server process.
 *
 * Why a process per model: every native model library embeds the same Swift runtime classes, and
 * loading two into one process makes the Objective-C runtime warn of duplicate classes ("may cause
 * mysterious crashes"). One model per process also returns its memory exactly when it is stopped.
 *
 * Messages in:  { id, op, params }
 * Messages out: { ready } once, then { id, result } | { id, error } | { id, progress: [done, total?, message?] }
 */
import { MODELS, type ModelName } from "./models/index.ts";
import type { Op } from "./models/types.ts";

type Request = { id: number; op: string; params: unknown };

const name = process.argv[2] as ModelName | undefined;
if (!name || !(name in MODELS) || !process.send) {
  console.error(`usage: worker.ts <${Object.keys(MODELS).join("|")}> (spawned with IPC by the models server)`);
  process.exit(2);
}
const send = (message: unknown) => process.send!(message);

let ops: Record<string, Op> | null = null;
let loadError: string | null = null;
const loading = MODELS[name]
  .load()
  .then((loaded) => {
    ops = loaded;
  })
  .catch((error) => {
    loadError = `could not load ${name}: ${error instanceof Error ? error.message : String(error)}`;
  });

// One request at a time: the models are not documented as safe to call concurrently.
let queue: Promise<void> = loading;
process.on("message", (message: Request) => {
  queue = queue.then(async () => {
    const { id, op, params } = message;
    try {
      if (loadError) throw new Error(loadError);
      const fn = ops?.[op];
      if (!fn) throw new Error(`${name} has no operation ${JSON.stringify(op)}`);
      const result = await fn(params, (done, total, text) => send({ id, progress: [done, total, text] }));
      send({ id, result });
    } catch (error) {
      send({ id, error: error instanceof Error ? error.message : String(error) });
    }
  });
});
process.on("disconnect", () => process.exit(0));
