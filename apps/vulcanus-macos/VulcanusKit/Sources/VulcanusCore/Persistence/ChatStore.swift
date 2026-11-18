import Foundation
import GRDB

/// Saved chats, turns and transcripts. The SQLite schema (user_version 1) is the Tauri app's,
/// so databases can move between the two apps.
public final class ChatStore: Sendable {
    private let db: DatabaseQueue

    /// The session state of a chat when a turn begins.
    public struct Session: Sendable, Hashable {
        public var sessionID: String?
        public var mcpFingerprint: String?

        public init(sessionID: String? = nil, mcpFingerprint: String? = nil) {
            self.sessionID = sessionID
            self.mcpFingerprint = mcpFingerprint
        }
    }

    public enum Outcome: String, Sendable {
        case finished, error, cancelled
    }

    /// Opens (and if needed creates) the database at `url`; `nil` opens a private in-memory one.
    public init(url: URL?) throws {
        var config = Configuration()
        config.busyMode = .timeout(5)
        config.foreignKeysEnabled = true
        if let url {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            config.prepareDatabase { db in
                try db.execute(sql: "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")
            }
            db = try DatabaseQueue(path: url.path, configuration: config)
        } else {
            db = try DatabaseQueue(configuration: config)
        }
        try db.write { db in
            let version = try Int.fetchOne(db, sql: "PRAGMA user_version") ?? 0
            if version > 1 {
                throw VulcanusError("Chat database version \(version) is newer than this app supports.")
            }
            if version == 0 {
                try db.execute(
                    sql: """
                        CREATE TABLE chats(id TEXT PRIMARY KEY,title TEXT NOT NULL,harness TEXT NOT NULL,cwd TEXT NOT NULL,model TEXT,effort TEXT,session_id TEXT,mcp_fingerprint TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
                        CREATE INDEX chats_by_update ON chats(updated_at DESC);
                        CREATE TABLE turns(id TEXT PRIMARY KEY,chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,harness TEXT NOT NULL,model TEXT,effort TEXT,started_at INTEGER NOT NULL,finished_at INTEGER,outcome TEXT CHECK(outcome IN ('finished','error','cancelled')),error TEXT);
                        CREATE INDEX turns_by_chat ON turns(chat_id,started_at);
                        CREATE TABLE messages(chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,id TEXT NOT NULL,position INTEGER NOT NULL,role TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(chat_id,id));
                        CREATE INDEX messages_in_order ON messages(chat_id,position);
                        PRAGMA user_version=1;
                        """)
            }
        }
    }

    private static let columns = "id,title,harness,cwd,model,effort,created_at,updated_at"

    private static func summary(_ row: Row) -> ChatSummary? {
        // A chat recorded by a harness this build does not know is skipped rather than fatal.
        guard let harness = HarnessID(rawValue: row["harness"]) else { return nil }
        return ChatSummary(
            id: row["id"], title: row["title"], harness: harness, cwd: row["cwd"], model: row["model"],
            effort: row["effort"], createdAt: row["created_at"], updatedAt: row["updated_at"])
    }

    /// Every saved chat, most recently active first.
    public func list() throws -> [ChatSummary] {
        try db.read { db in
            try Row.fetchAll(db, sql: "SELECT \(Self.columns) FROM chats ORDER BY updated_at DESC").compactMap(Self.summary)
        }
    }

    /// A saved chat with its transcript; `nil` if it was deleted.
    public func load(_ id: String) throws -> SavedChat? {
        try db.read { db in
            guard let row = try Row.fetchOne(db, sql: "SELECT \(Self.columns) FROM chats WHERE id=?", arguments: [id]),
                let chat = Self.summary(row)
            else { return nil }
            let data = try String.fetchAll(db, sql: "SELECT data FROM messages WHERE chat_id=? ORDER BY position", arguments: [id])
            let messages = try data.map { try ChatMessage(json: JSONValue.parse($0)) }
            return SavedChat(chat: chat, messages: messages)
        }
    }

