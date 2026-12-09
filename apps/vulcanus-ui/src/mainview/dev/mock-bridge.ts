/**
 * Dev-only stand-in for the Rust host, used when the webview runs in a plain browser
 * (`vite` on :5174). Lets the whole UI be previewed: fake harnesses and models, a fake folder
 * with real audio / image / PDF / text blobs, and a scripted agent turn that creates a file.
 * Never bundled into production builds.
 */
import type { DirEntry, DirListing } from "../../shared/files";
import type { ChatMessage, ChatSummary } from "../../shared/chats";
import type { AppSettings, ModelInfo, NewSkill, RunRequest, SandboxStatus, SkillDetail } from "../../shared/harness";
import statueUrl from "../assets/statue-light.jpg";
import { getMockUrl, registerMockUrl } from "@/lib/files";
import { nameProblem, splitName, uniqueName } from "./names";
import { emit } from "@/lib/rpc";

const ROOT = "/home/dev/forge-notes";
let settings: AppSettings = { harness: "claude", cwd: ROOT, selections: {}, capabilityEnabled: {}, capabilityEnv: {}, skillEnabled: {} };

/** Saved chats, as the Rust host's SQLite store would keep them (lost on reload). */
const chats = new Map<string, { chat: ChatSummary; messages: ChatMessage[] }>();

const efforts = (...ids: string[]) => ids.map((id) => ({ id, label: id === "xhigh" ? "Extra high" : id[0]!.toUpperCase() + id.slice(1) }));
const MODELS: Record<string, ModelInfo[]> = {
	claude: [
		{ id: "default", label: "Default (recommended)", efforts: efforts("low", "medium", "high", "xhigh", "max"), isDefault: true },
		{ id: "opus", label: "Opus 5.5", efforts: efforts("low", "medium", "high", "xhigh", "max") },
		{ id: "sonnet", label: "Sonnet 5.5", efforts: efforts("low", "medium", "high", "xhigh", "max") },
		{ id: "haiku", label: "Haiku 5.5", efforts: efforts("low", "medium", "high") },
	],
	codex: [
		{ id: "gpt-6.1-sol", label: "GPT-6.1-Sol", efforts: efforts("low", "medium", "high", "xhigh", "max", "ultra"), defaultEffort: "low", isDefault: true },
		{ id: "gpt-6-astra", label: "GPT-6-Astra", efforts: efforts("low", "medium", "high", "xhigh", "max", "ultra"), defaultEffort: "low" },
	],
	opencode: [
		{ id: "opencode/big-pickle", label: "Big Pickle", group: "opencode", efforts: [] },
		{ id: "opencode/glm-5.3-flash-free", label: "GLM 5.3 Flash Free", group: "opencode", efforts: efforts("low", "high", "max") },
		{ id: "ollama/qwen2.5-coder:3b-base", label: "qwen2.5-coder:3b-base", group: "ollama", efforts: [] },
	],
};

// ---- fixtures -----------------------------------------------------------------------------

function wav(seconds: number, hz: number): Blob {
	const rate = 22050;
	const n = rate * seconds;
	const buf = new ArrayBuffer(44 + n * 2);
	const v = new DataView(buf);
	const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
	str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE"); str(12, "fmt ");
	v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
	v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
	str(36, "data"); v.setUint32(40, n * 2, true);
	for (let i = 0; i < n; i++) {
		const t = i / rate;
		const env = Math.min(1, t * 8) * Math.min(1, (seconds - t) * 8) * (0.5 + 0.5 * Math.sin(t * 3));
		v.setInt16(44 + i * 2, Math.sin(2 * Math.PI * hz * t) * 9000 * env, true);
	}
	return new Blob([buf], { type: "audio/wav" });
}

