mod archive;
mod names;
mod server;

use notify::{RecursiveMode, Watcher};
use serde_json::{json, Value};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, RwLock,
    },
    time::{Duration, UNIX_EPOCH},
};
use tokio_util::sync::CancellationToken;

pub struct Workspace {
    inner: Arc<Inner>,
}
struct Inner {
    root: RwLock<Option<Root>>,
    generation: AtomicU64,
    watch_generation: Arc<AtomicU64>,
    watcher: Mutex<Option<Watch>>,
    server: tokio::sync::Mutex<Option<Server>>,
    cancellation: CancellationToken,
    disposed: AtomicBool,
    token: String,
    on_change: Arc<dyn Fn(Value) + Send + Sync>,
}
struct Watch {
    _watcher: notify::RecommendedWatcher,
    stop: std::sync::mpsc::Sender<()>,
}
impl Drop for Watch {
    fn drop(&mut self) {
        let _ = self.stop.send(());
    }
}
struct Server {
    base: String,
}
struct Root {
    path: PathBuf,
    _directory: File,
}

fn error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn open_directory(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(rustix::fs::OFlags::DIRECTORY.bits() as i32);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x02000000); // FILE_FLAG_BACKUP_SEMANTICS
    }
    options.open(path)
}

fn same_directory_identity(original: &File, current: &File) -> io::Result<bool> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let original = original.metadata()?;
        let current = current.metadata()?;
        Ok(current.is_dir() && original.dev() == current.dev() && original.ino() == current.ino())
    }
    #[cfg(windows)]
    {
        use std::{ffi::c_void, os::windows::io::AsRawHandle};
        #[repr(C)]
        #[derive(Default, PartialEq, Eq)]
        struct FileIdInfo {
            volume_serial_number: u64,
            file_id: [u8; 16],
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GetFileInformationByHandleEx(
                handle: *mut c_void,
                class: i32,
                information: *mut c_void,
                size: u32,
            ) -> i32;
        }
        fn identity(file: &File) -> io::Result<FileIdInfo> {
            let mut information = FileIdInfo::default();
            // FileIdInfo (18) identifies an open object by volume and 128-bit ID,
            // rather than mutable names, sizes, or timestamps.
            let success = unsafe {
                GetFileInformationByHandleEx(
                    file.as_raw_handle(),
                    18,
                    (&mut information as *mut FileIdInfo).cast(),
                    std::mem::size_of::<FileIdInfo>() as u32,
                )
            };
            if success == 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(information)
            }
        }
        Ok(current.metadata()?.is_dir() && identity(original)? == identity(current)?)
    }
    #[cfg(not(any(unix, windows)))]
    {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "Working-folder identity is unavailable on this platform",
        ))
    }
}

