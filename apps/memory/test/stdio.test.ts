import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const entry = join(__dirname, "..", "src", "index.ts");

function rpc(child: ReturnType<typeof spawn>, message: Record<string, unknown>): Promise<any> {
  return new Promise((resolve) => {
    let buf = "";
    const onData = (chunk: Buffer) => {
      buf += chunk.toString();
      // MCP stdio uses newline-delimited JSON
      const lines = buf.split("\n").filter(Boolean);
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.id === message.id) {
            child.stdout!.off("data", onData);
            resolve(parsed);
            return;
          }
        } catch {
          // keep buffering
        }
      }
      buf = lines.length ? "" : buf;
    };
    child.stdout!.on("data", onData);
  });
}

function send(child: ReturnType<typeof spawn>, message: Record<string, unknown>) {
  child.stdin!.write(JSON.stringify(message) + "\n");
}

test("the Bun server speaks MCP over stdio (initialize, tools/list, tools/call)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vulcanus-stdio-"));
  const db = join(dir, "memory.db");
  const child = spawn("bun", ["run", entry, "--memory-db", db, "--no-embeddings", "--core-chars", "0"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  try {
    const initPromise = rpc(child, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } } });
    send(child, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } } });
    const init = await initPromise;
    expect(init.result.protocolVersion).toBeTruthy();

    const listPromise = rpc(child, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    send(child, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const list = await listPromise;
    const toolNames = list.result.tools.map((t: any) => t.name).sort();
    expect(toolNames).toEqual(["memory_consolidate", "memory_entity", "memory_explore", "memory_forget", "memory_recall", "memory_remember", "memory_update"]);

    const callPromise = rpc(child, { jsonrpc: "2.0", id: 3, method: "tools/call" });
    send(child, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "memory_remember", arguments: { text: "Ana lives in Berlin", entities: ["Ana"] } } });
    const call = await callPromise;
    expect(call.result.content[0].text).toContain("Saved:");
  } finally {
    child.kill();
  }
}, 30_000);
