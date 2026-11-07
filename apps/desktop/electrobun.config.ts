import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ElectrobunConfig } from "electrobun";


// Bundle capability manifests, not the servers themselves. Installed commands remain
// independently discoverable on PATH; new projects need no desktop-specific entry.
const projects = resolve(import.meta.dir, "../../apps");
const capabilityManifests = Object.fromEntries(
	readdirSync(projects, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => [join(projects, entry.name, "vulcanus-mcp.json"), `mcp-capabilities/${entry.name}.json`])
		.filter(([source]) => existsSync(source!)),
);
export default {
	app: {
		name: "Vulcanus",
		identifier: "dev.vulcanus.desktop",
		version: "0.0.1",
	},
	build: {
		mainProcess: "bun",
		bun: {
			entrypoint: "src/bun/index.ts",
		},
		// Vite builds to dist/, we copy from there
		copy: {
			"dist/index.html": "views/mainview/index.html",
			"dist/assets": "views/mainview/assets",
			...capabilityManifests,
		},
		// Ignore Vite output in watch mode — HMR handles view rebuilds separately
		watchIgnore: ["dist/**"],
		mac: {
			bundleCEF: false,
		},
		linux: {
			bundleCEF: false,
		},
		win: {
			bundleCEF: false,
		},
	},
} satisfies ElectrobunConfig;