impl Root {
    fn ensure_identity(&self) -> Result<(), String> {
        let current = open_directory(&self.path).map_err(|_| {
            "The working folder has moved or been replaced. Select it again.".to_owned()
        })?;
        if !same_directory_identity(&self._directory, &current).map_err(error)? {
            return Err("The working folder has moved or been replaced. Select it again.".into());
        }
        Ok(())
    }
    fn resolve(&self, relative: &str) -> Result<PathBuf, String> {
        let path = Path::new(relative);
        if path.is_absolute() {
            return Err("Folder is outside the working folder or does not exist".into());
        }
        let mut normalized = PathBuf::new();
        for component in path.components() {
            match component {
                Component::Normal(name) => normalized.push(name),
                Component::CurDir => {}
                Component::ParentDir if normalized.pop() => {}
                _ => return Err("Folder is outside the working folder or does not exist".into()),
            }
        }
        let target = self.path.join(normalized);
        self.check(&target)?;
        Ok(target)
    }
    fn check(&self, path: &Path) -> Result<PathBuf, String> {
        self.ensure_identity()?;
        let real = path.canonicalize().map_err(error)?;
        self.ensure_identity()?;
        if !real.starts_with(&self.path) {
            return Err("Folder is outside the working folder or does not exist".into());
        }
        Ok(real)
    }
    fn source(&self, path: &str) -> Result<PathBuf, String> {
        let source = self.resolve(path)?;
        if self.check(&source)? == self.path {
            return Err(format!(
                "\"{}\" can't be changed.",
                if path.is_empty() {
                    "The working folder"
                } else {
                    path
                }
            ));
        }
        Ok(source)
    }
    fn directory(&self, path: &str) -> Result<PathBuf, String> {
        let directory = self.resolve(path)?;
        if !directory.is_dir() {
            return Err("That folder is outside the working folder or no longer exists.".into());
        }
        Ok(directory)
    }
    fn relative(&self, path: &Path) -> Result<String, String> {
        Ok(path
            .strip_prefix(&self.path)
            .map_err(error)?
            .to_string_lossy()
            .replace(std::path::MAIN_SEPARATOR, "/"))
    }
    fn open_file(&self, path: &Path) -> Result<File, String> {
        let real = self.check(path)?;
        #[cfg(target_os = "linux")]
        {
            use rustix::fs::{openat2, Mode, OFlags, ResolveFlags};
            let relative = real.strip_prefix(&self.path).map_err(error)?;
            let fd = openat2(
                &self._directory,
                relative,
                OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK,
                Mode::empty(),
                ResolveFlags::BENEATH | ResolveFlags::NO_MAGICLINKS,
            )
            .map_err(error)?;
            let file = File::from(fd);
            self.ensure_identity()?;
            if !file.metadata().map_err(error)?.is_file() {
                return Err("Not a regular file.".into());
            }
            Ok(file)
        }
        #[cfg(not(target_os = "linux"))]
        {
            let file = File::open(&real).map_err(error)?;
            self.check(&real)?;
            if !file.metadata().map_err(error)?.is_file() {
                return Err("Not a regular file.".into());
            }
            Ok(file)
        }
    }
}

