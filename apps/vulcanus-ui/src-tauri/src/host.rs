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
//!
//! Warm launches (the router and memory) outlive the turn that started them: when a
//! bridge disconnects the process is kept, and the next turn with the same launch
//! attaches to it instead of paying the start-up (and the gateway's downstream model
//! loads) again. See [`Warm`].

use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Result as IoResult,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex, RwLock},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
    sync::mpsc,
};
use tokio_util::sync::CancellationToken;

/// Set for every host process (and, through the router, its downstream servers). ONNX Runtime, loaded by the
/// model tools, the gateway's embeddings and image processing, otherwise writes a device ID and an event database
/// into the user's home; it reads this only when the process starts.
pub const HOST_ENV: [(&str, &str); 1] = [("ORT_DISABLE_TELEMETRY", "1")];

/// Hidden subcommand of the app binary used as the stdio command given to harnesses.
pub const SUBCOMMAND: &str = "__bridge";

#[derive(Debug, Serialize, Deserialize)]
struct Handshake {
    id: String,
    args: Vec<String>,
    /// The connection takes bridge frames: stdout, stderr and the exit status (every bridge of
    /// this app asks for them; a plain stream otherwise).
    #[serde(default)]
    framed: bool,
}

/// The bridge's framing, so a CLI's errors and exit status reach the agent:
/// `[channel][u32 big-endian length][payload]`, channel 1 stdout, 2 stderr and 3 the exit
/// status (an i32, big-endian), sent last. Mirrors `BridgeFrame` in the Swift app.
const FRAME_STDOUT: u8 = 1;
const FRAME_STDERR: u8 = 2;
const FRAME_EXIT: u8 = 3;

fn frame(channel: u8, payload: &[u8]) -> Vec<u8> {
    let mut data = Vec::with_capacity(5 + payload.len());
    data.push(channel);
    data.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    data.extend_from_slice(payload);
    data
}

/// Copies a pipe to the connection's writer as frames of one channel until it ends.
async fn pump_frames(mut from: impl tokio::io::AsyncRead + Unpin, channel: u8, to: mpsc::UnboundedSender<Vec<u8>>) {
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        match from.read(&mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if to.send(frame(channel, &buffer[..n])).is_err() {
                    break;
                }
            }
        }
    }
}

/// The real (host) command a capability id stands for.
#[derive(Clone, Debug)]
pub struct HostLaunch {
    pub command: PathBuf,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
    /// Added to the host environment (values from Settings, such as an API key).
    pub env: std::collections::BTreeMap<String, String>,
    /// Keep the process between turns (MCP servers that are cheap to keep and slow to
    /// start: the router and memory). Never for CLIs.
    pub warm: bool,
}

/// Seconds an unattached warm process is kept (`VULCANUS_WARM_SECONDS`, default 600; 0 turns
/// warm processes off).
fn warm_seconds() -> u64 {
    std::env::var("VULCANUS_WARM_SECONDS").ok().and_then(|v| v.trim().parse().ok()).unwrap_or(600)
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
    /// Warm processes by launch key (see [`warm_key`]).
    warm: Mutex<HashMap<String, Arc<Warm>>>,
    cancel: CancellationToken,
    started: std::sync::atomic::AtomicBool,
}