    /// Replaces a chat's transcript. Returns `false` if the chat was never recorded.
    @discardableResult
    public func saveMessages(_ id: String, _ messages: [ChatMessage]) throws -> Bool {
        try db.write { db in
            guard try Bool.fetchOne(db, sql: "SELECT EXISTS(SELECT 1 FROM chats WHERE id=?)", arguments: [id]) == true else {
                return false
            }
            try db.execute(sql: "DELETE FROM messages WHERE chat_id=?", arguments: [id])
            for (position, message) in messages.enumerated() {
                try db.execute(
                    sql: "INSERT INTO messages(chat_id,id,position,role,data) VALUES(?,?,?,?,?)",
                    arguments: [id, message.id, position, message.role.rawValue, message.json.jsonString])
            }
            return true
        }
    }

    public func delete(_ id: String) throws {
        try db.write { db in try db.execute(sql: "DELETE FROM chats WHERE id=?", arguments: [id]) }
    }

    /// Records the turn and returns the chat's session, which is dropped when the folder or harness changed.
    public func beginTurn(_ request: RunRequest) throws -> Session {
        let first = request.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(separator: "\n", omittingEmptySubsequences: false).first.map {
                $0.trimmingCharacters(in: .whitespaces)
            } ?? ""
        let title: String
        if first.isEmpty {
            title = "Untitled chat"
        } else if first.count > 80 {
            title = String(first.prefix(79)).trimmingCharacters(in: .whitespaces) + "…"
        } else {
            title = first
        }
        let at = Self.now()
        return try db.write { db in
            try db.execute(
                sql: """
                    INSERT INTO chats(id,title,harness,cwd,model,effort,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?7)
                    ON CONFLICT(id) DO UPDATE SET harness=excluded.harness,cwd=excluded.cwd,model=excluded.model,effort=excluded.effort,updated_at=excluded.updated_at,
                    session_id=CASE WHEN chats.harness<>excluded.harness OR chats.cwd<>excluded.cwd THEN NULL ELSE chats.session_id END,
                    mcp_fingerprint=CASE WHEN chats.harness<>excluded.harness OR chats.cwd<>excluded.cwd THEN NULL ELSE chats.mcp_fingerprint END
                    """,
                arguments: [request.chatID, title, request.harness.rawValue, request.cwd, request.model, request.effort, at])
            try db.execute(
                sql: "INSERT INTO turns(id,chat_id,harness,model,effort,started_at) VALUES(?,?,?,?,?,?)",
                arguments: [request.runID, request.chatID, request.harness.rawValue, request.model, request.effort, at])
            let row = try Row.fetchOne(db, sql: "SELECT session_id,mcp_fingerprint FROM chats WHERE id=?", arguments: [request.chatID])
            return Session(sessionID: row?["session_id"], mcpFingerprint: row?["mcp_fingerprint"])
        }
    }

    /// Sets the session id. `nil` clears it.
    public func update(sessionID: String?, chat: String) throws {
        try db.write { db in
            try db.execute(sql: "UPDATE chats SET session_id=? WHERE id=?", arguments: [sessionID, chat])
        }
    }

    public func update(mcpFingerprint: String?, chat: String) throws {
        try db.write { db in
            try db.execute(sql: "UPDATE chats SET mcp_fingerprint=? WHERE id=?", arguments: [mcpFingerprint, chat])
        }
    }

    public func endTurn(_ run: String, outcome: Outcome, failure: String?) throws {
        try db.write { db in
            try db.execute(
                sql: "UPDATE turns SET finished_at=?,outcome=?,error=? WHERE id=? AND outcome IS NULL",
                arguments: [Self.now(), outcome.rawValue, failure, run])
        }
    }

    func countTurns() throws -> Int {
        try db.read { db in try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM turns") ?? 0 }
    }

    static func now() -> Int64 { Int64((Date().timeIntervalSince1970 * 1000).rounded()) }
}
