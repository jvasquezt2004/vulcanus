import { Database } from "bun:sqlite";

/**
 * Schema versions, applied in order. `PRAGMA user_version` records how many have run, so
 * each migration runs exactly once per database. Never edit a shipped migration: add one.
 */
const MIGRATIONS = [
	/* 1: chats, their turns and their messages */ `
	CREATE TABLE chats (
		id              TEXT PRIMARY KEY,
		title           TEXT NOT NULL,
		harness         TEXT NOT NULL,
		cwd             TEXT NOT NULL,
		model           TEXT,
		effort          TEXT,
		-- The harness' own session (Claude, OpenCode) or thread (Codex) id, to resume it.
		session_id      TEXT,
		-- The MCP selection the harness session started with (see restartOnMcpChange).
		mcp_fingerprint TEXT,
		created_at      INTEGER NOT NULL,
		updated_at      INTEGER NOT NULL
	);
	CREATE INDEX chats_by_update ON chats (updated_at DESC);

	-- One row per submitted turn: which model actually ran it, and how it ended.
	CREATE TABLE turns (
		id          TEXT PRIMARY KEY,
		chat_id     TEXT NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
		harness     TEXT NOT NULL,
		model       TEXT,
		effort      TEXT,
		started_at  INTEGER NOT NULL,
		finished_at INTEGER,
		outcome     TEXT CHECK (outcome IN ('finished', 'error', 'cancelled')),
		error       TEXT
	);
	CREATE INDEX turns_by_chat ON turns (chat_id, started_at);

	-- The transcript as the webview renders it: one AI SDK UIMessage (JSON) per row.
	CREATE TABLE messages (
		chat_id  TEXT NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
		id       TEXT NOT NULL,
		position INTEGER NOT NULL,
		role     TEXT NOT NULL,
		data     TEXT NOT NULL,
		PRIMARY KEY (chat_id, id)
	);
	CREATE INDEX messages_in_order ON messages (chat_id, position);
	`,
];

/** Opens (creating if needed) and migrates the app database. `:memory:` is for tests. */
export function openDatabase(path = ":memory:"): Database {
	const db = new Database(path, { create: true, strict: true });
	db.run("PRAGMA journal_mode = WAL");
	db.run("PRAGMA synchronous = NORMAL");
	db.run("PRAGMA foreign_keys = ON");
	migrate(db);
	return db;
}

function migrate(db: Database) {
	const { user_version: applied } = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!;
	for (let version = applied; version < MIGRATIONS.length; version++) {
		db.transaction(() => {
			db.run(MIGRATIONS[version]!);
			db.run(`PRAGMA user_version = ${version + 1}`);
		})();
	}
}
