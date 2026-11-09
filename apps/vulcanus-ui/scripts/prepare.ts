import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { prepareSandboxRuntime } from "./prepare-sandbox";

// Cargo tracks known manifests. This list also invalidates bundling when projects
// are added or removed, without watching node_modules, virtualenvs, or build output.
const root = resolve(import.meta.dir, "..");
await prepareSandboxRuntime(root);
const apps = resolve(root, "..");
const projects: string[] = [];
for (const entry of await readdir(apps, { withFileTypes: true })) {
	if (entry.isDirectory() && await Bun.file(resolve(apps, entry.name, "vulcanus-mcp.json")).exists()) projects.push(entry.name);
}
const path = resolve(root, "src-tauri/capability-inputs.json");
const next = JSON.stringify(projects.sort());
const previous = await Bun.file(path).text().catch(() => "");
if (previous !== next) await Bun.write(path, next);
