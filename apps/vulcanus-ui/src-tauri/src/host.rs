//! Host-side supervisor for capabilities.
//!
//! On Linux the agent harness runs inside a native sandbox, and the OS
//! extends that policy to every process it spawns — including MCP servers and the
//! CLIs the agent invokes. That is why a sandboxed `uv run` cannot use a project's
//! real environment (or extras such as MLX).
//!
//! This module puts the capability process back on the host. The app starts each
//! capability itself with the user's environment; the harness only gets a small
//! bridge command that connects to a private Unix socket and forwards stdin/stdout.
//! Agent-written scripts still run in the sandbox — they keep using the harness's
//! own shell and private Python runtime.
//!
//! The bridge never names a command to run: it sends a capability id, and the
//! supervisor looks up the launch that discovery registered for that id.

use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::Result as IoResult,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex, RwLock},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
};
use tokio_util::sync::CancellationToken;

/// Hidden subcommand of the app binary used as the stdio command given to harnesses.
pub const SUBCOMMAND: &str = "__bridge";

#[derive(Debug, Serialize, Deserialize)]
struct Handshake {
    id: String,
    args: Vec<String>,
}

/// The real (host) command a capability id stands for.
#[derive(Clone, Debug)]
pub struct HostLaunch {
    pub command: PathBuf,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
}

/// One socket per running copy of the app (`bridge-<pid>.sock`): copies never take over, or delete,
/// each other's bridge, and each serves the capabilities it registered itself.
pub fn socket_path(data_dir: &Path) -> PathBuf {
    data_dir.join("bridge").join(format!("bridge-{}.sock", std::process::id()))
}

/// Sockets left by copies of the app that are no longer running (and the old shared one).
fn remove_stale_sockets(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == "bridge.sock" {
            let _ = fs::remove_file(entry.path());
            continue;
        }
        let Some(pid) = name.strip_prefix("bridge-").and_then(|n| n.strip_suffix(".sock")).and_then(|n| n.parse::<i32>().ok()) else { continue };
        if pid as u32 == std::process::id() {
            continue;
        }
        // SAFETY: signal 0 only checks whether the process exists.
        let alive = unsafe { libc::kill(pid, 0) } == 0 || std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH);
        if !alive {
            let _ = fs::remove_file(entry.path());
        }
    }
}

pub fn bridge_command() -> Result<PathBuf, String> {
    std::env::current_exe().map_err(|e| format!("Cannot locate the app executable for the host bridge: {e}"))
}

pub struct Supervisor {
    socket: PathBuf,
    launches: RwLock<HashMap<String, HostLaunch>>,
    children: Mutex<HashMap<u64, tokio::process::Child>>,
    cancel: CancellationToken,
    started: std::sync::atomic::AtomicBool,
}

impl Supervisor {
    pub fn new(data_dir: &Path, cancel: CancellationToken) -> Self {
        Self {
            socket: socket_path(data_dir),
            launches: RwLock::new(HashMap::new()),
            children: Mutex::new(HashMap::new()),
            cancel,
            started: std::sync::atomic::AtomicBool::new(false),
        }
    }

    pub fn socket(&self) -> &Path {
        &self.socket
    }

    pub fn register(&self, id: &str, launch: HostLaunch) {
        if let Ok(mut launches) = self.launches.write() {
            launches.insert(id.to_owned(), launch);
        }
    }

