//! App-owned skill catalog. Sources are never installed into a host harness or workspace.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, Weak},
};

const MAX_FILES: usize = 2048;
const MAX_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Serialize)]
pub struct Skill {
    id: String,
    name: String,
    description: String,
    path: PathBuf,
    available: bool,
    enabled: bool,
    reason: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct Metadata {
    name: String,
    description: String,
}

struct Package {
    skill: Skill,
    files: BTreeMap<PathBuf, SkillFile>,
}

struct SkillFile {
    content: Vec<u8>,
    executable: bool,
}

pub struct Skills {
    roots: Vec<PathBuf>,
    snapshots: Mutex<HashMap<String, Weak<Snapshot>>>,
}

/// A complete immutable view of enabled skills, retained until its harness exits.
pub struct Snapshot {
    directory: tempfile::TempDir,
    pub fingerprint: String,
    // Used for progressive discovery on platforms without the Linux mount namespace.
    #[cfg(not(target_os = "linux"))]
    entries: Vec<(String, String)>,
}

impl Snapshot {
    pub fn path(&self) -> &Path {
        self.directory.path()
    }

    #[cfg(not(target_os = "linux"))]
    pub fn notice(&self) -> String {
        let entries: Vec<_> = self.entries.iter().map(|(name, description)| {
            serde_json::json!({"name":name,"description":description,"path":self.path().join(name).join("SKILL.md")})
        }).collect();
        format!("\n\n[Skills available through Vulcanus for this run] Select relevant skills automatically from this catalog. Before using a skill, read its SKILL.md; resolve bundled scripts, references and assets relative to that file. Load only relevant files. This catalog replaces the previous Vulcanus skill catalog; use only listed Vulcanus skills. Catalog: {}", serde_json::json!(entries))
    }
}

impl Skills {
    pub fn new(resource: &Path, data: &Path) -> Self {
        let mut roots = vec![data.join("skills")];
        // Only development builds consult the checkout; installed builds use bundled skills.
        if cfg!(debug_assertions) {
            roots.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../skills"));
        }
        roots.push(resource.join("skills"));
        Self {
            roots,
            snapshots: Mutex::new(HashMap::new()),
        }
    }

    pub fn list(&self, settings: &Value) -> Result<Value, String> {
        let packages = self.discover(settings)?;
        Ok(serde_json::json!({
            "roots": self.roots,
            "skills": packages.into_iter().map(|p| p.skill).collect::<Vec<_>>()
        }))
    }

    pub fn read(&self, id: &str, settings: &Value) -> Result<Value, String> {
        let package = self
            .discover(settings)?
            .into_iter()
            .find(|p| p.skill.id == id)
            .ok_or("Skill not found. Refresh the skills list and try again.")?;
        // Inspect invalid metadata too, but never follow symlinks or accept a
        // caller-supplied filesystem path for this read.
        let mut files = BTreeMap::new();
        collect_files(
            &package.skill.path,
            &package.skill.path,
            &mut files,
            &mut 0,
            0,
        )?;
        let document = files
            .get(Path::new("SKILL.md"))
            .ok_or("This skill has no SKILL.md to view.")?;
        if document.content.len() > 1024 * 1024 {
            return Err("SKILL.md is too large to display (maximum 1 MiB). Open the source folder to read it.".into());
        }
        let content =
            std::str::from_utf8(&document.content).map_err(|_| "SKILL.md must be UTF-8")?;
        Ok(
            serde_json::json!({"skill": package.skill, "content":content, "files":files.keys().collect::<Vec<_>>()}),
        )
    }

    pub fn create(
        &self,
        name: &str,
        description: &str,
        instructions: &str,
    ) -> Result<String, String> {
        if instructions.trim().is_empty() {
            return Err("Add instructions describing what this skill should do.".into());
        }
        if instructions.len() > 1024 * 1024 {
            return Err("Skill instructions must be at most 1 MiB.".into());
        }
        let yaml = serde_yaml_ng::to_string(&Metadata {
            name: name.trim().to_owned(),
            description: description.trim().to_owned(),
        })
        .map_err(|e| e.to_string())?;
        let content = format!("---\n{yaml}---\n\n{}\n", instructions.trim());
        let metadata = metadata(content.as_bytes())?;
        let files = BTreeMap::from([(
            PathBuf::from("SKILL.md"),
            SkillFile {
                content: content.into_bytes(),
                executable: false,
            },
        )]);
        self.install(&metadata.name, &files)?;
        Ok(metadata.name)
    }

