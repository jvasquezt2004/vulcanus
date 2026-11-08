use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

pub struct Store {
    db: Mutex<Connection>,
}
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
fn field<'a>(v: &'a Value, key: &str) -> rusqlite::Result<&'a str> {
    v[key]
        .as_str()
        .ok_or_else(|| rusqlite::Error::InvalidParameterName(key.into()))
}
fn summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let mut value = json!({"id":row.get::<_,String>(0)?,"title":row.get::<_,String>(1)?,"harness":row.get::<_,String>(2)?,"cwd":row.get::<_,String>(3)?,"createdAt":row.get::<_,i64>(6)?,"updatedAt":row.get::<_,i64>(7)?});
    if let Some(model) = row.get::<_, Option<String>>(4)? {
        value["model"] = json!(model);
    }
    if let Some(effort) = row.get::<_, Option<String>>(5)? {
        value["effort"] = json!(effort);
    }
    Ok(value)
}
const COLUMNS: &str = "id,title,harness,cwd,model,effort,created_at,updated_at";

impl Store {
    pub fn open(path: &Path) -> Result<Self, String> {
        let mut db = Connection::open(path).map_err(error)?;
        db.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(error)?;
        db.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;",
        )
        .map_err(error)?;
        let version: i64 = db
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(error)?;
        if version > 1 {
            return Err(format!(
                "Chat database version {version} is newer than this app supports."
            ));
        }
        if version == 0 {
            let tx = db.transaction().map_err(error)?;
            tx.execute_batch("CREATE TABLE chats(id TEXT PRIMARY KEY,title TEXT NOT NULL,harness TEXT NOT NULL,cwd TEXT NOT NULL,model TEXT,effort TEXT,session_id TEXT,mcp_fingerprint TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
                CREATE INDEX chats_by_update ON chats(updated_at DESC);
                CREATE TABLE turns(id TEXT PRIMARY KEY,chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,harness TEXT NOT NULL,model TEXT,effort TEXT,started_at INTEGER NOT NULL,finished_at INTEGER,outcome TEXT CHECK(outcome IN ('finished','error','cancelled')),error TEXT);
                CREATE INDEX turns_by_chat ON turns(chat_id,started_at);
                CREATE TABLE messages(chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,id TEXT NOT NULL,position INTEGER NOT NULL,role TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(chat_id,id));
                CREATE INDEX messages_in_order ON messages(chat_id,position); PRAGMA user_version=1;").map_err(error)?;
            tx.commit().map_err(error)?;
        }
        Ok(Self { db: Mutex::new(db) })
    }
    pub fn list(&self) -> Result<Value, String> {
        let db = self.db.lock().map_err(error)?;
        let mut query = db
            .prepare(&format!(
                "SELECT {COLUMNS} FROM chats ORDER BY updated_at DESC"
            ))
            .map_err(error)?;
        let rows = query
            .query_map([], summary)
            .map_err(error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(error)?;
        Ok(json!(rows))
    }
    pub fn load(&self, id: &str) -> Result<Value, String> {
        let db = self.db.lock().map_err(error)?;
        let chat = db
            .query_row(
                &format!("SELECT {COLUMNS} FROM chats WHERE id=?1"),
                [id],
                summary,
            )
            .optional()
            .map_err(error)?;
        let Some(chat) = chat else {
            return Ok(Value::Null);
        };
        let mut stmt = db
            .prepare("SELECT data FROM messages WHERE chat_id=?1 ORDER BY position")
            .map_err(error)?;
        let data = stmt
            .query_map([id], |r| r.get::<_, String>(0))
            .map_err(error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(error)?;
        let messages = data
            .iter()
            .map(|s| serde_json::from_str::<Value>(s).map_err(error))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(json!({"chat":chat,"messages":messages}))
    }
    pub fn save_messages(&self, id: &str, messages: &[Value]) -> Result<bool, String> {
        let mut db = self.db.lock().map_err(error)?;
        let tx = db.transaction().map_err(error)?;
        if !tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM chats WHERE id=?1)",
                [id],
                |r| r.get::<_, bool>(0),
            )
            .map_err(error)?
        {
            return Ok(false);
        }
        tx.execute("DELETE FROM messages WHERE chat_id=?1", [id])
            .map_err(error)?;
        for (position, message) in messages.iter().enumerate() {
            tx.execute(
                "INSERT INTO messages(chat_id,id,position,role,data) VALUES(?1,?2,?3,?4,?5)",
                params![
                    id,
                    field(message, "id").map_err(error)?,
                    position as i64,
                    field(message, "role").map_err(error)?,
                    message.to_string()
                ],
            )
            .map_err(error)?;
        }
        tx.commit().map_err(error)?;
        Ok(true)
    }
    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.db
            .lock()
            .map_err(error)?
            .execute("DELETE FROM chats WHERE id=?1", [id])
            .map_err(error)?;
        Ok(())
    }
    pub fn begin_turn(&self, req: &Value) -> Result<Value, String> {
        let mut db = self.db.lock().map_err(error)?;
        let tx = db.transaction().map_err(error)?;
        let chat = field(req, "chatId").map_err(error)?;
        let harness = field(req, "harness").map_err(error)?;
        let cwd = field(req, "cwd").map_err(error)?;
        let prompt = field(req, "prompt").map_err(error)?;
        let first = prompt.trim().lines().next().unwrap_or("").trim();
        let title = if first.is_empty() {
            "Untitled chat".to_string()
        } else if first.chars().count() > 80 {
            format!("{}…", first.chars().take(79).collect::<String>().trim_end())
        } else {
            first.into()
        };
        let at = now();
        tx.execute("INSERT INTO chats(id,title,harness,cwd,model,effort,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?7)
            ON CONFLICT(id) DO UPDATE SET harness=excluded.harness,cwd=excluded.cwd,model=excluded.model,effort=excluded.effort,updated_at=excluded.updated_at,
            session_id=CASE WHEN chats.harness<>excluded.harness OR chats.cwd<>excluded.cwd THEN NULL ELSE chats.session_id END,
            mcp_fingerprint=CASE WHEN chats.harness<>excluded.harness OR chats.cwd<>excluded.cwd THEN NULL ELSE chats.mcp_fingerprint END", params![chat,title,harness,cwd,req["model"].as_str(),req["effort"].as_str(),at]).map_err(error)?;
        tx.execute("INSERT INTO turns(id,chat_id,harness,model,effort,started_at) VALUES(?1,?2,?3,?4,?5,?6)", params![field(req,"runId").map_err(error)?,chat,harness,req["model"].as_str(),req["effort"].as_str(),at]).map_err(error)?;
        let session = tx
            .query_row(
                "SELECT session_id,mcp_fingerprint FROM chats WHERE id=?1",
                [chat],
                |r| {
                    let mut v = json!({});
                    if let Some(id) = r.get::<_, Option<String>>(0)? {
                        v["sessionId"] = json!(id);
                    }
                    if let Some(fp) = r.get::<_, Option<String>>(1)? {
                        v["mcpFingerprint"] = json!(fp);
                    }
                    Ok(v)
                },
            )
            .map_err(error)?;
        tx.commit().map_err(error)?;
        Ok(session)
    }
    pub fn update_session(&self, chat: &str, patch: &Value) -> Result<(), String> {
        let db = self.db.lock().map_err(error)?;
        if let Some(value) = patch.get("sessionId") {
            db.execute(
                "UPDATE chats SET session_id=?1 WHERE id=?2",
                params![value.as_str(), chat],
            )
            .map_err(error)?;
        }
        if let Some(value) = patch.get("mcpFingerprint") {
            db.execute(
                "UPDATE chats SET mcp_fingerprint=?1 WHERE id=?2",
                params![value.as_str(), chat],
            )
            .map_err(error)?;
        }
        Ok(())
    }
    pub fn end_turn(&self, run: &str, outcome: &str, failure: Option<&str>) -> Result<(), String> {
        self.db.lock().map_err(error)?.execute("UPDATE turns SET finished_at=?1,outcome=?2,error=?3 WHERE id=?4 AND outcome IS NULL",params![now(),outcome,failure,run]).map_err(error)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(run: &str) -> Value {
        json!({"runId":run,"chatId":"chat","harness":"claude","cwd":"/tmp","prompt":"Hello"})
    }
    #[test]
    fn session_is_preserved_until_folder_or_harness_changes() {
        let db = Store::open(Path::new(":memory:")).unwrap();
        db.begin_turn(&request("a")).unwrap();
        db.update_session(
            "chat",
            &json!({"sessionId":"session","mcpFingerprint":"fp"}),
        )
        .unwrap();
        assert_eq!(
            db.begin_turn(&request("b")).unwrap()["sessionId"],
            "session"
        );
        let mut changed = request("c");
        changed["harness"] = json!("codex");
        assert_eq!(db.begin_turn(&changed).unwrap(), json!({}));
    }
    #[test]
    fn rejected_transcript_replacement_is_atomic_and_delete_cascades() {
        let db = Store::open(Path::new(":memory:")).unwrap();
        db.begin_turn(&request("a")).unwrap();
        let valid = json!({"id":"msg","role":"user","parts":[{"type":"text","text":"original"}]});
        assert!(db.save_messages("chat", &[valid.clone()]).unwrap());
        assert!(db
            .save_messages("chat", &[valid.clone(), valid.clone()])
            .is_err());
        assert_eq!(db.load("chat").unwrap()["messages"], json!([valid]));
        db.delete("chat").unwrap();
        assert_eq!(db.load("chat").unwrap(), Value::Null);
        assert_eq!(
            db.db
                .lock()
                .unwrap()
                .query_row("SELECT COUNT(*) FROM turns", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
}
