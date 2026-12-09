use rusqlite::{backup::Backup, Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn sanitize(raw: &Value) -> Value {
    let harness = raw["harness"]
        .as_str()
        .filter(|h| matches!(*h, "claude" | "codex" | "opencode"))
        .unwrap_or("claude");
    let flags = raw["capabilityEnabled"]
        .as_object()
        .map(|o| {
            o.iter()
                .filter(|(_, v)| v.is_boolean())
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect::<serde_json::Map<_, _>>()
        })
        .unwrap_or_default();
    let skills = raw["skillEnabled"].as_object().map(|o| {
        o.iter().filter(|(_, v)| v.is_boolean()).map(|(k, v)| (k.clone(), v.clone())).collect::<serde_json::Map<_, _>>()
    }).unwrap_or_default();
    // Per-capability environment values (an API key, ...): {id: {ENV_KEY: "value"}}, strings only.
    let capability_env = raw["capabilityEnv"].as_object().map(|o| {
        o.iter().filter_map(|(id, values)| {
            let values = values.as_object()?.iter()
                .filter(|(k, v)| v.is_string() && !k.is_empty() && k.bytes().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_'))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect::<serde_json::Map<_, _>>();
            (!values.is_empty()).then(|| (id.clone(), Value::Object(values)))
        }).collect::<serde_json::Map<_, _>>()
    }).unwrap_or_default();
    json!({"harness":harness,"cwd":raw["cwd"].as_str(),"selections":raw["selections"].as_object().cloned().unwrap_or_default(),"capabilityEnabled":flags,"capabilityEnv":capability_env,"skillEnabled":skills})
}

pub struct Settings {
    file: PathBuf,
    gate: Mutex<()>,
}
impl Settings {
    pub fn new(data: &Path) -> Self {
        Self {
            file: data.join("settings.json"),
            gate: Mutex::new(()),
        }
    }
    pub fn data_dir(&self) -> &Path {
        self.file
            .parent()
            .expect("Settings must have a data directory")
    }
    fn read(&self) -> Result<Value, String> {
        match fs::read(&self.file) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(value) => Ok(sanitize(&value)),
                Err(error) => {
                    eprintln!("Invalid settings JSON; using defaults: {error}");
                    Ok(sanitize(&Value::Null))
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(sanitize(&Value::Null)),
            Err(e) => Err(error(e)),
        }
    }
    pub fn load(&self) -> Result<Value, String> {
        let _guard = self.gate.lock().map_err(error)?;
        self.read()
    }
    pub fn save(&self, patch: &Value) -> Result<Value, String> {
        let _guard = self.gate.lock().map_err(error)?;
        let mut next = self.read()?;
        let obj = patch
            .as_object()
            .ok_or("Settings patch must be an object")?;
        for (k, v) in obj {
            next[k] = v.clone();
        }
        let next = sanitize(&next);
        atomic_json(&self.file, &next)?;
        Ok(next)
    }
}
fn atomic_json(path: &Path, value: &Value) -> Result<(), String> {
    use std::io::Write;
    let parent = path.parent().ok_or("Missing data directory")?;
    fs::create_dir_all(parent).map_err(error)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(error)?;
    temp.write_all(&serde_json::to_vec_pretty(value).map_err(error)?)
        .map_err(error)?;
    temp.as_file().sync_all().map_err(error)?;
    temp.persist(path).map_err(error)?;
    Ok(())
}

/// Snapshot the legacy database with SQLite's backup API: a raw copy would lose live WAL data.
/// Import only on first launch; each app then owns its own data and sessions.
pub fn import_legacy(data: &Path, legacy_root: &Path) -> Result<(), String> {
    fs::create_dir_all(data).map_err(error)?;
    let marker = data.join("legacy-import.json");
    if marker.exists() {
        return Ok(());
    }
    let mut candidates = vec![legacy_root.to_path_buf()];
    if let Ok(entries) = fs::read_dir(legacy_root) {
        candidates.extend(
            entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|p| p.is_dir()),
        );
    }
    candidates.retain(|p| p.join("vulcanus.db").is_file() || p.join("settings.json").is_file());
    candidates.sort_by_key(|p| {
        ["vulcanus.db", "vulcanus.db-wal", "settings.json"]
            .iter()
            .filter_map(|f| fs::metadata(p.join(f)).ok()?.modified().ok())
            .max()
    });
    let Some(source) = candidates.pop() else {
        return Ok(());
    };
    let destination = data.join("vulcanus.db");
    if !destination.exists() && source.join("vulcanus.db").is_file() {
        let original = Connection::open_with_flags(
            source.join("vulcanus.db"),
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(error)?;
        original
            .busy_timeout(Duration::from_secs(5))
            .map_err(error)?;
        let snapshot = tempfile::NamedTempFile::new_in(data).map_err(error)?;
        {
            let mut target = Connection::open(snapshot.path()).map_err(error)?;
            let backup = Backup::new(&original, &mut target).map_err(error)?;
            backup
                .run_to_completion(100, Duration::from_millis(10), None)
                .map_err(error)?;
        }
        snapshot.persist_noclobber(&destination).map_err(error)?;
    }
    let settings = data.join("settings.json");
    if !settings.exists() && source.join("settings.json").is_file() {
        if let Some(raw) = optional_legacy_json(&source.join("settings.json")) {
            atomic_json(&settings, &sanitize(&raw))?;
        }
    }
    if let Ok(entries) = fs::read_dir(source.join("capabilities")) {
        let destination = data.join("capabilities");
        fs::create_dir_all(&destination).map_err(error)?;
        for entry in entries {
            let entry = entry.map_err(error)?;
            if entry.file_type().map_err(error)?.is_file()
                && entry.path().extension().is_some_and(|e| e == "json")
            {
                let target = destination.join(entry.file_name());
                if !target.exists() {
                    if let Some(manifest) = optional_legacy_json(&entry.path()) {
                        atomic_json(&target, &manifest)?;
                    }
                }
            }
        }
    }
    atomic_json(&marker, &json!({"source":source,"imported":true}))
}

fn optional_legacy_json(path: &Path) -> Option<Value> {
    match fs::read(path)
        .map_err(error)
        .and_then(|bytes| serde_json::from_slice(&bytes).map_err(error))
    {
        Ok(value) => Some(value),
        Err(error) => {
            eprintln!("Skipping invalid legacy JSON {}: {error}", path.display());
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn capability_env_keeps_string_values_under_env_style_keys() {
        let temp = tempfile::tempdir().unwrap();
        let settings = Settings::new(temp.path());
        assert_eq!(settings.load().unwrap()["capabilityEnv"], json!({}));
        settings.save(&json!({"capabilityEnv":{
            "vulcanus":{"DESERT_ANT_API_KEY":"dal_1","lower":"x","NUM":3},
            "empty":{"bad key":"y"},
            "notanobject":"z"
        }})).unwrap();
        settings.save(&json!({"harness":"codex"})).unwrap();
        let saved = Settings::new(temp.path()).load().unwrap();
        assert_eq!(saved["capabilityEnv"], json!({"vulcanus":{"DESERT_ANT_API_KEY":"dal_1"}}));
    }
    #[test]
    fn skill_flags_are_sanitized_and_survive_unrelated_settings_changes() {
        let temp = tempfile::tempdir().unwrap();
        let settings = Settings::new(temp.path());
        assert_eq!(settings.load().unwrap()["skillEnabled"], json!({}));
        settings.save(&json!({"skillEnabled":{"report":false,"interviews":true,"invalid":"yes"}})).unwrap();
        settings.save(&json!({"harness":"codex","capabilityEnabled":{"memory":false}})).unwrap();
        let saved = Settings::new(temp.path()).load().unwrap();
        assert_eq!(saved["skillEnabled"], json!({"report":false,"interviews":true}));
        assert_eq!(saved["capabilityEnabled"], json!({"memory":false}));
    }
    #[test]
    fn imports_live_wal_once_without_reusing_legacy_files() {
        let root = tempfile::tempdir().unwrap();
        let legacy = root.path().join("legacy/dev");
        fs::create_dir_all(&legacy).unwrap();
        let db = Connection::open(legacy.join("vulcanus.db")).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE example(value TEXT); INSERT INTO example VALUES('in WAL');").unwrap();
        fs::write(
            legacy.join("settings.json"),
            r#"{"harness":"codex","cwd":"/tmp","capabilityEnabled":{"memory":false}}"#,
        )
        .unwrap();
        let data = root.path().join("new");
        import_legacy(&data, &root.path().join("legacy")).unwrap();
        let imported = Connection::open(data.join("vulcanus.db")).unwrap();
        assert_eq!(
            imported
                .query_row("SELECT value FROM example", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "in WAL"
        );
        Settings::new(&data)
            .save(&json!({"harness":"claude"}))
            .unwrap();
        import_legacy(&data, &root.path().join("legacy")).unwrap();
        assert_eq!(Settings::new(&data).load().unwrap()["harness"], "claude");
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(legacy.join("settings.json")).unwrap())
                .unwrap()["harness"],
            "codex"
        );
    }
    #[test]
    fn invalid_optional_legacy_json_does_not_block_valid_data() {
        let root = tempfile::tempdir().unwrap();
        let legacy = root.path().join("legacy/dev");
        fs::create_dir_all(legacy.join("capabilities")).unwrap();
        fs::write(legacy.join("settings.json"), "{broken").unwrap();
        fs::write(legacy.join("capabilities/broken.json"), "{broken").unwrap();
        fs::write(
            legacy.join("capabilities/valid.json"),
            r#"{"id":"valid","command":"example"}"#,
        )
        .unwrap();
        let data = root.path().join("new");
        import_legacy(&data, &root.path().join("legacy")).unwrap();
        assert_eq!(Settings::new(&data).load().unwrap()["cwd"], Value::Null);
        assert!(data.join("capabilities/valid.json").is_file());
        assert!(!data.join("capabilities/broken.json").exists());
        assert_eq!(
            fs::read_to_string(legacy.join("settings.json")).unwrap(),
            "{broken"
        );
        fs::write(data.join("settings.json"), "{broken").unwrap();
        assert_eq!(Settings::new(&data).load().unwrap()["harness"], "claude");
    }
}