    /// Start accepting bridge connections. The socket directory is created here so
    /// the sandbox can be granted a path that already exists on the first turn.
    pub fn start(self: &Arc<Self>) -> Result<(), String> {
        if self.started.swap(true, std::sync::atomic::Ordering::SeqCst) {
            return Ok(());
        }
        let dir = self.socket.parent().ok_or("Bridge socket has no parent directory")?;
        fs::create_dir_all(dir).map_err(|e| format!("Cannot create host bridge directory: {e}"))?;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("Cannot protect host bridge directory: {e}"))?;
        remove_stale_sockets(dir);
        let _ = fs::remove_file(&self.socket);
        let this = self.clone();
        tauri::async_runtime::spawn(async move { this.serve().await });
        Ok(())
    }

    /// Brings the bridge back when its socket is gone (something removed it), so a run never starts
    /// without its capabilities.
    pub fn ensure_listening(self: &Arc<Self>) {
        if !self.started.load(std::sync::atomic::Ordering::SeqCst) || self.socket.exists() {
            return;
        }
        eprintln!("Host bridge socket was missing; listening again.");
        let this = self.clone();
        tauri::async_runtime::spawn(async move { this.serve().await });
    }

    pub(crate) async fn serve(self: Arc<Self>) {
        if let Some(dir) = self.socket.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let listener = match UnixListener::bind(&self.socket) {
            Ok(listener) => listener,
            Err(error) => {
                eprintln!("Host bridge cannot listen on {}: {error}", self.socket.display());
                return;
            }
        };
        // Only the app's own user may connect; the sandbox profile grants this exact path.
        let _ = fs::set_permissions(&self.socket, fs::Permissions::from_mode(0o600));
        let mut next = 0u64;
        loop {
            tokio::select! {
                _ = self.cancel.cancelled() => break,
                accepted = listener.accept() => {
                    let (stream, _) = match accepted { Ok(accepted) => accepted, Err(_) => continue };
                    next = next.wrapping_add(1);
                    let this = self.clone();
                    tokio::spawn(async move { this.serve_connection(stream, next).await });
                }
            }
        }
        let remaining: Vec<_> = self.children.lock().unwrap().drain().map(|(_, child)| child).collect();
        for mut child in remaining {
            let _ = child.kill().await;
        }
        if let Err(error) = fs::remove_file(&self.socket) {
            if error.kind() != std::io::ErrorKind::NotFound {
                eprintln!("Cannot remove host bridge socket: {error}");
            }
        }
    }

    async fn serve_connection(&self, mut stream: UnixStream, id: u64) {
        let Some(handshake) = read_handshake(&mut stream).await else { return };
        let Some(launch) = self.launches.read().unwrap().get(&handshake.id).cloned() else {
            let _ = stream.write_all(b"Unknown capability id\n").await;
            return;
        };
        let mut command = tokio::process::Command::new(&launch.command);
        command.args(&launch.args).args(&handshake.args);
        if let Some(cwd) = &launch.cwd {
            command.current_dir(cwd);
        }
        // Deliberately no env_clear: this is the host process with the user's real
        // environment (PATH, HOME, credentials, uv config and installed extras).
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit());
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                eprintln!("Host bridge cannot start {}: {error}", launch.command.display());
                let _ = stream.write_all(format!("Cannot start capability: {error}\n").as_bytes()).await;
                return;
            }
        };
        let mut to_child = child.stdin.take().expect("piped stdin");
        let mut from_child = child.stdout.take().expect("piped stdout");
        self.children.lock().unwrap().insert(id, child);

        let (mut incoming, mut outgoing) = tokio::io::split(stream);
        let feed = tokio::spawn(async move {
            let _ = tokio::io::copy(&mut incoming, &mut to_child).await;
        });
        let _ = tokio::io::copy(&mut from_child, &mut outgoing).await;
        feed.abort();
        let finished = self.children.lock().unwrap().remove(&id); // drop the std guard before awaiting
        if let Some(mut child) = finished {
            let _ = child.kill().await;
        }
    }

    /// One-shot host execution for a capability's startup context.
    pub async fn run_once(&self, id: &str, extra: &[String], timeout: Duration) -> Result<String, String> {
        let launch = self.launches.read().unwrap().get(id).cloned()
            .ok_or_else(|| format!("No host launch registered for {id}"))?;
        let mut command = tokio::process::Command::new(&launch.command);
        command.args(&launch.args).args(extra);
        if let Some(cwd) = &launch.cwd {
            command.current_dir(cwd);
        }
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        let output = tokio::time::timeout(timeout, command.output())
            .await
            .map_err(|_| format!("{id} startup context timed out"))?
            .map_err(|e| format!("Cannot run {id} on the host: {e}"))?;
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }
}

async fn read_handshake(stream: &mut UnixStream) -> Option<Handshake> {
    let mut line = Vec::new();
    let mut byte = [0u8; 1];
    while line.len() < 64 * 1024 {
        match stream.read(&mut byte).await {
            Ok(0) | Err(_) => return None,
            Ok(_) => {}
        }
        if byte[0] == b'\n' {
            break;
        }
        line.push(byte[0]);
    }
    serde_json::from_slice(&line).ok()
}