impl Workspace {
    pub fn new(on_change: Arc<dyn Fn(Value) + Send + Sync>) -> Self {
        Self {
            inner: Arc::new(Inner {
                root: RwLock::new(None),
                generation: AtomicU64::new(0),
                watch_generation: Arc::new(AtomicU64::new(0)),
                watcher: Mutex::new(None),
                server: tokio::sync::Mutex::new(None),
                cancellation: CancellationToken::new(),
                disposed: AtomicBool::new(false),
                token: uuid::Uuid::new_v4().simple().to_string(),
                on_change,
            }),
        }
    }
    pub fn set_root(&self, root: Option<&str>) -> Result<(), String> {
        self.unwatch();
        let mut current = self.inner.root.write().map_err(error)?;
        self.inner.generation.fetch_add(1, Ordering::SeqCst);
        *current = None;
        // As in the original desktop, a missing root simply disables the workspace.
        *current = match root.filter(|path| !path.is_empty()) {
            Some(path) if Path::new(path).exists() => {
                let path = Path::new(path).canonicalize().map_err(error)?;
                if !path.is_dir() {
                    return Err("The working folder must be a directory.".into());
                }
                Some(Root {
                    _directory: open_directory(&path).map_err(error)?,
                    path,
                })
            }
            _ => None,
        };
        Ok(())
    }
    pub async fn list(&self, path: &str) -> Result<Value, String> {
        let generation = self.inner.generation.load(Ordering::SeqCst);
        let inner = self.inner.clone();
        let path = path.to_owned();
        tokio::task::spawn_blocking(move || {
            let guard = inner.root.read().map_err(error)?;
            if inner.generation.load(Ordering::SeqCst) != generation { return Err("The working folder changed before the listing started.".into()); }
            let root = guard.as_ref().ok_or("No working folder is selected.")?;
            let directory = root.directory(&path)?;
            let visible = fs::read_dir(&directory).map_err(error)?.filter_map(Result::ok)
                .filter(|entry| !entry.file_name().to_string_lossy().starts_with('.')).collect::<Vec<_>>();
            let truncated = visible.len() > 400;
            let mut entries = Vec::new();
            for entry in visible.into_iter().take(400) {
                let full = entry.path();
                // Do not leak metadata or child names through a symlink pointing outside.
                if root.check(&full).is_err() { continue; }
                let Ok(metadata) = full.metadata() else { continue; };
                let directory = metadata.is_dir();
                let name = entry.file_name().to_string_lossy().into_owned();
                let modified = metadata.modified().unwrap_or(UNIX_EPOCH).duration_since(UNIX_EPOCH).unwrap_or_default().as_secs_f64() * 1000.0;
                let mut value = json!({ "name": name, "path": root.relative(&full)?, "kind": names::kind(&name, directory), "ext": if directory { String::new() } else { names::extension(&name) }, "size": if directory { 0 } else { metadata.len() }, "mtimeMs": modified });
                if directory {
                    let children = fs::read_dir(full).map(|entries| entries.filter_map(Result::ok).filter(|entry| !entry.file_name().to_string_lossy().starts_with('.')).count()).unwrap_or(0);
                    value["children"] = json!(children);
                }
                entries.push(value);
            }
            root.ensure_identity()?;
            Ok(json!({ "path": path, "entries": entries, "truncated": truncated }))
        }).await.map_err(error)?
    }
    fn unwatch(&self) {
        self.inner.watch_generation.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut watcher) = self.inner.watcher.lock() {
            *watcher = None;
        }
    }
    pub fn watch_dir(&self, path: &str) -> Result<(), String> {
        self.unwatch();
        let guard = self.inner.root.read().map_err(error)?;
        let Some(root) = guard.as_ref() else {
            return Ok(());
        };
        let Ok(directory) = root.directory(path) else {
            return Ok(());
        };
        let (events, receiver) = std::sync::mpsc::channel();
        let mut watcher =
            notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                let _ = events.send(event);
            })
            .map_err(error)?;
        watcher
            .watch(&directory, RecursiveMode::NonRecursive)
            .map_err(error)?;
        let (stop, stopped) = std::sync::mpsc::channel();
        let generation = self.inner.watch_generation.load(Ordering::SeqCst);
        let current = self.inner.watch_generation.clone();
        let callback = self.inner.on_change.clone();
        let path = path.to_owned();
        std::thread::Builder::new()
            .name("workspace-watch".into())
            .spawn(move || {
                let mut deadline = None;
                loop {
                    if stopped.try_recv().is_ok() || current.load(Ordering::SeqCst) != generation {
                        break;
                    }
                    match receiver.recv_timeout(Duration::from_millis(25)) {
                        Ok(Ok(event)) if !matches!(event.kind, notify::EventKind::Access(_)) => {
                            deadline = Some(std::time::Instant::now() + Duration::from_millis(150))
                        }
                        Ok(Err(_)) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                        _ => {}
                    }
                    if deadline.is_some_and(|deadline| std::time::Instant::now() >= deadline) {
                        deadline = None;
                        if current.load(Ordering::SeqCst) == generation {
                            callback(json!({ "path": path }));
                        }
                    }
                }
            })
            .map_err(error)?;
        *self.inner.watcher.lock().map_err(error)? = Some(Watch {
            _watcher: watcher,
            stop,
        });
        Ok(())
    }
    pub async fn file_server(&self) -> Result<Value, String> {
        if self.inner.disposed.load(Ordering::SeqCst) {
            return Err("Workspace is disposed.".into());
        }
        let mut server = self.inner.server.lock().await;
        if server.is_none() {
            let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
                .await
                .map_err(error)?;
            let port = listener.local_addr().map_err(error)?.port();
            let state = self.inner.clone();
            let cancellation = state.cancellation.clone();
            let app = axum::Router::new()
                .fallback(server::serve)
                .with_state(state);
            tokio::spawn(async move {
                let _ = axum::serve(listener, app)
                    .with_graceful_shutdown(cancellation.cancelled_owned())
                    .await;
            });
            *server = Some(Server {
                base: format!("http://127.0.0.1:{port}/{}", self.inner.token),
            });
        }
        Ok(json!({ "base": server.as_ref().ok_or("File server failed to start")?.base }))
    }
    pub fn absolute(&self, path: &str) -> Result<PathBuf, String> {
        let guard = self.inner.root.read().map_err(error)?;
        guard
            .as_ref()
            .ok_or("No working folder is selected.")?
            .resolve(path)
    }
    pub async fn operation(&self, method: &str, params: &Value) -> Result<Value, String> {
        let generation = self.inner.generation.load(Ordering::SeqCst);
        let inner = self.inner.clone();
        let method = method.to_owned();
        let params = params.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.root.read().map_err(error)?;
            if inner.generation.load(Ordering::SeqCst) != generation {
                return Err("The working folder changed before the operation started.".into());
            }
            let root = guard.as_ref().ok_or("No working folder is selected.")?;
            operate(root, &method, &params)
        })
        .await
        .map_err(error)?
    }
    pub fn dispose(&self) {
        self.inner.disposed.store(true, Ordering::SeqCst);
        self.unwatch();
        self.inner.generation.fetch_add(1, Ordering::SeqCst);
        self.inner.cancellation.cancel();
    }
}
impl Drop for Workspace {
    fn drop(&mut self) {
        self.dispose();
    }
}