impl Supervisor {
    pub fn new(data_dir: &Path, cancel: CancellationToken) -> Self {
        Self {
            socket: socket_path(data_dir),
            launches: RwLock::new(HashMap::new()),
            children: Mutex::new(HashMap::new()),
            warm: Mutex::new(HashMap::new()),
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
        let warm: Vec<_> = self.warm.lock().unwrap().drain().map(|(_, warm)| warm).collect();
        for warm in warm {
            warm.kill().await;
        }
        if let Err(error) = fs::remove_file(&self.socket) {
            if error.kind() != std::io::ErrorKind::NotFound {
                eprintln!("Cannot remove host bridge socket: {error}");
            }
        }
    }

    async fn serve_connection(&self, mut stream: UnixStream, id: u64) {
        let Some(handshake) = read_handshake(&mut stream).await else { return };
        let framed = handshake.framed;
        let failure = |message: String| {
            let line = format!("{message}\n").into_bytes();
            if framed { [frame(FRAME_STDERR, &line), frame(FRAME_EXIT, &1i32.to_be_bytes())].concat() } else { line }
        };
        let Some(launch) = self.launches.read().unwrap().get(&handshake.id).cloned() else {
            let _ = stream.write_all(&failure("Unknown capability id".into())).await;
            return;
        };
        if launch.warm && warm_seconds() > 0 {
            match self.attach_warm(&handshake, &launch).await {
                Ok(Some((warm, session, output))) => return serve_warm(stream, warm, session, output, framed).await,
                Ok(None) => {} // the warm process is serving another turn: this one gets its own
                Err(error) => {
                    eprintln!("Host bridge cannot start {}: {error}", launch.command.display());
                    let _ = stream.write_all(&failure(format!("Cannot start capability: {error}"))).await;
                    return;
                }
            }
        }
        let mut command = tokio::process::Command::new(&launch.command);
        command.args(&launch.args).args(&handshake.args).envs(HOST_ENV).envs(&launch.env);
        if let Some(cwd) = &launch.cwd {
            command.current_dir(cwd);
        }
        // Deliberately no env_clear: this is the host process with the user's real
        // environment (PATH, HOME, credentials, uv config and installed extras).
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(if framed { Stdio::piped() } else { Stdio::inherit() });
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                eprintln!("Host bridge cannot start {}: {error}", launch.command.display());
                let _ = stream.write_all(&failure(format!("Cannot start capability: {error}"))).await;
                return;
            }
        };
        let mut to_child = child.stdin.take().expect("piped stdin");
        let mut from_child = child.stdout.take().expect("piped stdout");
        let errors = child.stderr.take();
        self.children.lock().unwrap().insert(id, child);
        if let Some(errors) = errors {
            return self.serve_framed(stream, id, to_child, from_child, errors).await;
        }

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

    /// A framed one-shot process (a CLI call): stdout and stderr as frames, then its exit status.
    async fn serve_framed(
        &self,
        stream: UnixStream,
        id: u64,
        mut to_child: tokio::process::ChildStdin,
        from_child: tokio::process::ChildStdout,
        errors: tokio::process::ChildStderr,
    ) {
        let (mut incoming, mut outgoing) = stream.into_split();
        let feed = tokio::spawn(async move {
            let _ = tokio::io::copy(&mut incoming, &mut to_child).await;
        });
        let (frames, mut queue) = mpsc::unbounded_channel::<Vec<u8>>();
        let writer = tokio::spawn(async move {
            while let Some(data) = queue.recv().await {
                if outgoing.write_all(&data).await.is_err() {
                    break;
                }
            }
            let _ = outgoing.shutdown().await;
        });
        tokio::join!(pump_frames(from_child, FRAME_STDOUT, frames.clone()), pump_frames(errors, FRAME_STDERR, frames.clone()));
        // Both outputs are closed: the process has ended (or closed them, which a CLI never does).
        let finished = self.children.lock().unwrap().remove(&id); // drop the std guard before awaiting
        if let Some(mut child) = finished {
            use std::os::unix::process::ExitStatusExt;
            let code = match child.wait().await {
                Ok(status) => status.code().unwrap_or_else(|| 128 + status.signal().unwrap_or(0)),
                Err(_) => 1,
            };
            let _ = frames.send(frame(FRAME_EXIT, &code.to_be_bytes()));
        }
        drop(frames);
        let _ = writer.await;
        feed.abort();
    }