    pub fn import(&self, source: &Path) -> Result<String, String> {
        let id = source
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("Choose a skill folder containing SKILL.md.")?;
        if !valid_name(id) {
            return Err("The skill folder needs a lowercase name with letters, digits, and single hyphens (up to 64 characters).".into());
        }
        let mut files = BTreeMap::new();
        collect_files(source, source, &mut files, &mut 0, 0)?;
        let document = files.get(Path::new("SKILL.md")).ok_or("Choose the individual skill folder containing SKILL.md, rather than its parent folder.")?;
        let metadata = metadata(&document.content)?;
        if metadata.name != id {
            return Err("SKILL.md name must match its folder name.".into());
        }
        self.install(id, &files)?;
        Ok(id.to_owned())
    }

    fn install(&self, id: &str, files: &BTreeMap<PathBuf, SkillFile>) -> Result<(), String> {
        if self
            .discover(&Value::Null)?
            .iter()
            .any(|p| p.skill.id == id)
        {
            return Err(format!("A skill named ‘{id}’ already exists. Choose a different name; existing skills are never overwritten."));
        }
        let root = self
            .roots
            .first()
            .ok_or("No user skills folder configured")?;
        fs::create_dir_all(root).map_err(|e| format!("Cannot create the skills folder: {e}"))?;
        // Hidden staging folders are ignored by discovery. Publish the complete
        // skill atomically so a concurrent turn can never read a partial import.
        let staging = tempfile::Builder::new()
            .prefix(".skill-import-")
            .tempdir_in(root)
            .map_err(|e| e.to_string())?;
        write_files(staging.path(), files)?;
        crate::workspace::rename_no_replace(staging.path(), &root.join(id)).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                format!(
                    "A skill named ‘{id}’ already exists. Existing skills are never overwritten."
                )
            } else {
                format!("Could not add the skill: {e}")
            }
        })?;
        Ok(())
    }

    fn discover(&self, settings: &Value) -> Result<Vec<Package>, String> {
        let mut found = BTreeMap::new();
        for root in &self.roots {
            let entries = match fs::read_dir(root) {
                Ok(entries) => entries,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(format!("Cannot read skills folder {}: {e}", root.display())),
            };
            for entry in entries {
                let entry = entry.map_err(|e| e.to_string())?;
                let path = entry.path();
                if !entry.file_type().map_err(|e| e.to_string())?.is_dir()
                    && !entry.file_type().map_err(|e| e.to_string())?.is_symlink()
                {
                    continue;
                }
                let id = entry.file_name().to_string_lossy().into_owned();
                if id.starts_with('.') || found.contains_key(&id) {
                    continue;
                }
                let mut package = Package {
                    skill: Skill {
                        name: id.clone(),
                        description: String::new(),
                        path: path.clone(),
                        enabled: settings["skillEnabled"][&id].as_bool().unwrap_or(true),
                        id: id.clone(),
                        available: false,
                        reason: None,
                    },
                    files: BTreeMap::new(),
                };
                let result = (|| {
                    if !valid_name(&id) {
                        return Err("Folder names must be 1–64 lowercase letters, digits or single hyphens, with no leading or trailing hyphen".into());
                    }
                    let mut bytes = 0;
                    collect_files(&path, &path, &mut package.files, &mut bytes, 0)?;
                    let content = package
                        .files
                        .get(Path::new("SKILL.md"))
                        .ok_or("Missing SKILL.md")?;
                    let metadata = metadata(&content.content)?;
                    if metadata.name != id {
                        return Err("SKILL.md name must match its folder name".into());
                    }
                    package.skill.name = metadata.name;
                    package.skill.description = metadata.description;
                    Ok::<_, String>(())
                })();
                match result {
                    Ok(()) => package.skill.available = true,
                    Err(reason) => {
                        package.skill.reason = Some(reason);
                        package.files.clear();
                    }
                }
                found.insert(id, package);
            }
        }
        Ok(found.into_values().collect())
    }

    pub fn snapshot(&self, parent: &Path, settings: &Value) -> Result<Arc<Snapshot>, String> {
        let packages: Vec<_> = self
            .discover(settings)?
            .into_iter()
            .filter(|p| p.skill.enabled && p.skill.available)
            .collect();
        let mut hash = Sha256::new();
        hash.update(b"vulcanus-skills-v1");
        for package in &packages {
            for (path, file) in &package.files {
                for field in [
                    package.skill.id.as_bytes(),
                    path.to_str().ok_or("Skill paths must be UTF-8")?.as_bytes(),
                    &file.content,
                ] {
                    hash.update((field.len() as u64).to_le_bytes());
                    hash.update(field);
                }
                hash.update([u8::from(file.executable)]);
            }
        }
        let fingerprint = format!("{:x}", hash.finalize());
        let mut snapshots = self.snapshots.lock().map_err(|e| e.to_string())?;
        snapshots.retain(|_, s| s.strong_count() > 0);
        if let Some(snapshot) = snapshots.get(&fingerprint).and_then(Weak::upgrade) {
            return Ok(snapshot);
        }
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let directory = tempfile::Builder::new()
            .prefix("skills-")
            .tempdir_in(parent)
            .map_err(|e| e.to_string())?;
        #[cfg(not(target_os = "linux"))]
        let mut entries = vec![];
        for package in packages {
            let destination = directory.path().join(&package.skill.id);
            write_files(&destination, &package.files)?;
            #[cfg(not(target_os = "linux"))]
            entries.push((package.skill.name, package.skill.description));
        }
        let snapshot = Arc::new(Snapshot {
            directory,
            fingerprint: fingerprint.clone(),
            #[cfg(not(target_os = "linux"))]
            entries,
        });
        snapshots.insert(fingerprint, Arc::downgrade(&snapshot));
        Ok(snapshot)
    }
}