/** A minimal valid PDF with one line of text per page. */
function pdf(lines: string[]): Blob {
	const objs: string[] = [];
	objs.push("<< /Type /Catalog /Pages 2 0 R >>");
	const kids = lines.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
	objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${lines.length} >>`);
	objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>");
	lines.forEach((line, i) => {
		const content = `BT /F1 28 Tf 60 700 Td (${line}) Tj ET`;
		objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
		objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
	});
	let out = "%PDF-1.4\n";
	const offsets: number[] = [];
	objs.forEach((o, i) => {
		offsets.push(out.length);
		out += `${i + 1} 0 obj\n${o}\nendobj\n`;
	});
	const xref = out.length;
	out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
	out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
	return new Blob([out], { type: "application/pdf" });
}

type Node = { entry: Omit<DirEntry, "children">; children?: string[] };
const fs = new Map<string, Node>();
const now = Date.now();

function add(path: string, kind: DirEntry["kind"], blob: Blob | null, ageMin = 30) {
	const name = path.split("/").pop()!;
	fs.set(path, { entry: { name, path, kind, ext: kind === "folder" ? "" : (name.split(".").pop() ?? ""), size: blob?.size ?? 0, mtimeMs: now - ageMin * 60_000 } });
	if (blob) registerMockUrl(path, URL.createObjectURL(blob));
}
const text = (s: string) => new Blob([s], { type: "text/plain" });
const html = (s: string) => new Blob([s], { type: "text/html" });
const demoHtml = `<!doctype html>
<html><head><meta charset="utf-8"><title>Live preview</title>
<style>body{font:13px/1.4 system-ui,sans-serif;margin:0;padding:18px;background:#f7f6f2;color:#222}#n{font-size:44px;font-weight:700}</style></head>
<body><p>This page is running inside the board, sandboxed.</p><div id="n">0</div>
<p><button id="b">click me</button></p>
<script>document.getElementById('n').textContent='live';let n=0;b.onclick=()=>{n++;document.getElementById('n').textContent=n};</script>
</body></html>`;

async function seed() {
	const statue = await fetch(statueUrl).then((r) => r.blob());
	add("recordings", "folder", null);
	add("scans", "folder", null);
	add("transcripts", "folder", null);
	add("interview-01.wav", "audio", wav(7, 330), 90);
	add("interview-02.wav", "audio", wav(5, 220), 80);
	add("portrait.png", "image", statue, 60);
	add("contact-sheet.png", "image", statue, 55);
	add("report.pdf", "pdf", pdf(["Vulcanus demo report", "Page two: findings", "Page three: next steps"]), 45);
	add("notes.md", "text", text("# Forge notes\n\n- Transcribe the **two interviews**\n- Redact names from the report\n\n```py\nprint('hello forge')\n```\n"), 40);
	add("summary.txt", "text", text("Two interviews recorded.\nSpeakers: 2.\nLanguage: English.\nLength: 12 minutes.\nTopics: forge, bronze, tools, apprenticeship.\n"), 35);
	add("transcribe.py", "text", text("from vulcanus import transcribe\n\nfor f in ['interview-01.wav', 'interview-02.wav']:\n    print(transcribe(f))\n"), 25);
	add("chart-demo.html", "html", html(demoHtml), 12);
	add("raw.bin", "other", new Blob([new Uint8Array(2048)]), 200);
	add("backup.zip", "archive", new Blob([new Uint8Array(4096)]), 300);
	for (const [dir, files] of Object.entries({ recordings: ["take-1.wav", "take-2.wav", "take-3.wav"], scans: ["page-1.png", "page-2.png"], transcripts: [] as string[] })) {
		for (const f of files) add(`${dir}/${f}`, f.endsWith(".wav") ? "audio" : "image", f.endsWith(".wav") ? wav(4, 262) : statue, 120);
	}
}
const ready = seed();

function list(path: string): DirListing {
	const prefix = path ? `${path}/` : "";
	const entries = [...fs.values()]
		.map((n) => n.entry)
		.filter((e) => e.path.startsWith(prefix) && !e.path.slice(prefix.length).includes("/"))
		.map((e): DirEntry => (e.kind === "folder" ? { ...e, children: [...fs.keys()].filter((p) => p.startsWith(`${e.path}/`)).length } : e));
	return { path, entries, truncated: false };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- preview file operations (never overwrite, suffix on conflict) ----
const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const baseOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const freeName = (dir: string, name: string) => uniqueName(name, (c) => fs.has(join(dir, c)));
const ok = <T,>(value: T) => ({ ok: true as const, value });
const fail = (error: string) => ({ ok: false as const, error });
const treeOf = (path: string) => [...fs.keys()].filter((k) => k === path || k.startsWith(`${path}/`));

function relocate(from: string, to: string) {
	for (const key of treeOf(from)) {
		const node = fs.get(key)!;
		const next = to + key.slice(from.length);
		fs.delete(key);
		fs.set(next, { entry: { ...node.entry, path: next, name: baseOf(next) } });
		const url = getMockUrl(key);
		if (url) registerMockUrl(next, url);
	}
}
function clone(from: string, to: string) {
	for (const key of treeOf(from)) {
		const node = fs.get(key)!;
		const next = to + key.slice(from.length);
		fs.set(next, { entry: { ...node.entry, path: next, name: baseOf(next), mtimeMs: Date.now() } });
		const url = getMockUrl(key);
		if (url) registerMockUrl(next, url);
	}
}
const isDir = (p: string) => p === "" || fs.get(p)?.entry.kind === "folder";

export function createMockApi() {
	const skills = new Map<string, SkillDetail>();
	const skillRoot = "/home/dev/.local/share/dev.vulcanus.ui/skills";
	const addSkill = ({ name, description, instructions }: NewSkill): SkillDetail => {
		if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) throw new Error("Use a lowercase skill name with letters, digits, and single hyphens.");
		if (!description.trim() || new TextEncoder().encode(description).length > 1024) throw new Error("Add a description of up to 1024 bytes.");
		if (!instructions.trim()) throw new Error("Add instructions describing what this skill should do.");
		if (skills.has(name)) throw new Error(`A skill named ‘${name}’ already exists. Choose a different name.`);
		const detail: SkillDetail = {
			skill: { id: name, name, description, path: `${skillRoot}/${name}`, available: true, enabled: settings.skillEnabled[name] !== false },
			content: `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${instructions}\n`,
			files: ["SKILL.md"],
		};
		skills.set(name, detail);
		return detail;
	};
	// Browser-only UI fixtures: ?sandbox=ready|missing-helpers|error|unsupported.
	// Default starts unprepared; the explicit action simulates a download, never runs one.
	const sandboxFixture = new URLSearchParams(window.location.search).get("sandbox");
	let sandboxReady = sandboxFixture === "ready";
	let prepareAttempts = 0;
	let prepareAbort: AbortController | undefined;
	const sandboxStatus = (): SandboxStatus => {
		if (sandboxFixture === "unsupported") return { supported: false, ready: false, reason: "Browser preview fixture: unsupported operating system." };
		return {
			supported: true,
			ready: sandboxReady,
			reason: sandboxFixture === "missing-helpers" ? "Browser preview fixture: pasta was not found. Install the distribution’s passt package, then refresh status." : sandboxReady ? "Browser preview fixture only. No native sandbox is running." : "Browser preview fixture: the private Python environment has not been prepared.",
			python: sandboxReady ? { version: "3.13.17", numpy: "2.5.4", pandas: "3.1.1" } : undefined,
			profileRoot: "/home/dev/.local/share/vulcanus/sandbox/profiles",
			loginCommands: {
				claude: "vulcanus-ui sandbox claude auth login",
				codex: "vulcanus-ui sandbox codex login --device-auth",
				opencode: "vulcanus-ui sandbox opencode auth login",
			},
		};
	};
	return {
		fsCreateFolder: async ({ parent, name }: { parent: string; name: string }) => {
			const bad = nameProblem(name);
			if (bad) return fail(bad);
			const path = join(parent, freeName(parent, name));
			add(path, "folder", null, 0);
			return ok(path);
		},
		fsCreateFile: async ({ parent, name }: { parent: string; name: string }) => {
			const bad = nameProblem(name);
			if (bad) return fail(bad);
			const path = join(parent, freeName(parent, name));
			add(path, "text", text(""), 0);
			return ok(path);
		},
		fsRename: async ({ path, name }: { path: string; name: string }) => {
			const bad = nameProblem(name);
			if (bad) return fail(bad);
			const target = join(parentOf(path), name);
			if (target !== path && fs.has(target)) return fail(`“${name}” already exists in this folder.`);
			relocate(path, target);
			return ok(target);
		},
		fsMove: async ({ paths, dest }: { paths: string[]; dest: string }) => {
			if (!isDir(dest)) return fail("That folder no longer exists.");
			const out: string[] = [];
			for (const p of paths) {
				if (dest === p || dest.startsWith(`${p}/`)) return fail(`Can't move “${baseOf(p)}” into itself.`);
				if (parentOf(p) === dest) {
					out.push(p);
					continue;
				}
				const target = join(dest, freeName(dest, baseOf(p)));
				relocate(p, target);
				out.push(target);
			}
			return ok(out);
		},
		fsCopy: async ({ paths, dest }: { paths: string[]; dest: string }) => {
			const out: string[] = [];
			for (const p of paths) {
				const target = join(dest, freeName(dest, baseOf(p)));
				clone(p, target);
				out.push(target);
			}
			return ok(out);
		},
		fsTrash: async ({ paths }: { paths: string[] }) => {
			for (const p of paths) for (const key of treeOf(p)) fs.delete(key);
			return ok(null);
		},
		fsCompress: async ({ paths, name }: { paths: string[]; name: string }) => {
			const parent = parentOf(paths[0]!);
			if (paths.some((p) => parentOf(p) !== parent)) return fail("Select items from a single folder to compress them together.");
			const path = join(parent, freeName(parent, name.toLowerCase().endsWith(".zip") ? name : `${name}.zip`));
			add(path, "archive", new Blob([new Uint8Array(1024)]), 0);
			return ok(path);
		},
		fsExtract: async ({ path }: { path: string }) => {
			const { stem } = splitName(baseOf(path));
			const dest = join(parentOf(path), freeName(parentOf(path), stem));
			add(dest, "folder", null, 0);
			add(join(dest, "extracted.txt"), "text", text("extracted"), 0);
			return ok(dest);
		},
		fsReveal: async () => ({ ok: true }),
		capabilities: async () => ({ media: true }),
		getSettings: async () => settings,
		saveSettings: async (patch: Partial<AppSettings>) => (settings = { ...settings, ...patch }),
		sandboxStatus: async () => {
			await sleep(250);
			return sandboxStatus();
		},
		cancelSandboxPrepare: async () => {
			const running = prepareAbort !== undefined;
			prepareAbort?.abort();
			return running;
		},
		prepareSandbox: async () => {
			const abort = new AbortController();
			prepareAbort = abort;
			try {
				await new Promise<void>((resolve, reject) => {
					const timer = setTimeout(resolve, 2400);
					abort.signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("Sandbox preparation cancelled")); });
				});
			} finally {
				prepareAbort = undefined;
			}
			prepareAttempts++;
			if (sandboxFixture === "error" && prepareAttempts === 1) throw new Error("Browser preview fixture: package download interrupted.");
			if (sandboxFixture !== "missing-helpers" && sandboxFixture !== "unsupported") sandboxReady = true;
			return sandboxStatus();
		},
		listCapabilities: async () => [
			{ id: "vulcanus", name: "Vulcanus", description: "Local audio, image and text models: transcription, speakers, speech cleanup, photo analysis, redaction and more.", available: true, enabled: settings.capabilityEnabled.vulcanus !== false, settings: [{ key: "DESERT_ANT_API_KEY", label: "Desert Ant Labs API key", help: "The models are Desert Ant Labs'. Free below 100,000 monthly devices; get a key at platform.desertant.com. Without one they run in development mode.", secret: true }] },
			{ id: "memory", name: "Memory", description: "Remember information across conversations.", available: true, enabled: settings.capabilityEnabled.memory !== false },
		],
		listSkills: async () => ({ roots: [skillRoot, "/home/dev/vulcanus/skills"], skills: [...skills.values()].map((item) => ({ ...item.skill, enabled: settings.skillEnabled[item.skill.id] !== false })) }),
		readSkill: async ({ id }: { id: string }) => {
			const detail = skills.get(id);
			if (!detail) throw new Error("Skill not found. Refresh the list and try again.");
			return { ...detail, skill: { ...detail.skill, enabled: settings.skillEnabled[id] !== false } };
		},
		createSkill: async (draft: NewSkill) => ({ id: addSkill(draft).skill.id }),
		importSkill: async () => {
			// Browser fixture only: simulate selecting a complete local folder.
			const detail = addSkill({ name: "imported-notes", description: "Browser preview: organize notes into a report.", instructions: "Read the notes and group them by topic. Use references/template.md for the report format." });
			detail.files.push("references/template.md");
			return { id: detail.skill.id };
		},
		listHarnesses: async () => [
			{ id: "claude", name: "Claude Code", installed: true, version: "2.1.319" },
			{ id: "codex", name: "Codex", installed: true, version: "0.167.0" },
			{ id: "opencode", name: "OpenCode", installed: true, version: "2.2.5" },
		],
		mcpStatus: async () => ({ available: true }),
		listModels: async ({ harness }: { harness: string }) => {
			await sleep(350);
			return { harness, models: MODELS[harness] ?? [] };
		},
		fileServer: async () => ({ base: "mock:" }),
		listDir: async ({ path }: { path: string }) => (await ready, list(path)),
		watchDir: async () => ({ ok: true as const }),
		openPath: async ({ path }: { path: string }) => (console.info("[mock] openPath", path), { ok: true }),
		pickFolder: async () => ({ path: ROOT }),
		listChats: async () => [...chats.values()].map(({ chat }) => chat).sort((a, b) => b.updatedAt - a.updatedAt),
		loadChat: async ({ chatId }: { chatId: string }) => chats.get(chatId) ?? null,
		saveMessages: async ({ chatId, messages }: { chatId: string; messages: ChatMessage[] }) => {
			const saved = chats.get(chatId);
			if (saved) saved.messages = messages;
			return { ok: Boolean(saved) };
		},
		deleteChat: async ({ chatId }: { chatId: string }) => (chats.delete(chatId), { ok: true as const }),
		cancelRun: async () => ({ ok: true as const }),
		startRun: async ({ runId, chatId, harness, cwd, prompt, model, effort }: RunRequest) => {
			const now = Date.now();
			const existing = chats.get(chatId);
			chats.set(chatId, {
				chat: { id: chatId, title: existing?.chat.title ?? (prompt.split("\n")[0] || "Untitled chat"), harness, cwd, model, effort, createdAt: existing?.chat.createdAt ?? now, updatedAt: now },
				messages: existing?.messages ?? [],
			});
			void (async () => {
				const send = (event: Parameters<typeof emit.chatEvent>[1]) => emit.chatEvent(runId, event);
				send({ type: "session", sessionId: "mock-session" });
				await sleep(300);
				send({ type: "reasoning-delta", id: "r1", delta: "The recordings folder has two interviews. I should find the transcription tool first, then write the transcript next to the audio." });
				await sleep(700);
				send({ type: "tool-call", id: "t1", name: "mcp__vulcanus__search_tools", input: { query: "transcribe audio" } });
				await sleep(900);
				send({ type: "tool-result", id: "t1", output: "- vulcanus__transcribe_audio: Transcribe speech in an audio or video file (25 European languages)" });
				await sleep(400);
				for (const chunk of ["I found the transcription tool and ", "ran it on **interview-01.wav**. ", "The transcript is saved as `transcript-interview-01.txt`."]) {
					send({ type: "text-delta", id: "m1", delta: chunk });
					await sleep(140);
				}
				add("transcript-interview-01.txt", "text", text("[00:00] Welcome to the forge.\n[00:04] Thanks for having me.\n[00:09] Let's talk about bronze.\n"), 0);
				emit.dirChanged("");
				await sleep(500);
				add("summary-notes.md", "text", text("# Summary\n\nTwo speakers, twelve minutes.\n"), 0);
				emit.dirChanged("");
				send({ type: "finish" });
			})();
			return { ok: true as const };
		},
	};
}