    /// Attaches a connection to the warm process for this launch, starting one if there is
    /// none. `Ok(None)` when it is busy with another connection.
    async fn attach_warm(
        &self,
        handshake: &Handshake,
        launch: &HostLaunch,
    ) -> Result<Option<(Arc<Warm>, u64, mpsc::UnboundedReceiver<Vec<u8>>)>, String> {
        let key = warm_key(&handshake.id, launch, &handshake.args);
        let existing = self.warm.lock().unwrap().get(&key).cloned();
        if let Some(warm) = existing {
            if !warm.exited() {
                return Ok(warm.attach().map(|(session, output)| (warm, session, output)));
            }
        }
        let mut command = tokio::process::Command::new(&launch.command);
        command.args(&launch.args).args(&handshake.args).envs(HOST_ENV).envs(&launch.env).kill_on_drop(true);
        if let Some(cwd) = &launch.cwd {
            command.current_dir(cwd);
        }
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit());
        let mut child = command.spawn().map_err(|e| e.to_string())?;
        let stdin = child.stdin.take().expect("piped stdin");
        let stdout = child.stdout.take().expect("piped stdout");
        let warm = Arc::new(Warm::new(handshake.id.clone(), child, stdin));
        let replaced: Vec<Arc<Warm>> = {
            let mut table = self.warm.lock().unwrap();
            // One warm process per capability: a changed launch (settings, enabled tools) replaces it.
            let stale: Vec<String> = table.iter().filter(|(k, w)| **k != key && w.capability == handshake.id).map(|(k, _)| k.clone()).collect();
            let mut replaced: Vec<Arc<Warm>> = stale.iter().filter_map(|k| table.remove(k)).collect();
            if let Some(previous) = table.insert(key.clone(), warm.clone()) {
                replaced.push(previous);
            }
            replaced
        };
        for old in replaced {
            if !old.attached() {
                old.kill().await;
            }
        }
        let reader = warm.clone();
        tokio::spawn(async move { reader.pump(stdout).await });
        Ok(warm.attach().map(|(session, output)| (warm, session, output)))
    }

    /// One-shot host execution for a capability's startup context.
    pub async fn run_once(&self, id: &str, extra: &[String], timeout: Duration) -> Result<String, String> {
        let launch = self.launches.read().unwrap().get(id).cloned()
            .ok_or_else(|| format!("No host launch registered for {id}"))?;
        let mut command = tokio::process::Command::new(&launch.command);
        command.args(&launch.args).args(extra).envs(HOST_ENV).envs(&launch.env);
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

/// The `_meta` key with which a server stamps the `subscriptions/listen` request (MCP 2026-07-28)
/// on its acknowledgement, the notifications of that stream and its closing result.
const SUBSCRIPTION_ID: &str = "io.modelcontextprotocol/subscriptionId";

/// Gives a server message's subscription stamp back the client's own request id: `Some(true)` when
/// it was restored, `Some(false)` when there is none, `None` when it names an earlier connection's
/// request (the message must be dropped, like a late response). Mirrors `restoreSubscriptionID`.
fn restore_subscription_id(container: Option<&mut serde_json::Value>, prefix: &str) -> Option<bool> {
    let Some(meta) = container.and_then(|c| c.get_mut("_meta")).and_then(|m| m.as_object_mut()) else { return Some(false) };
    let Some(tagged) = meta.get(SUBSCRIPTION_ID).and_then(|v| v.as_str()).map(str::to_owned) else { return Some(false) };
    if !is_warm_tag(&tagged) {
        return Some(false);
    }
    let original = tagged.strip_prefix(prefix).and_then(|o| serde_json::from_str::<serde_json::Value>(o).ok())?;
    meta.insert(SUBSCRIPTION_ID.into(), original);
    Some(true)
}

/// `w<session>:<original id>`, as `send` rewrites request ids.
fn is_warm_tag(value: &str) -> bool {
    value.strip_prefix('w').and_then(|rest| rest.split_once(':')).is_some_and(|(digits, _)| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
}

/// What makes two launches the same process: everything that reaches it. A `--config` file is
/// compared by content, because the router's config is written to a new path every turn.
fn warm_key(id: &str, launch: &HostLaunch, extra: &[String]) -> String {
    let mut args: Vec<String> = Vec::new();
    let mut all = launch.args.iter().chain(extra.iter());
    while let Some(arg) = all.next() {
        args.push(arg.clone());
        if arg == "--config" {
            if let Some(path) = all.next() {
                args.push(fs::read_to_string(path).unwrap_or_else(|_| path.clone()));
            }
        }
    }
    serde_json::json!([id, launch.command, args, launch.cwd, launch.env]).to_string()
}

/// A kept MCP server process and the one connection attached to it.
///
/// Messages are framed by line (MCP stdio is newline-delimited JSON), so a client that
/// disconnects mid-message never leaves half a line in the server. Request ids from each
/// connection are rewritten to `w<session>:<original id>`, so a late answer to a request of a
/// connection that has gone is dropped rather than delivered to the next one; requests still
/// pending when a connection goes are cancelled.
struct Warm {
    capability: String,
    child: tokio::sync::Mutex<tokio::process::Child>,
    stdin: tokio::sync::Mutex<tokio::process::ChildStdin>,
    state: Mutex<WarmState>,
}

#[derive(Default)]
struct WarmState {
    session: u64,
    client: Option<mpsc::UnboundedSender<Vec<u8>>>,
    pending: HashSet<String>,
    exited: bool,
}

impl Warm {
    fn new(capability: String, child: tokio::process::Child, stdin: tokio::process::ChildStdin) -> Self {
        Self { capability, child: tokio::sync::Mutex::new(child), stdin: tokio::sync::Mutex::new(stdin), state: Mutex::new(WarmState::default()) }
    }

    fn exited(&self) -> bool {
        self.state.lock().unwrap().exited
    }

    fn attached(&self) -> bool {
        self.state.lock().unwrap().client.is_some()
    }

    /// Claims the process for a new connection; `None` while another one holds it.
    fn attach(&self) -> Option<(u64, mpsc::UnboundedReceiver<Vec<u8>>)> {
        let mut state = self.state.lock().unwrap();
        if state.client.is_some() || state.exited {
            return None;
        }
        let (sender, receiver) = mpsc::unbounded_channel();
        state.session += 1;
        state.client = Some(sender);
        state.pending.clear();
        Some((state.session, receiver))
    }

    /// Forwards one client line to the server, rewriting request ids.
    async fn send(&self, session: u64, line: &[u8]) -> std::io::Result<()> {
        let mut out = line.to_vec();
        if let Ok(serde_json::Value::Object(mut message)) = serde_json::from_slice::<serde_json::Value>(line) {
            let is_request = message.contains_key("method");
            if is_request {
                if let Some(id) = message.get("id").cloned() {
                    let tagged = format!("w{session}:{id}");
                    self.state.lock().unwrap().pending.insert(tagged.clone());
                    message.insert("id".into(), tagged.into());
                }
                if message.get("method").and_then(|m| m.as_str()) == Some("notifications/cancelled") {
                    if let Some(params) = message.get_mut("params").and_then(|p| p.as_object_mut()) {
                        if let Some(id) = params.get("requestId").cloned() {
                            params.insert("requestId".into(), format!("w{session}:{id}").into());
                        }
                    }
                }
            }
            out = serde_json::to_vec(&message).unwrap_or(out);
            out.push(b'\n');
        }
        if !out.ends_with(b"\n") {
            out.push(b'\n');
        }
        self.stdin.lock().await.write_all(&out).await
    }

    /// Routes one server line to the attached connection, restoring its request id.
    fn deliver(&self, line: Vec<u8>) {
        let mut state = self.state.lock().unwrap();
        let Some(client) = state.client.clone() else { return };
        let mut out = line;
        if let Ok(serde_json::Value::Object(mut message)) = serde_json::from_slice::<serde_json::Value>(&out) {
            let prefix = format!("w{}:", state.session);
            let changed = if !message.contains_key("method") {
                // A response: only to the connection whose request it answers.
                let Some(tagged) = message.get("id").and_then(|id| id.as_str()).map(str::to_owned) else { return };
                let Some(original) = tagged.strip_prefix(&prefix) else { return };
                let Ok(id) = serde_json::from_str::<serde_json::Value>(original) else { return };
                state.pending.remove(&tagged);
                message.insert("id".into(), id);
                if restore_subscription_id(message.get_mut("result"), &prefix).is_none() {
                    return;
                }
                true
            } else {
                // Notifications on a `subscriptions/listen` stream name the listen request by id.
                match restore_subscription_id(message.get_mut("params"), &prefix) {
                    None => return,
                    Some(restored) => restored,
                }
            };
            if changed {
                out = serde_json::to_vec(&message).unwrap_or_default();
                out.push(b'\n');
            }
        }
        let _ = client.send(out);
    }

    /// Lets the connection go; requests it left pending are cancelled. The process is stopped
    /// if nothing attaches within the warm TTL.
    async fn detach(self: &Arc<Self>, session: u64) {
        let pending: Vec<String> = {
            let mut state = self.state.lock().unwrap();
            if state.session != session {
                return;
            }
            state.client = None;
            state.pending.drain().collect()
        };
        for id in pending {
            let cancel = serde_json::json!({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": id, "reason": "The client disconnected"}});
            let mut line = cancel.to_string().into_bytes();
            line.push(b'\n');
            if self.stdin.lock().await.write_all(&line).await.is_err() {
                break;
            }
        }
        let this = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(warm_seconds())).await;
            let idle = { let state = this.state.lock().unwrap(); state.session == session && state.client.is_none() };
            if idle {
                this.kill().await;
            }
        });
    }

    async fn kill(&self) {
        self.state.lock().unwrap().exited = true;
        let _ = self.child.lock().await.kill().await;
    }

    /// Reads the server's stdout for its whole life.
    async fn pump(self: Arc<Self>, stdout: tokio::process::ChildStdout) {
        let mut reader = BufReader::new(stdout);
        let mut line = Vec::new();
        loop {
            line.clear();
            match reader.read_until(b'\n', &mut line).await {
                Ok(0) | Err(_) => break,
                Ok(_) => self.deliver(line.clone()),
            }
        }
        let mut state = self.state.lock().unwrap();
        state.exited = true;
        state.client = None; // ends the attached connection
    }
}

async fn serve_warm(stream: UnixStream, warm: Arc<Warm>, session: u64, mut output: mpsc::UnboundedReceiver<Vec<u8>>, framed: bool) {
    let (incoming, mut outgoing) = stream.into_split();
    let writer = tokio::spawn(async move {
        while let Some(line) = output.recv().await {
            let data = if framed { frame(FRAME_STDOUT, &line) } else { line };
            if outgoing.write_all(&data).await.is_err() {
                break;
            }
        }
        let _ = outgoing.shutdown().await;
    });
    let mut reader = BufReader::new(incoming);
    let mut line = Vec::new();
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line).await {
            Ok(0) | Err(_) => break,
            Ok(_) if !line.ends_with(b"\n") => break, // cut off mid-message: drop it
            Ok(_) => {
                if warm.send(session, &line).await.is_err() {
                    break;
                }
            }
        }
    }
    warm.detach(session).await;
    let _ = writer.await;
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
    let handshake = serde_json::to_vec(&Handshake { id: id.into(), args, framed: true })
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    stream.write_all(&handshake).await?;
    stream.write_all(b"\n").await?;
    let (mut incoming, mut outgoing) = tokio::io::split(stream);
    let feed = tokio::spawn(async move {
        let mut stdin = tokio::io::stdin();
        let _ = tokio::io::copy(&mut stdin, &mut outgoing).await;
        let _ = outgoing.shutdown().await;
    });
    let (mut stdout, mut stderr) = (tokio::io::stdout(), tokio::io::stderr());
    let mut header = [0u8; 5];
    // An MCP server's connection ends without a status.
    let mut code = 0;
    while incoming.read_exact(&mut header).await.is_ok() {
        let length = u32::from_be_bytes([header[1], header[2], header[3], header[4]]) as usize;
        let mut payload = vec![0u8; length];
        if incoming.read_exact(&mut payload).await.is_err() {
            break;
        }
        match header[0] {
            FRAME_STDOUT => {
                stdout.write_all(&payload).await?;
                stdout.flush().await?;
            }
            FRAME_STDERR => {
                stderr.write_all(&payload).await?;
                stderr.flush().await?;
            }
            FRAME_EXIT if length == 4 => {
                code = i32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
                break;
            }
            _ => {}
        }
    }
    feed.abort();
    Ok(code)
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
            env: Default::default(),
            warm: false,
        });
        assert!(supervisor.launches.read().unwrap().get("vulcanus").is_some());
        assert!(supervisor.launches.read().unwrap().get("/bin/sh").is_none());
    }

    /// A line-echoing stand-in for an MCP server: answers every request with its own pid,
    /// `late` after 300 ms, and acknowledges `subscriptions/listen` stamped with its id.
    const FAKE_SERVER: &str = r#"while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -nE 's/.*"id":("[^"]*"|[0-9]+).*/\1/p')
  [ -z "$id" ] && continue
  case "$line" in
    *'"late"'*) (sleep 0.3; echo "{\"jsonrpc\":\"2.0\",\"id\":$id,\"result\":{\"late\":true}}") & ;;
    *'"subscriptions/listen"'*) echo "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/subscriptions/acknowledged\",\"params\":{\"_meta\":{\"io.modelcontextprotocol/subscriptionId\":$id}}}" ;;
    *) echo "{\"jsonrpc\":\"2.0\",\"id\":$id,\"result\":{\"pid\":$$}}" ;;
  esac
