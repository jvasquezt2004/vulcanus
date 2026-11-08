import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverMcps } from "./discover";

test("discovers newly added project manifests without caching and scopes launches", async () => {
	const root = mkdtempSync(join(tmpdir(), "capabilities-"));
	expect(await discoverMcps("/workspace", root)).toEqual([]);
	const project = join(root, "new-project");
	mkdirSync(project);
	writeFileSync(join(project, "vulcanus-mcp.json"), JSON.stringify({
		id: "new-server", name: "New server", description: "A server", command: "sh", projectArgs: ["--project"],
	}));
	const servers = await discoverMcps("/workspace", root);
	expect(servers).toHaveLength(1);
	expect(servers[0].manifest.id).toBe("new-server");
	expect(servers[0].launch?.args).toEqual(["--project", "/workspace"]);
	writeFileSync(join(project, "vulcanus-mcp.json"), JSON.stringify({
		id: "new-server", name: "New server", description: "A server", command: "nonexistent-capability-command-492746",
	}));
	expect((await discoverMcps("/workspace", root))[0].launch).toBeNull();
});

test("user manifests take precedence over project manifests", async () => {
	const root = mkdtempSync(join(tmpdir(), "capability-projects-"));
	const users = mkdtempSync(join(tmpdir(), "capability-users-"));
	mkdirSync(join(root, "project"));
	const manifest = { id: "example", name: "Project", description: "", command: "sh" };
	writeFileSync(join(root, "project", "vulcanus-mcp.json"), JSON.stringify(manifest));
	writeFileSync(join(users, "example.json"), JSON.stringify({ ...manifest, name: "User" }));
	expect((await discoverMcps(undefined, root, users))[0].manifest.name).toBe("User");
});
