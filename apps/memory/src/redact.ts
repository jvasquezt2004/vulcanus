/** Personal-data redaction for memory_recall(redact=true), through Desert Ant Labs' Redact model.
 *
 * Memory runs no model of its own: it calls `vulcanus-models redact-texts`, which runs Redact
 * through the official JavaScript SDK (`@desert-ant-labs/redact`), so every redaction is covered by the
 * SDK's license. Where `vulcanus-models` is unavailable, redaction fails with a reason and nothing is
 * returned unredacted. The Python fallback (apps/memory-mcp) does the same.
 *
 * Finding `vulcanus-models`: `VULCANUS_MODELS_DIR` (its project, as the desktop's override), then the
 * command on PATH, then the sibling `apps/models` of a checkout or bundle, run with this bun.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/** Where Desert Ant Labs' native libraries exist (apps/models/vulcanus-mcp.json `platforms`). */
export const MODEL_PLATFORMS = ["darwin-arm64", "linux-x64", "linux-arm64"];

export class RedactionUnavailable extends Error {}

function platformKey(): string {
  return `${process.platform}-${process.arch}`;
}

function projectEntry(dir: string): string | null {
  for (const entry of ["dist/index.js", "src/index.ts"]) {
    const file = path.join(dir, entry);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

/** The argv that runs `vulcanus-models`, or null when it cannot be found. */
export function modelsCommand(
  env: Record<string, string | undefined> = process.env,
  sibling: string = path.resolve(import.meta.dir, "../../models"),
): string[] | null {
  const override = env.VULCANUS_MODELS_DIR?.trim();
  if (override) {
    const entry = projectEntry(override);
    return entry ? [process.execPath, entry] : null;
  }
  const onPath = Bun.which("vulcanus-models", env.PATH ? { PATH: env.PATH } : undefined);
  if (onPath) return [onPath];
  const entry = fs.existsSync(path.join(sibling, "package.json")) ? projectEntry(sibling) : null;
  return entry ? [process.execPath, entry] : null;
}

/** Replace personal data in each text with placeholders like [GIVEN_NAME_1] (labels: all but ORG, confidence
 *  0.6). Each text is redacted on its own; a placeholder means the same value in every text. */
export async function redactPersonalData(texts: string[], command: string[] | null = modelsCommand()): Promise<string[]> {
  if (!MODEL_PLATFORMS.includes(platformKey())) {
    throw new RedactionUnavailable(`the Redact model does not run on this computer (${platformKey()}); it runs on ${MODEL_PLATFORMS.join(", ")}`);
  }
  if (!command) {
    throw new RedactionUnavailable("it needs the Vulcanus model tools (`vulcanus-models`), which are not installed");
  }
  // The texts go through stdin, not argv (visible to other processes) or a file: the real values stay in memory.
  let proc;
  try {
    proc = Bun.spawn([...command, "redact-texts"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  } catch (error) {
    throw new RedactionUnavailable(`\`vulcanus-models\` could not start: ${error instanceof Error ? error.message : String(error)}`);
  }
  proc.stdin.write(JSON.stringify({ texts }));
  proc.stdin.end();
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) {
    const reason = stderr.trim().split("\n").filter(Boolean).at(-1) ?? `exit status ${code}`;
    throw new RedactionUnavailable(`the Redact model failed: ${reason}`);
  }
  let redacted: unknown;
  try {
    redacted = (JSON.parse(stdout) as { texts?: unknown }).texts;
  } catch {
    redacted = null;
  }
  if (!Array.isArray(redacted) || redacted.length !== texts.length || !redacted.every((t) => typeof t === "string")) {
    throw new RedactionUnavailable("the Redact model returned no text");
  }
  return redacted as string[];
}
