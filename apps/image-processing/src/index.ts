#!/usr/bin/env bun
/** bin entry: vulcanus-image-processing <tool> --flags | list | catalog | <tool> --help. */
import { MODEL_TOOLS, cliMain } from "./cli.ts";

// ONNX Runtime writes a device ID and an event database into the user's home unless ORT_DISABLE_TELEMETRY is set
// when the process starts (setting process.env later does not reach it). The desktop sets it; run on its own, a
// command that loads a model starts itself again with it.
if (process.env.ORT_DISABLE_TELEMETRY !== "1" && MODEL_TOOLS.has(process.argv[2] ?? "") && !process.argv.includes("--help") && !process.argv.includes("-h")) {
  const child = Bun.spawn([process.execPath, ...process.argv.slice(1)], {
    env: { ...process.env, ORT_DISABLE_TELEMETRY: "1" },
    stdio: ["inherit", "inherit", "inherit"],
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  process.exit(await child.exited);
}

process.exit(await cliMain(process.argv.slice(2)));