fn write_files(destination: &Path, files: &BTreeMap<PathBuf, SkillFile>) -> Result<(), String> {
    for (path, file) in files {
        let target = destination.join(path);
        fs::create_dir_all(target.parent().ok_or("Missing skill parent folder")?)
            .map_err(|e| e.to_string())?;
        fs::write(&target, &file.content).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(
                target,
                fs::Permissions::from_mode(if file.executable { 0o755 } else { 0o644 }),
            )
            .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('-')
        && !name.ends_with('-')
        && !name.contains("--")
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn metadata(bytes: &[u8]) -> Result<Metadata, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "SKILL.md must be UTF-8")?;
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next() != Some("---") {
        return Err("SKILL.md must begin with YAML frontmatter (---)".into());
    }
    let mut yaml = String::new();
    let mut closed = false;
    for line in lines {
        if line == "---" {
            closed = true;
            break;
        }
        yaml.push_str(line);
        yaml.push('\n');
    }
    if !closed {
        return Err("Unclosed YAML frontmatter".into());
    }
    let metadata: Metadata =
        serde_yaml_ng::from_str(&yaml).map_err(|e| format!("Invalid skill metadata: {e}"))?;
    if !valid_name(&metadata.name) {
        return Err("Invalid skill name".into());
    }
    if metadata.description.trim().is_empty() || metadata.description.len() > 1024 {
        return Err("Skill description must contain 1–1024 bytes".into());
    }
    Ok(metadata)
}