fn text<'a>(params: &'a Value, key: &str) -> Result<&'a str, String> {
    params
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("Missing {key}."))
}
fn paths(params: &Value) -> Result<Vec<String>, String> {
    params
        .get("paths")
        .and_then(Value::as_array)
        .ok_or("Missing paths.")?
        .iter()
        .map(|path| {
            path.as_str()
                .map(str::to_owned)
                .ok_or_else(|| "Invalid path.".into())
        })
        .collect()
}

fn operate(root: &Root, method: &str, params: &Value) -> Result<Value, String> {
    root.ensure_identity()?;
    match method {
        "fsCreateFolder" | "fsCreateFile" => {
            let name = text(params, "name")?;
            names::validate_name(name)?;
            let parent = root.directory(text(params, "parent")?)?;
            let target = names::free_name(&parent, name)?;
            root.ensure_identity()?;
            if method == "fsCreateFolder" {
                fs::create_dir(&target).map_err(error)?;
            } else {
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)
                    .map_err(error)?;
                file.write_all(
                    params
                        .get("content")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .as_bytes(),
                )
                .map_err(error)?;
            }
            Ok(json!(root.relative(&target)?))
        }
        "fsRename" => {
            let path = text(params, "path")?;
            let name = text(params, "name")?;
            names::validate_name(name)?;
            let source = root.source(path)?;
            if source.file_name().is_some_and(|value| value == name) {
                return Ok(json!(path));
            }
            let target = source.parent().ok_or("Missing parent")?.join(name);
            root.ensure_identity()?;
            rename_no_replace(&source, &target).map_err(|e| {
                if e.kind() == io::ErrorKind::AlreadyExists {
                    format!("\"{name}\" already exists in this folder.")
                } else {
                    error(e)
                }
            })?;
            Ok(json!(root.relative(&target)?))
        }
        "fsMove" | "fsCopy" => {
            let destination = root.directory(text(params, "dest")?)?;
            let real_dest = root.check(&destination)?;
            let moving = method == "fsMove";
            let mut changed = Vec::new();
            for path in paths(params)? {
                let source = root.source(&path)?;
                let real_source = root.check(&source)?;
                if real_dest.starts_with(&real_source) {
                    return Err(format!(
                        "Can't {} \"{}\" into itself.",
                        if moving { "move" } else { "copy" },
                        source.file_name().unwrap_or_default().to_string_lossy()
                    ));
                }
                if moving && root.check(source.parent().ok_or("Missing parent")?)? == real_dest {
                    changed.push(path);
                    continue;
                }
                let target = names::free_name(
                    &destination,
                    &source.file_name().ok_or("Missing name")?.to_string_lossy(),
                )?;
                if moving {
                    root.ensure_identity()?;
                    match rename_no_replace(&source, &target) {
                        Ok(()) => {}
                        Err(e) if e.kind() == io::ErrorKind::CrossesDevices => {
                            copy_tree(root, &source, &target)?;
                            root.ensure_identity()?;
                            root.check(&source)?;
                            remove_entry(&source)?;
                        }
                        Err(e) => return Err(error(e)),
                    }
                } else {
                    copy_tree(root, &source, &target)?;
                }
                changed.push(root.relative(&target)?);
            }
            Ok(json!(changed))
        }
        "fsTrash" => {
            // Validate all entries before moving any to the recoverable system trash.
            let sources = paths(params)?
                .iter()
                .map(|path| root.source(path))
                .collect::<Result<Vec<_>, _>>()?;
            for source in sources {
                root.ensure_identity()?;
                root.check(&source)?;
                trash::delete(source).map_err(error)?;
            }
            Ok(Value::Null)
        }
        "fsCompress" => Ok(json!(archive::compress(
            root,
            &paths(params)?,
            text(params, "name")?
        )?)),
        "fsExtract" => Ok(json!(archive::extract(root, text(params, "path")?)?)),
        _ => Err(format!("Unknown file operation: {method}")),
    }
}

