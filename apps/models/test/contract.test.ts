/** The server's contract: the committed catalog matches the tools, the CLI follows the kit contract,
 * the MCP server answers over stdio, and the tools that need no model work without one.
 */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildServer, catalogDocument } from "../src/index.ts";
import { TOOLS } from "../src/tools.ts";
import { wav16, decodeAudio } from "../src/audio.ts";

const ROOT = path.join(import.meta.dir, "..");
const ENTRY = path.join(ROOT, "src/index.ts");
const run = (...args: string[]) => Bun.spawnSync([process.execPath, ENTRY, ...args], { cwd: ROOT });

describe("catalog", () => {
  test("the committed catalog.json is what the tools emit (regenerate: bun run catalog)", () => {
    const committed = JSON.parse(fs.readFileSync(path.join(ROOT, "catalog.json"), "utf8"));
    expect(committed).toEqual(JSON.parse(JSON.stringify(catalogDocument())));
  });

  test("lists the tools the server serves, by their own names, for direct calls", async () => {
    const document = catalogDocument();
    // usesCatalog: true would make the gateway wrap every call in a call_tool the server does not have.
    expect(document.usesCatalog).toBe(false);
    const names = document.tools.map((t: any) => t.name);
    expect(names).toContain("transcribe_audio");
    expect(names).toContain("check_image_safety");
    expect(names).not.toContain("create_video_clips");
    expect(names).toHaveLength(17);
    const served = buildServer().listTools().map((t) => t.name);
    expect(served.sort()).toEqual([...names].sort());
  });

  test("defaulted arguments are optional in the input schema", () => {
    const emoji = catalogDocument().tools.find((t: any) => t.name === "suggest_emoji") as any;
    expect(emoji.inputSchema.required).toEqual(["text"]);
  });

  test("the manifest points at the catalog and declares the API key setting", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "vulcanus-mcp.json"), "utf8"));
    expect(manifest.id).toBe("vulcanus");
    expect(fs.existsSync(path.join(ROOT, manifest.catalog))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, manifest.bun))).toBe(true);
    expect(manifest.settings.map((s: any) => s.key)).toEqual(["DESERT_ANT_API_KEY"]);
  });
});

describe("cli", () => {
  test("list, --help and exit codes", () => {
    const list = run("list");
    expect(list.exitCode).toBe(0);
    expect(list.stdout.toString()).toContain("transcribe_audio");
    const help = run("suggest_photo_crop", "--help");
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toContain("--aspect VALUE");
    expect(run("nope").exitCode).toBe(2);
    expect(run("suggest_photo_crop", "--image-file", "relative.png", "--aspect", "1").exitCode).toBe(2);
  });

  test("restore_personal_data runs without a model", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "models-test-"));
    const mapping = path.join(dir, "m.json");
    fs.writeFileSync(mapping, JSON.stringify({ "[EMAIL_1]": { label: "EMAIL", original: "a@b.c" } }));
    const out = run("restore_personal_data", "--text", "mail [EMAIL_1] or [EMAIL_2]", "--mapping-file", mapping);
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.stdout.toString())).toEqual({
      restored_text: "mail a@b.c or [EMAIL_2]",
      replaced: ["[EMAIL_1]"],
      unmapped: ["[EMAIL_2]"],
    });
  });

  test("detect_text_language runs in-process (Tongue ships its weights)", () => {
    const out = run("detect_text_language", "--text", "kann ich das haben");
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.stdout.toString()).language).toBe("de");
  });
});

describe("mcp", () => {
  test("tools/list carries input and output schemas; errors come back as tool errors", async () => {
    const server = buildServer();
    const listed = server.listTools();
    expect(listed.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(listed.every((t) => t.outputSchema)).toBe(true);
    const bad = await server.callTool("suggest_photo_crop", { image_file: "relative.png", aspect: 1 });
    expect(bad.isError).toBe(true);
    expect(bad.content[0]!.text).toContain("Invalid arguments for suggest_photo_crop");
    const missing = await server.callTool("detect_language", { audio_file: "/nonexistent/x.wav" });
    expect(missing.isError).toBe(true);
    const ok = await server.callTool("detect_text_language", { text: "bonjour tout le monde" });
    expect(ok.structuredContent?.language).toBe("fr");
    expect(JSON.parse(ok.content[0]!.text)).toEqual(ok.structuredContent!);
  });

  test("serves the MCP handshake over stdio", async () => {
    const proc = Bun.spawn([process.execPath, ENTRY], { cwd: ROOT, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    const send = (msg: unknown) => proc.stdin.write(JSON.stringify(msg) + "\n");
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const reader = proc.stdout.getReader();
    let text = "";
    const deadline = Date.now() + 10000;
    while (!text.includes('"id":2') && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    proc.kill();
    const reply = text.split("\n").find((line) => line.includes('"id":2'))!;
    expect(JSON.parse(reply).result.tools).toHaveLength(17);
  });
});

describe("audio", () => {
  test("WAV round-trips through the JS decoder without ffmpeg", async () => {
    const samples = new Float32Array(1600).map((_, i) => Math.sin(i / 10) * 0.5);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "models-wav-")), "tone.wav");
    fs.writeFileSync(file, wav16(samples, 16000));
    const audio = await decodeAudio(file);
    expect(audio.sampleRate).toBe(16000);
    expect(audio.samples.length).toBe(1600);
    expect(Math.abs(audio.samples[100]! - samples[100]!)).toBeLessThan(1e-3);
  });

  test("a missing file is a clear error", async () => {
    await expect(decodeAudio("/nonexistent/a.mp3")).rejects.toThrow("no audio file at /nonexistent/a.mp3");
  });
});
