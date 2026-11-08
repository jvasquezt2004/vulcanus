import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage } from "../../shared/chats";
import type { RunRequest } from "../../shared/harness";
import { ChatStore } from "./chat-store";
import { openDatabase } from "./database";

let clock = 1_000;
const store = () => new ChatStore(openDatabase(), () => clock++);
const turn = (patch: Partial<RunRequest> = {}): RunRequest => ({
	runId: crypto.randomUUID(),
	chatId: "chat-1",
	harness: "claude",
	cwd: "/work",
	prompt: "Summarize the folder\nwith details",
	model: "opus",
	effort: "high",
	...patch,
});
const message = (id: string, role: ChatMessage["role"], text: string): ChatMessage => ({ id, role, parts: [{ type: "text", text }] });

test("the first turn creates the chat; later turns record their own model", () => {
	const chats = store();
	expect(chats.beginTurn(turn())).toEqual({ sessionId: undefined, mcpFingerprint: undefined });
	chats.updateSession("chat-1", { sessionId: "s-1", mcpFingerprint: "fp" });
	expect(chats.beginTurn(turn({ model: "sonnet", effort: undefined }))).toEqual({ sessionId: "s-1", mcpFingerprint: "fp" });

	const [summary] = chats.list();
	expect(summary).toMatchObject({ id: "chat-1", title: "Summarize the folder", harness: "claude", cwd: "/work", model: "sonnet" });
	expect(summary).not.toHaveProperty("effort");
	expect(summary!.updatedAt).toBeGreaterThan(summary!.createdAt);
});

test("moving a chat to another harness or folder drops the harness session", () => {
	const chats = store();
	chats.beginTurn(turn());
	chats.updateSession("chat-1", { sessionId: "s-1", mcpFingerprint: "fp" });
	expect(chats.beginTurn(turn({ cwd: "/elsewhere" }))).toEqual({ sessionId: undefined, mcpFingerprint: undefined });
});

test("turns record how they ended, once", () => {
	const db = openDatabase();
	const chats = new ChatStore(db);
	const req = turn();
	chats.beginTurn(req);
	chats.endTurn(req.runId, "error", "quota");
	chats.endTurn(req.runId, "finished");
	expect(db.query("SELECT model, effort, outcome, error FROM turns").all()).toEqual([{ model: "opus", effort: "high", outcome: "error", error: "quota" }]);
});

test("transcripts round-trip in order and are replaced on save", () => {
	const chats = store();
	expect(chats.saveMessages("chat-1", [message("u1", "user", "hi")])).toBe(false);
	chats.beginTurn(turn());
	chats.saveMessages("chat-1", [message("u1", "user", "hi"), message("a1", "assistant", "hello")]);
	chats.saveMessages("chat-1", [message("u1", "user", "hi"), message("a1", "assistant", "hello"), message("u2", "user", "more")]);
	expect(chats.load("chat-1")?.messages.map((m) => m.id)).toEqual(["u1", "a1", "u2"]);
	expect(chats.load("chat-1")?.messages[1]).toEqual(message("a1", "assistant", "hello"));
	expect(chats.load("missing")).toBeNull();
});

test("deleting a chat removes its turns and messages", () => {
	const db = openDatabase();
	const chats = new ChatStore(db);
	chats.beginTurn(turn());
	chats.saveMessages("chat-1", [message("u1", "user", "hi")]);
	chats.delete("chat-1");
	expect(chats.list()).toEqual([]);
	expect(db.query("SELECT count(*) AS n FROM turns").get()).toEqual({ n: 0 });
	expect(db.query("SELECT count(*) AS n FROM messages").get()).toEqual({ n: 0 });
});

test("chats survive reopening the database file, which is migrated once", () => {
	const path = join(mkdtempSync(join(tmpdir(), "vulcanus-db-")), "vulcanus.db");
	const first = openDatabase(path);
	new ChatStore(first).beginTurn(turn());
	first.close();
	const second = openDatabase(path);
	expect(new ChatStore(second).list().map((chat) => chat.id)).toEqual(["chat-1"]);
	expect(second.query("PRAGMA user_version").get()).toEqual({ user_version: 1 });
	second.close();
});