/// The process the harness starts inside the sandbox: connect and proxy stdio.
pub async fn bridge(socket: &Path, id: &str, args: Vec<String>) -> IoResult<i32> {
    let mut stream = UnixStream::connect(socket).await?;
    let handshake = serde_json::to_vec(&Handshake { id: id.into(), args })
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    stream.write_all(&handshake).await?;
    stream.write_all(b"\n").await?;
    let (mut incoming, mut outgoing) = tokio::io::split(stream);
    let feed = tokio::spawn(async move {
        let mut stdin = tokio::io::stdin();
        let _ = tokio::io::copy(&mut stdin, &mut outgoing).await;
    });
    let mut stdout = tokio::io::stdout();
    let result = tokio::io::copy(&mut incoming, &mut stdout).await;
    feed.abort();
    result.map(|_| 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_subcommand_is_hidden_and_unambiguous() {
        assert_eq!(SUBCOMMAND, "__bridge");
    }

    #[tokio::test]
    async fn handshake_rejects_arbitrary_commands() {
        // Only ids registered by discovery can ever be launched; a bridge can name
        // an id, never a command. An unknown id is answered with an error line.
        let dir = tempfile::tempdir().unwrap();
        let supervisor = Supervisor::new(dir.path(), CancellationToken::new());
        supervisor.register("vulcanus", HostLaunch {
            command: PathBuf::from("/bin/echo"),
            args: vec!["ok".into()],
            cwd: None,
        });
        assert!(supervisor.launches.read().unwrap().get("vulcanus").is_some());
        assert!(supervisor.launches.read().unwrap().get("/bin/sh").is_none());
    }

    /// Drives the real MCP server through the host bridge. Ignored by default: it
    /// needs uv, a synced apps/mcp project and the cached model-free tool catalog.
    #[tokio::test]
    #[ignore = "requires uv and a prepared apps/mcp project"]
    async fn live_host_bridge_runs_the_vulcanus_mcp() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let project = root.join("../../mcp");
        let project = fs::canonicalize(project).unwrap();
        let uv = which::which("uv")
            .or_else(|_| which::which("/opt/homebrew/bin/uv"))
            .expect("uv on PATH");
        let dir = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        let supervisor = Arc::new(Supervisor::new(dir.path(), cancel.clone()));
        supervisor.register("vulcanus", HostLaunch {
            command: uv,
            args: vec!["run".into(), "--project".into(), project.to_string_lossy().into_owned(), "vulcanus".into()],
            cwd: Some(dir.path().to_owned()),
        });
        let server = supervisor.clone();
        let task = tokio::spawn(async move { server.serve().await });
        for _ in 0..100 {
            if supervisor.socket().exists() { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let mut stream = UnixStream::connect(supervisor.socket()).await.unwrap();
        stream.write_all(b"{\"id\":\"vulcanus\",\"args\":[]}\n").await.unwrap();
        let init = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"bridge-test","version":"1"}}}
"#;
        stream.write_all(init.as_bytes()).await.unwrap();
        let mut response = String::new();
        tokio::time::timeout(Duration::from_secs(30), async {
            let mut byte = [0u8; 1];
            while !response.contains("\"serverInfo\":{\"name\":\"vulcanus\"") {
                if stream.read(&mut byte).await.unwrap_or(0) == 0 { break; }
                response.push(byte[0] as char);
            }
        }).await.expect("MCP initialize through the bridge timed out");
        assert!(response.contains("vulcanus"), "{response}");
        cancel.cancel();
        task.await.unwrap();
    }

    #[tokio::test]
    async fn supervisor_runs_only_registered_commands_and_forwards_stdio() {
        let dir = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        let supervisor = Arc::new(Supervisor::new(dir.path(), cancel.clone()));
        supervisor.register("echo", HostLaunch {
            command: PathBuf::from("/bin/echo"),
            args: vec!["from".into()],
            cwd: None,
        });
        let server = supervisor.clone();
        let task = tokio::spawn(async move { server.serve().await });
        for _ in 0..100 {
            if supervisor.socket().exists() { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }

        let mut stream = UnixStream::connect(supervisor.socket()).await.unwrap();
        stream.write_all(b"{\"id\":\"echo\",\"args\":[\"host\"]}\n").await.unwrap();
        let mut out = String::new();
        stream.read_to_string(&mut out).await.unwrap();
        assert_eq!(out.trim(), "from host");

        let mut stream = UnixStream::connect(supervisor.socket()).await.unwrap();
        stream.write_all(b"{\"id\":\"/bin/sh\",\"args\":[]}\n").await.unwrap();
        let mut out = String::new();
        stream.read_to_string(&mut out).await.unwrap();
        assert!(out.contains("Unknown capability id"));

        cancel.cancel();
        task.await.unwrap();
    }
}