fn collect_files(
    root: &Path,
    path: &Path,
    files: &mut BTreeMap<PathBuf, SkillFile>,
    bytes: &mut u64,
    depth: usize,
) -> Result<(), String> {
    let info = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if info.file_type().is_symlink() {
        return Err("Skill folders cannot contain symlinks; copy the files instead".into());
    }
    if depth > 16 {
        return Err("Skill folders may be at most 16 levels deep".into());
    }
    if info.is_dir() {
        for entry in fs::read_dir(path).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            collect_files(root, &entry.path(), files, bytes, depth + 1)?;
        }
    } else if info.is_file() {
        if files.len() >= MAX_FILES {
            return Err("A skill may contain at most 2048 files".into());
        }
        // Bound reads even if a file grows while being imported.
        let mut content = vec![];
        fs::File::open(path)
            .map_err(|e| e.to_string())?
            .take(MAX_BYTES - *bytes + 1)
            .read_to_end(&mut content)
            .map_err(|e| e.to_string())?;
        *bytes += content.len() as u64;
        if *bytes > MAX_BYTES {
            return Err("A skill may contain at most 64 MiB of files".into());
        }
        let relative = path.strip_prefix(root).map_err(|e| e.to_string())?;
        if relative.to_str().is_none() {
            return Err("Skill paths must be UTF-8".into());
        }
        #[cfg(unix)]
        let executable = {
            use std::os::unix::fs::PermissionsExt;
            info.permissions().mode() & 0o111 != 0
        };
        #[cfg(not(unix))]
        let executable = false;
        files.insert(
            relative.to_owned(),
            SkillFile {
                content,
                executable,
            },
        );
    } else {
        return Err("Skills may contain only regular files and directories".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn catalog(roots: Vec<PathBuf>) -> Skills {
        Skills {
            roots,
            snapshots: Mutex::new(HashMap::new()),
        }
    }

    fn write_skill(root: &Path, name: &str, description: &str) -> PathBuf {
        let dir = root.join(name);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("SKILL.md"), format!("---\nname: {name}\ndescription: >-\n  {description}\nlicense: MIT\n---\nRead the references when relevant.\n")).unwrap();
        dir
    }

    #[test]
    fn discovers_valid_skills_and_reports_invalid_ones_with_precedence() {
        let temp = tempfile::tempdir().unwrap();
        let local = temp.path().join("local");
        let bundled = temp.path().join("bundled");
        write_skill(&bundled, "interviews", "Bundled workflow.");
        write_skill(&local, "interviews", "User workflow.");
        let invalid = write_skill(&local, "broken", "Will fail validation.");
        fs::write(
            invalid.join("SKILL.md"),
            "---\nname: another-name\ndescription: Wrong folder.\n---\n",
        )
        .unwrap();
        write_skill(
            &bundled,
            "broken",
            "Must not replace an invalid local override.",
        );
        fs::write(local.join("README.md"), "Not a skill").unwrap();
        let skills = catalog(vec![local, bundled, temp.path().join("missing")]);
        let listed = skills
            .list(&json!({"skillEnabled":{"interviews":false}}))
            .unwrap();
        assert_eq!(listed["skills"].as_array().unwrap().len(), 2);
        assert_eq!(listed["skills"][0]["available"], false);
        assert!(listed["skills"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("match its folder"));
        assert_eq!(listed["skills"][1]["description"], "User workflow.");
        assert_eq!(listed["skills"][1]["enabled"], false);
    }

    #[test]
    fn snapshots_exclude_disabled_skills_and_capture_resources_until_released() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        let skill = write_skill(&source, "interviews", "Analyze interviews.");
        fs::create_dir(skill.join("references")).unwrap();
        fs::write(skill.join("references/template.md"), "original").unwrap();
        write_skill(&source, "disabled", "Never mounted.");
        let skills = catalog(vec![source.clone()]);
        let settings = json!({"skillEnabled":{"disabled":false}});
        let snapshot = skills
            .snapshot(&temp.path().join("snapshots"), &settings)
            .unwrap();
        let path = snapshot.path().to_owned();
        assert!(!path.join("disabled").exists());
        assert_eq!(
            fs::read_to_string(path.join("interviews/references/template.md")).unwrap(),
            "original"
        );
        let reused = skills
            .snapshot(&temp.path().join("snapshots"), &settings)
            .unwrap();
        assert!(Arc::ptr_eq(&snapshot, &reused));
        fs::write(
            source.join("disabled/SKILL.md"),
            "changed but still disabled",
        )
        .unwrap();
        assert_eq!(
            skills
                .snapshot(&temp.path().join("snapshots"), &settings)
                .unwrap()
                .fingerprint,
            snapshot.fingerprint
        );
        fs::write(skill.join("references/template.md"), "updated").unwrap();
        let updated = skills
            .snapshot(&temp.path().join("snapshots"), &settings)
            .unwrap();
        assert_ne!(updated.fingerprint, snapshot.fingerprint);
        assert_eq!(
            fs::read_to_string(path.join("interviews/references/template.md")).unwrap(),
            "original"
        );
        let none = skills
            .snapshot(
                &temp.path().join("snapshots"),
                &json!({"skillEnabled":{"interviews":false,"disabled":false}}),
            )
            .unwrap();
        assert_eq!(fs::read_dir(none.path()).unwrap().count(), 0);
        assert_ne!(none.fingerprint, updated.fingerprint);
        drop(snapshot);
        assert!(path.exists());
        drop(reused);
        assert!(!path.exists());
        // No harness discovery directories were created next to the sources.
        for name in [".agents", ".claude", ".opencode"] {
            assert!(!source.join(name).exists());
        }
    }

    #[test]
    fn metadata_handles_yaml_and_rejects_missing_or_malformed_fields() {
        let parsed = metadata(
            b"---\r\nname: report\r\ndescription: 'Create reports: use evidence.'\r\n---\r\nBody",
        )
        .unwrap();
        assert_eq!(parsed.description, "Create reports: use evidence.");
        for text in [
            "no frontmatter",
            "---\nname: report\n---",
            "---\nname: report\ndescription: ''\n---",
            "---\nname: ../escape\ndescription: bad\n---",
            "---\nname: report\ndescription: [bad]\n---",
            "---\nname: report",
        ] {
            assert!(metadata(text.as_bytes()).is_err(), "{text}");
        }
    }

    #[test]
    fn created_skills_persist_with_safe_metadata_and_can_be_read_and_mounted() {
        let temp = tempfile::tempdir().unwrap();
        let user = temp.path().join("user-skills");
        let skills = catalog(vec![user.clone()]);
        let description = "Use when asked for notes: preserve quotes.\n---\nname: unwanted";
        let instructions = "# Workflow\n\nRead the notes, then save a report.\n";
        assert_eq!(
            skills
                .create("meeting-notes", description, instructions)
                .unwrap(),
            "meeting-notes"
        );
        // Reopening the catalog proves persistence beyond this instance.
        let reopened = catalog(vec![user.clone()]);
        let listed = reopened.list(&Value::Null).unwrap();
        assert_eq!(listed["skills"][0]["enabled"], true);
        assert_eq!(listed["skills"][0]["available"], true);
        let detail = reopened.read("meeting-notes", &Value::Null).unwrap();
        assert_eq!(detail["skill"]["description"], description);
        assert_eq!(detail["files"], json!(["SKILL.md"]));
        assert!(detail["content"]
            .as_str()
            .unwrap()
            .contains(instructions.trim()));
        let parsed = metadata(detail["content"].as_str().unwrap().as_bytes()).unwrap();
        assert_eq!(parsed.name, "meeting-notes");
        assert_eq!(parsed.description, description);
        let snapshot = reopened
            .snapshot(&temp.path().join("snapshots"), &Value::Null)
            .unwrap();
        assert_eq!(
            fs::read_to_string(snapshot.path().join("meeting-notes/SKILL.md")).unwrap(),
            detail["content"].as_str().unwrap()
        );
        let original = fs::read(user.join("meeting-notes/SKILL.md")).unwrap();
        assert!(reopened
            .create("meeting-notes", "Replacement", "Replace it")
            .unwrap_err()
            .contains("already exists"));
        assert_eq!(
            fs::read(user.join("meeting-notes/SKILL.md")).unwrap(),
            original
        );
        assert!(reopened
            .create("../escape", "Invalid", "Instructions")
            .is_err());
        assert!(reopened.create("empty", "", "Instructions").is_err());
        assert!(reopened.create("empty", "Description", "  ").is_err());
        assert!(reopened
            .read("../escape", &Value::Null)
            .unwrap_err()
            .contains("not found"));
        assert_eq!(fs::read_dir(&user).unwrap().count(), 1);
    }

    #[test]
    fn imports_complete_folders_without_overwriting_sources_or_bundled_skills() {
        let temp = tempfile::tempdir().unwrap();
        let user = temp.path().join("user-skills");
        let bundled = temp.path().join("bundled");
        let incoming = temp.path().join("incoming");
        let source = write_skill(&incoming, "interviews", "Use for interviews.");
        fs::create_dir(source.join("references")).unwrap();
        fs::write(source.join("references/outline.md"), "Group by topic.").unwrap();
        let skills = catalog(vec![user.clone(), bundled.clone()]);
        assert_eq!(skills.import(&source).unwrap(), "interviews");
        let detail = skills.read("interviews", &Value::Null).unwrap();
        assert_eq!(
            detail["files"],
            json!(["SKILL.md", "references/outline.md"])
        );
        assert_eq!(
            fs::read(user.join("interviews/references/outline.md")).unwrap(),
            b"Group by topic."
        );
        fs::write(source.join("references/outline.md"), "Updated original.").unwrap();
        assert_eq!(
            fs::read(user.join("interviews/references/outline.md")).unwrap(),
            b"Group by topic."
        );
        assert!(skills
            .import(&source)
            .unwrap_err()
            .contains("already exists"));
        write_skill(&bundled, "reports", "Bundled workflow.");
        let duplicate = write_skill(&incoming, "reports", "Incoming duplicate.");
        assert!(skills
            .import(&duplicate)
            .unwrap_err()
            .contains("already exists"));
        assert!(!user.join("reports").exists());
        let invalid = write_skill(&incoming, "broken", "Invalid metadata.");
        fs::write(invalid.join("SKILL.md"), "Missing frontmatter").unwrap();
        assert!(skills.import(&invalid).is_err());
        assert!(!user.join("broken").exists());
        assert_eq!(
            fs::read_dir(&user).unwrap().count(),
            1,
            "staging folders must not remain"
        );
        // A folder with malformed metadata remains inspectable when added manually.
        fs::rename(invalid, user.join("broken")).unwrap();
        assert_eq!(
            skills.read("broken", &Value::Null).unwrap()["content"],
            "Missing frontmatter"
        );
    }

    #[cfg(unix)]
    #[test]
    fn imports_preserve_script_permissions_and_reject_symlink_resources() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let temp = tempfile::tempdir().unwrap();
        let user = temp.path().join("user-skills");
        let incoming = temp.path().join("incoming");
        let source = write_skill(&incoming, "report", "Create reports.");
        fs::write(source.join("run.sh"), "#!/bin/sh\nprintf report\n").unwrap();
        fs::set_permissions(source.join("run.sh"), fs::Permissions::from_mode(0o755)).unwrap();
        let skills = catalog(vec![user.clone()]);
        skills.import(&source).unwrap();
        assert_ne!(
            fs::metadata(user.join("report/run.sh"))
                .unwrap()
                .permissions()
                .mode()
                & 0o111,
            0
        );
        let unsafe_source = write_skill(&incoming, "unsafe-skill", "Should not be imported.");
        symlink(temp.path(), unsafe_source.join("external")).unwrap();
        assert!(skills
            .import(&unsafe_source)
            .unwrap_err()
            .contains("symlink"));
        assert!(!user.join("unsafe-skill").exists());
    }

    #[cfg(unix)]
    #[test]
    fn preserves_executable_scripts_and_rejects_symlinks() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        let skill = write_skill(&source, "report", "Create a report.");
        fs::create_dir(skill.join("scripts")).unwrap();
        let script = skill.join("scripts/run.sh");
        fs::write(&script, "#!/bin/sh\nprintf report\n").unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        let skills = catalog(vec![source]);
        let snapshot = skills
            .snapshot(&temp.path().join("snapshots"), &Value::Null)
            .unwrap();
        assert_ne!(
            fs::metadata(snapshot.path().join("report/scripts/run.sh"))
                .unwrap()
                .permissions()
                .mode()
                & 0o111,
            0
        );
        fs::set_permissions(&script, fs::Permissions::from_mode(0o644)).unwrap();
        assert_ne!(
            skills
                .snapshot(&temp.path().join("snapshots"), &Value::Null)
                .unwrap()
                .fingerprint,
            snapshot.fingerprint
        );
        fs::write(temp.path().join("secret"), "outside the skill").unwrap();
        symlink(temp.path().join("secret"), skill.join("leaked")).unwrap();
        let listed = skills.list(&Value::Null).unwrap();
        assert_eq!(listed["skills"][0]["available"], false);
        assert!(listed["skills"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("symlink"));
        let rejected = skills
            .snapshot(&temp.path().join("snapshots"), &Value::Null)
            .unwrap();
        assert!(!rejected.path().join("report").exists());
    }
}
