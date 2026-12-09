/** A stand-in for src/worker.ts in pool tests: no model, just the IPC protocol.
 *
 * Ops: echo (returns params), progress (two progress messages then a result), sleep (never answers
 * until killed), fail (an error), pid (the process id), crash (exits mid-request).
 */
const send = (message: unknown) => process.send!(message);

process.on("message", async ({ id, op, params }: { id: number; op: string; params: any }) => {
  switch (op) {
    case "echo":
      return send({ id, result: { model: process.argv[2], params } });
    case "progress":
      send({ id, progress: [1, 2, "halfway"] });
      send({ id, progress: [2, 2, "done"] });
      return send({ id, result: "ok" });
    case "sleep":
      return; // the pool must kill us
    case "fail":
      return send({ id, error: "it broke" });
    case "pid":
      return send({ id, result: process.pid });
    case "crash":
      process.exit(3);
  }
});
process.on("disconnect", () => process.exit(0));