done"#;

    async fn connect(supervisor: &Supervisor, id: &str) -> BufReader<UnixStream> {
        let mut stream = UnixStream::connect(supervisor.socket()).await.unwrap();
        stream.write_all(format!("{{\"id\":\"{id}\",\"args\":[]}}\n").as_bytes()).await.unwrap();
        BufReader::new(stream)
    }

    async fn request(client: &mut BufReader<UnixStream>, id: u64, method: &str) {
        let line = format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"method\":\"{method}\"}}\n");
        client.get_mut().write_all(line.as_bytes()).await.unwrap();
    }

    async fn reply(client: &mut BufReader<UnixStream>) -> Option<serde_json::Value> {
        let mut line = String::new();
        match tokio::time::timeout(Duration::from_millis(700), client.read_line(&mut line)).await {
            Ok(Ok(n)) if n > 0 => serde_json::from_str(&line).ok(),
            _ => None,
        }
    }

    #[tokio::test]
    async fn warm_processes_outlive_a_connection_and_never_leak_answers_between_them() {
        let dir = tempfile::tempdir().unwrap();
        let supervisor = Arc::new(Supervisor::new(dir.path(), CancellationToken::new()));
        supervisor.register("memory", HostLaunch {
            command: PathBuf::from("/bin/sh"),
            args: vec!["-c".into(), FAKE_SERVER.into()],
            cwd: None,
            env: Default::default(),
            warm: true,
        });
        let server = supervisor.clone();
        tokio::spawn(async move { server.serve().await });
        for _ in 0..100 {
            if supervisor.socket().exists() { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }

        let mut first = connect(&supervisor, "memory").await;
        request(&mut first, 1, "ping").await;
        let answer = reply(&mut first).await.expect("first answer");
        assert_eq!(answer["id"], 1, "the client sees its own id, not the rewritten one");
        let pid = answer["result"]["pid"].clone();
        request(&mut first, 2, "late").await;
        drop(first); // gone before the late answer

        let mut second = connect(&supervisor, "memory").await;
        request(&mut second, 2, "ping").await;
        let answer = reply(&mut second).await.expect("second answer");
        assert_eq!(answer["id"], 2);
        assert_eq!(answer["result"]["pid"], pid, "the same process served the second connection");
        assert!(reply(&mut second).await.is_none(), "the first connection's late answer is dropped");

        // Busy: a concurrent connection gets a process of its own.
        let mut third = connect(&supervisor, "memory").await;
        request(&mut third, 1, "ping").await;
        let answer = reply(&mut third).await.expect("third answer");
        assert_ne!(answer["result"]["pid"], pid);
        supervisor.cancel.cancel();
    }

    /// MCP 2026-07-28 stamps a listen stream's notifications with the listen request's id: the
    /// client must get its own id back, or it never sees the acknowledgement (OpenCode then drops
    /// the server's tools).
    #[tokio::test]
    async fn warm_processes_restore_the_subscription_id_on_listen_notifications() {
        let dir = tempfile::tempdir().unwrap();
        let supervisor = Arc::new(Supervisor::new(dir.path(), CancellationToken::new()));
        supervisor.register("memory", HostLaunch {
            command: PathBuf::from("/bin/sh"),
            args: vec!["-c".into(), FAKE_SERVER.into()],
            cwd: None,
            env: Default::default(),
            warm: true,
        });
        let server = supervisor.clone();
        tokio::spawn(async move { server.serve().await });
        for _ in 0..100 {
            if supervisor.socket().exists() { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let mut client = connect(&supervisor, "memory").await;
        request(&mut client, 7, "subscriptions/listen").await;
        let ack = reply(&mut client).await.expect("acknowledgement");
        assert_eq!(ack["method"], "notifications/subscriptions/acknowledged");
        assert_eq!(ack["params"]["_meta"][SUBSCRIPTION_ID], 7);
        supervisor.cancel.cancel();
    }

    #[test]
    fn subscription_stamps_of_earlier_connections_are_dropped() {
        let stamped = |id: serde_json::Value| serde_json::json!({"_meta": {SUBSCRIPTION_ID: id}});
        let mut mine = stamped("w2:\"abc\"".into());
        assert_eq!(restore_subscription_id(Some(&mut mine), "w2:"), Some(true));
        assert_eq!(mine["_meta"][SUBSCRIPTION_ID], "abc");
        assert_eq!(restore_subscription_id(Some(&mut stamped("w1:5".into())), "w2:"), None);
        assert_eq!(restore_subscription_id(Some(&mut stamped("weekly".into())), "w2:"), Some(false));
        assert_eq!(restore_subscription_id(Some(&mut serde_json::json!({"level": "info"})), "w2:"), Some(false));
        assert_eq!(restore_subscription_id(None, "w2:"), Some(false));
    }

    /// Reads every frame of a framed connection: stdout, stderr and the exit status.
    async fn read_frames(stream: &mut UnixStream) -> (String, String, Option<i32>) {
        let (mut out, mut err, mut status) = (Vec::new(), Vec::new(), None);
        let mut header = [0u8; 5];
        while stream.read_exact(&mut header).await.is_ok() {
            let mut payload = vec![0u8; u32::from_be_bytes([header[1], header[2], header[3], header[4]]) as usize];
            stream.read_exact(&mut payload).await.unwrap();
            match header[0] {
                FRAME_STDOUT => out.extend(payload),
                FRAME_STDERR => err.extend(payload),
                FRAME_EXIT => status = Some(i32::from_be_bytes(payload.try_into().unwrap())),
                _ => {}
            }
            if status.is_some() {
                break;
            }
        }
        (String::from_utf8(out).unwrap(), String::from_utf8(err).unwrap(), status)
    }

    /// Agents must see a CLI's errors and exit status, not only its stdout.
    #[tokio::test]
    async fn framed_connections_carry_stderr_and_the_exit_status() {
        let dir = tempfile::tempdir().unwrap();
        let supervisor = Arc::new(Supervisor::new(dir.path(), CancellationToken::new()));
        supervisor.register("cli", HostLaunch {
            command: PathBuf::from("/bin/sh"),
            args: vec!["-c".into(), "cat; echo out; echo err >&2; exit 3".into()],
            cwd: None,
            env: Default::default(),
            warm: false,
        });
        supervisor.register("memory", HostLaunch {
            command: PathBuf::from("/bin/sh"),
            args: vec!["-c".into(), FAKE_SERVER.into()],
            cwd: None,
            env: Default::default(),
            warm: true,
        });
        let server = supervisor.clone();
        tokio::spawn(async move { server.serve().await });
        for _ in 0..100 {
            if supervisor.socket().exists() { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let mut stream = UnixStream::connect(supervisor.socket()).await.unwrap();
        stream.write_all(b"{\"id\":\"cli\",\"args\":[],\"framed\":true}\nin\n").await.unwrap();
        stream.shutdown().await.unwrap();
        assert_eq!(read_frames(&mut stream).await, ("in\nout\n".into(), "err\n".into(), Some(3)));

        let mut stream = UnixStream::connect(supervisor.socket()).await.unwrap();
        stream.write_all(b"{\"id\":\"nope\",\"args\":[],\"framed\":true}\n").await.unwrap();
        assert_eq!(read_frames(&mut stream).await, (String::new(), "Unknown capability id\n".into(), Some(1)));

        // A warm MCP server answers in stdout frames.
        let mut stream = UnixStream::connect(supervisor.socket()).await.unwrap();
        stream.write_all(b"{\"id\":\"memory\",\"args\":[],\"framed\":true}\n{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"ping\"}\n").await.unwrap();
        let mut header = [0u8; 5];
        stream.read_exact(&mut header).await.unwrap();
        assert_eq!(header[0], FRAME_STDOUT);
        let mut payload = vec![0u8; u32::from_be_bytes([header[1], header[2], header[3], header[4]]) as usize];
        stream.read_exact(&mut payload).await.unwrap();
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&payload).unwrap()["id"], 4);
        supervisor.cancel.cancel();
    }

    #[test]
    fn warm_keys_compare_the_config_by_content() {
        let dir = tempfile::tempdir().unwrap();
        let (a, b, c) = (dir.path().join("a.json"), dir.path().join("b.json"), dir.path().join("c.json"));
        fs::write(&a, "{\"mcpServers\":{}}").unwrap();
        fs::write(&b, "{\"mcpServers\":{}}").unwrap();
        fs::write(&c, "{\"mcpServers\":{\"x\":{}}}").unwrap();
        let launch = |path: &Path| HostLaunch {
            command: PathBuf::from("/bin/gateway"),
            args: vec!["--config".into(), path.to_string_lossy().into_owned()],
            cwd: None,
            env: Default::default(),
            warm: true,
        };
        assert_eq!(warm_key("r", &launch(&a), &[]), warm_key("r", &launch(&b), &[]));
        assert_ne!(warm_key("r", &launch(&a), &[]), warm_key("r", &launch(&c), &[]));
        let mut keyed = launch(&a);
        keyed.env.insert("DESERT_ANT_API_KEY".into(), "k".into());
        assert_ne!(warm_key("r", &launch(&a), &[]), warm_key("r", &keyed, &[]));
    }

    /// Drives the real model server through the host bridge. Ignored by default: it
    /// needs bun and an installed apps/models project (`bun install` at the repo root).
    #[tokio::test]
    #[ignore = "requires bun and an installed apps/models project"]
    async fn live_host_bridge_runs_the_vulcanus_mcp() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let project = root.join("../../models");
        let project = fs::canonicalize(project).unwrap();
        let bun = which::which("bun")
            .or_else(|_| which::which(format!("{}/.bun/bin/bun", std::env::var("HOME").unwrap_or_default())))
            .expect("bun on PATH");
        let dir = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        let supervisor = Arc::new(Supervisor::new(dir.path(), cancel.clone()));
        supervisor.register("vulcanus", HostLaunch {
            command: bun,
            args: vec!["run".into(), project.join("src/index.ts").to_string_lossy().into_owned()],
            cwd: Some(dir.path().to_owned()),
            env: Default::default(),
            warm: false,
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
            env: Default::default(),
            warm: false,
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