fn copy_tree(root: &Root, source: &Path, target: &Path) -> Result<(), String> {
    root.ensure_identity()?;
    let metadata = source.symlink_metadata().map_err(error)?;
    if metadata.file_type().is_symlink() {
        root.check(source)?;
        // Preserve the target's meaning even when a relative link is copied to another folder.
        let link = root.check(source)?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(link, target).map_err(error)?;
        #[cfg(windows)]
        {
            if source.is_dir() {
                std::os::windows::fs::symlink_dir(link, target).map_err(error)?;
            } else {
                std::os::windows::fs::symlink_file(link, target).map_err(error)?;
            }
        }
    } else if metadata.is_dir() {
        root.check(source)?;
        fs::create_dir(target).map_err(error)?;
        for entry in fs::read_dir(source).map_err(error)? {
            let entry = entry.map_err(error)?;
            copy_tree(root, &entry.path(), &target.join(entry.file_name()))?;
        }
        fs::set_permissions(target, metadata.permissions()).map_err(error)?;
    } else if metadata.is_file() {
        let mut source = root.open_file(source)?;
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target)
            .map_err(error)?;
        io::copy(&mut source, &mut output).map_err(error)?;
        output
            .set_permissions(metadata.permissions())
            .map_err(error)?;
    } else {
        return Err("Special files cannot be copied.".into());
    }
    Ok(())
}
fn remove_entry(path: &Path) -> Result<(), String> {
    if path.symlink_metadata().map_err(error)?.is_dir() {
        fs::remove_dir_all(path).map_err(error)
    } else {
        fs::remove_file(path).map_err(error)
    }
}
pub(crate) fn rename_no_replace(source: &Path, destination: &Path) -> io::Result<()> {
    #[cfg(any(
        target_os = "linux",
        target_os = "android",
        target_os = "macos",
        target_os = "ios",
        target_os = "freebsd"
    ))]
    {
        rustix::fs::renameat_with(
            rustix::fs::CWD,
            source,
            rustix::fs::CWD,
            destination,
            rustix::fs::RenameFlags::NOREPLACE,
        )
        .map_err(Into::into)
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        extern "system" {
            fn MoveFileW(source: *const u16, destination: *const u16) -> i32;
        }
        let source: Vec<_> = source.as_os_str().encode_wide().chain(Some(0)).collect();
        let destination: Vec<_> = destination
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect();
        // Both buffers are NUL-terminated and remain alive throughout the call.
        if unsafe { MoveFileW(source.as_ptr(), destination.as_ptr()) } == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }
    #[cfg(not(any(
        target_os = "linux",
        target_os = "android",
        target_os = "macos",
        target_os = "ios",
        target_os = "freebsd",
        windows
    )))]
    {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "Atomic no-overwrite rename is unavailable on this platform",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn workspace(path: &Path) -> Workspace {
        let workspace = Workspace::new(Arc::new(|_| {}));
        workspace.set_root(path.to_str()).unwrap();
        workspace
    }
    #[tokio::test]
    async fn creates_without_overwrite_and_preserves_multi_extensions() {
        let temp = tempfile::tempdir().unwrap();
        let ws = workspace(temp.path());
        let params = json!({"parent":"", "name":"notes.tar.gz", "content":"first"});
        assert_eq!(
            ws.operation("fsCreateFile", &params).await.unwrap(),
            "notes.tar.gz"
        );
        assert_eq!(
            ws.operation("fsCreateFile", &params).await.unwrap(),
            "notes (1).tar.gz"
        );
        assert_eq!(
            fs::read_to_string(temp.path().join("notes.tar.gz")).unwrap(),
            "first"
        );
        assert!(ws
            .operation("fsRename", &json!({"path":"", "name":"moved"}))
            .await
            .is_err());
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn blocks_symlink_escapes_and_root_aliases() {
        let temp = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret"), "secret").unwrap();
        std::os::unix::fs::symlink(outside.path(), temp.path().join("escape")).unwrap();
        std::os::unix::fs::symlink(temp.path(), temp.path().join("root-alias")).unwrap();
        fs::create_dir_all(temp.path().join("a/sub")).unwrap();
        std::os::unix::fs::symlink(temp.path().join("a/sub"), temp.path().join("alias")).unwrap();
        let ws = workspace(temp.path());
        assert!(ws.absolute("../secret").is_err());
        assert!(ws.absolute("escape/secret").is_err());
        assert!(ws
            .operation("fsRename", &json!({"path":"root-alias", "name":"other"}))
            .await
            .is_err());
        assert!(ws
            .operation("fsCopy", &json!({"paths":["a"], "dest":"alias"}))
            .await
            .is_err());
        let listing = ws.list("").await.unwrap();
        assert!(!listing["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["name"] == "escape"));
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn dangling_links_reserve_names_and_rename_never_clobbers() {
        let temp = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink("missing", temp.path().join("name.txt")).unwrap();
        let ws = workspace(temp.path());
        assert_eq!(
            ws.operation("fsCreateFile", &json!({"parent":"", "name":"name.txt"}))
                .await
                .unwrap(),
            "name (1).txt"
        );
        assert!(ws
            .operation(
                "fsRename",
                &json!({"path":"name (1).txt", "name":"name.txt"})
            )
            .await
            .is_err());
        assert!(temp
            .path()
            .join("name.txt")
            .symlink_metadata()
            .unwrap()
            .file_type()
            .is_symlink());
    }
    #[tokio::test]
    async fn archives_round_trip_and_failed_extract_leaves_nothing() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir(temp.path().join("data")).unwrap();
        fs::write(temp.path().join("data/file"), "hello").unwrap();
        let ws = workspace(temp.path());
        assert_eq!(
            ws.operation("fsCompress", &json!({"paths":["data"], "name":"bundle"}))
                .await
                .unwrap(),
            "bundle.zip"
        );
        assert_eq!(
            ws.operation("fsExtract", &json!({"path":"bundle.zip"}))
                .await
                .unwrap(),
            "bundle"
        );
        assert_eq!(
            fs::read_to_string(temp.path().join("bundle/data/file")).unwrap(),
            "hello"
        );
        fs::write(temp.path().join("invalid.zip"), "invalid").unwrap();
        assert!(ws
            .operation("fsExtract", &json!({"path":"invalid.zip"}))
            .await
            .is_err());
        assert!(!temp.path().join("invalid").exists());
        assert!(!fs::read_dir(temp.path())
            .unwrap()
            .filter_map(Result::ok)
            .any(|entry| entry
                .file_name()
                .to_string_lossy()
                .starts_with(".vulcanus-extract-")));
    }
    #[tokio::test]
    async fn extracts_legacy_zip_compression_methods() {
        // LZMA: Python zipfile. Deflate64: fixed Huffman, extended length 285;
        // independently decoded by InfoZIP, including its 1023-byte match.
        let deflate64_payload = [b'A'; 1024];
        for (name, archive, expected) in [
            (
                "lzma.zip",
                include_bytes!("../tests/fixtures/lzma.zip").as_slice(),
                b"LZMA archive parity\n".as_slice(),
            ),
            (
                "deflate64.zip",
                include_bytes!("../tests/fixtures/deflate64.zip").as_slice(),
                deflate64_payload.as_slice(),
            ),
        ] {
            let temp = tempfile::tempdir().unwrap();
            fs::write(temp.path().join(name), archive).unwrap();
            let ws = workspace(temp.path());
            let extracted = ws
                .operation("fsExtract", &json!({"path":name}))
                .await
                .unwrap();
            assert_eq!(
                fs::read(
                    temp.path()
                        .join(extracted.as_str().unwrap())
                        .join("payload.txt")
                )
                .unwrap(),
                expected,
                "{name}"
            );
        }
    }
    #[tokio::test]
    async fn extracts_gnu_sparse_tar_with_holes_and_tail_intact() {
        use std::io::{Read, Seek, SeekFrom};
        let temp = tempfile::tempdir().unwrap();
        // GNU tar --format=gnu --sparse; logical data is "start", a hole, then "end".
        fs::write(
            temp.path().join("sparse.tar"),
            include_bytes!("../tests/fixtures/gnu-sparse.tar"),
        )
        .unwrap();
        let ws = workspace(temp.path());
        let extracted = ws
            .operation("fsExtract", &json!({"path":"sparse.tar"}))
            .await
            .unwrap();
        let mut file = File::open(
            temp.path()
                .join(extracted.as_str().unwrap())
                .join("payload.bin"),
        )
        .unwrap();
        assert_eq!(file.metadata().unwrap().len(), 1024 * 1024 + 3);
        let mut start = [0; 5];
        file.read_exact(&mut start).unwrap();
        assert_eq!(&start, b"start");
        file.seek(SeekFrom::Start(512 * 1024)).unwrap();
        let mut hole = [1; 512];
        file.read_exact(&mut hole).unwrap();
        assert_eq!(hole, [0; 512]);
        file.seek(SeekFrom::Start(1024 * 1024)).unwrap();
        let mut tail = [0; 3];
        file.read_exact(&mut tail).unwrap();
        assert_eq!(&tail, b"end");
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let metadata = file.metadata().unwrap();
            assert!(
                metadata.blocks() * 512 < metadata.len() / 2,
                "Sparse holes were materialized"
            );
        }
    }
    #[tokio::test]
    async fn sparse_tar_duplicate_entries_do_not_overwrite_or_leave_partial_output() {
        let fixture = include_bytes!("../tests/fixtures/gnu-sparse.tar");
        let stored = tar::Header::from_byte_slice(&fixture[..512])
            .entry_size()
            .unwrap() as usize;
        let entry = &fixture[..512 + stored.div_ceil(512) * 512];
        let mut duplicate = entry.to_vec();
        duplicate.extend_from_slice(entry);
        duplicate.extend_from_slice(&[0; 1024]);
        let temp = tempfile::tempdir().unwrap();
        fs::write(temp.path().join("duplicate.tar"), duplicate).unwrap();
        let ws = workspace(temp.path());
        assert!(ws
            .operation("fsExtract", &json!({"path":"duplicate.tar"}))
            .await
            .is_err());
        assert!(!temp.path().join("duplicate").exists());
        assert!(!fs::read_dir(temp.path())
            .unwrap()
            .filter_map(Result::ok)
            .any(|entry| entry
                .file_name()
                .to_string_lossy()
                .starts_with(".vulcanus-extract-")));
    }
    #[test]
    fn watcher_debounces_and_root_change_stops_old_notifications() {
        let temp = tempfile::tempdir().unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        let ws = Workspace::new(Arc::new(move |event| {
            let _ = sender.send(event);
        }));
        ws.set_root(temp.path().to_str()).unwrap();
        ws.watch_dir("").unwrap();
        for index in 0..3 {
            fs::write(temp.path().join("file"), index.to_string()).unwrap();
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(
            receiver.recv_timeout(Duration::from_secs(3)).unwrap(),
            json!({"path":""})
        );
        assert!(receiver.recv_timeout(Duration::from_millis(250)).is_err());
        ws.set_root(None).unwrap();
        fs::write(temp.path().join("file"), "changed").unwrap();
        assert!(receiver.recv_timeout(Duration::from_millis(300)).is_err());
    }
    #[test]
    fn queued_operation_cannot_mutate_a_new_workspace() {
        use std::future::Future;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .max_blocking_threads(1)
            .build()
            .unwrap();
        runtime.block_on(async {
            let old = tempfile::tempdir().unwrap();
            let new = tempfile::tempdir().unwrap();
            let ws = workspace(old.path());
            let (release, blocked) = std::sync::mpsc::channel();
            let (started, ready) = std::sync::mpsc::channel();
            let blocker = tokio::task::spawn_blocking(move || {
                started.send(()).unwrap();
                blocked.recv().unwrap();
            });
            ready.recv().unwrap();
            let params = json!({"parent":"", "name":"unexpected.txt"});
            let mut operation = Box::pin(ws.operation("fsCreateFile", &params));
            // Poll exactly once: the operation queues behind the occupied worker.
            std::future::poll_fn(|context| {
                assert!(operation.as_mut().poll(context).is_pending());
                std::task::Poll::Ready(())
            })
            .await;
            ws.set_root(new.path().to_str()).unwrap();
            release.send(()).unwrap();
            blocker.await.unwrap();
            assert!(operation
                .await
                .unwrap_err()
                .contains("working folder changed"));
            assert!(!old.path().join("unexpected.txt").exists());
            assert!(!new.path().join("unexpected.txt").exists());
        });
    }
    #[tokio::test]
    async fn replaced_root_is_rejected_before_reads_or_mutations() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("root");
        let moved = temp.path().join("moved");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("source.txt"), "original").unwrap();
        let ws = workspace(&root);
        fs::rename(&root, &moved).unwrap();
        fs::create_dir(&root).unwrap();
        fs::write(root.join("source.txt"), "replacement").unwrap();
        fs::create_dir(root.join("dest")).unwrap();
        assert!(ws.list("").await.is_err());
        assert!(ws.absolute("source.txt").is_err());
        {
            let guard = ws.inner.root.read().unwrap();
            assert!(guard
                .as_ref()
                .unwrap()
                .open_file(&root.join("source.txt"))
                .is_err());
        }
        for (method, params) in [
            ("fsCreateFile", json!({"parent":"", "name":"new.txt"})),
            (
                "fsRename",
                json!({"path":"source.txt", "name":"renamed.txt"}),
            ),
            ("fsCopy", json!({"paths":["source.txt"], "dest":"dest"})),
            ("fsMove", json!({"paths":["source.txt"], "dest":"dest"})),
        ] {
            assert!(ws.operation(method, &params).await.is_err(), "{method}");
        }
        assert_eq!(
            fs::read_to_string(root.join("source.txt")).unwrap(),
            "replacement"
        );
        assert_eq!(
            fs::read_to_string(moved.join("source.txt")).unwrap(),
            "original"
        );
        assert!(!root.join("new.txt").exists());
        assert_eq!(fs::read_dir(root.join("dest")).unwrap().count(), 0);
        // Re-selecting explicitly establishes a new, matching descriptor identity.
        ws.set_root(root.to_str()).unwrap();
        assert!(ws.absolute("source.txt").is_ok());
    }
    #[tokio::test]
    async fn portable_drive_names_are_rejected_before_creating_or_renaming() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(temp.path().join("source.txt"), "keep").unwrap();
        let ws = workspace(temp.path());
        for method in ["fsCreateFile", "fsCreateFolder", "fsRename"] {
            assert!(ws
                .operation(
                    method,
                    &json!({"parent":"", "path":"source.txt", "name":"C:escaped.txt"})
                )
                .await
                .is_err());
        }
        assert_eq!(
            fs::read_to_string(temp.path().join("source.txt")).unwrap(),
            "keep"
        );
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 1);
    }
}
