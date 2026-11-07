import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Utils } from "electrobun/main";
import { DEFAULT_SETTINGS, HARNESS_IDS, type AppSettings } from "../shared/harness";

const file = () => join(Utils.paths.userData, "settings.json");

function sanitize(value: unknown): AppSettings {
	const raw = (value && typeof value === "object" ? value : {}) as Partial<AppSettings>;
	return {
		harness: HARNESS_IDS.includes(raw.harness as never) ? (raw.harness as AppSettings["harness"]) : DEFAULT_SETTINGS.harness,
		cwd: typeof raw.cwd === "string" ? raw.cwd : null,
		selections: raw.selections && typeof raw.selections === "object" ? raw.selections : {},
		capabilityEnabled: raw.capabilityEnabled && typeof raw.capabilityEnabled === "object" && !Array.isArray(raw.capabilityEnabled)
			? Object.fromEntries(Object.entries(raw.capabilityEnabled).filter(([, enabled]) => typeof enabled === "boolean"))
			: {},
	};
}

export async function loadSettings(): Promise<AppSettings> {
	try {
		return sanitize(await Bun.file(file()).json());
	} catch {
		return { ...DEFAULT_SETTINGS };
	}
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
	const next = sanitize({ ...(await loadSettings()), ...patch });
	await mkdir(dirname(file()), { recursive: true });
	await Bun.write(file(), JSON.stringify(next, null, 2));
	return next;
}
