use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    process::Stdio,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    sync::{mpsc, oneshot, watch, Mutex as AsyncMutex, OnceCell},
};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
pub(super) struct Environment {
    path: OnceCell<String>,
    resource_dir: Option<PathBuf>,
}
impl Environment {
    pub fn new(resource_dir: PathBuf) -> Self {
        Self {
            path: OnceCell::new(),
            resource_dir: Some(resource_dir),
        }
    }
    pub async fn path(&self) -> &str {
        self.path
            .get_or_init(|| async {
                let fallback = std::env::var("PATH").unwrap_or_default();
                let shell = std::env::var("SHELL")
                    .ok()
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "/bin/sh".into());
                let mut cmd = Command::new(shell);
                if let Some(home) = dirs::home_dir() {
                    cmd.current_dir(home);
                }
                cmd.args(["-ilc", "printf \"__VPATH__%s__VEND__\" \"$PATH\""])
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null());
                let Ok(mut child) = spawn_group(&mut cmd) else {
                    return resolve_version_manager_shims(&fallback).await;
                };
                let mut stdout = child.0.stdout.take().unwrap();
                let mut bytes = vec![];
                let result = tokio::time::timeout(Duration::from_secs(5), async {
                    stdout.read_to_end(&mut bytes).await?;
                    child.0.wait().await
                })
                .await;
                child.cleanup().await;
                if !matches!(result, Ok(Ok(_))) {
                    return resolve_version_manager_shims(&fallback).await;
                }
                let out = String::from_utf8_lossy(&bytes);
                let Some(path) = out
                    .split_once("__VPATH__")
                    .and_then(|(_, s)| s.split_once("__VEND__"))
                    .map(|(p, _)| p)
                else {
                    return resolve_version_manager_shims(&fallback).await;
                };
                if path.is_empty() {
                    return resolve_version_manager_shims(&fallback).await;
                }
                let mut parts = vec![];
                for p in path
                    .split(':')
                    .chain(fallback.split(':'))
                    .filter(|p| !p.is_empty())
                {
                    if !parts.contains(&p) {
                        parts.push(p);
                    }
                }
                resolve_version_manager_shims(&parts.join(":")).await
            })
            .await
    }
    pub async fn which(&self, bin: &str) -> Option<PathBuf> {
        if bin == "uv" {
            if let Some(resource) = &self.resource_dir {
                let bundled = resource.join("sandbox-runtime/uv");
                if bundled.is_file() {
                    return Some(bundled);
                }
            }
        }
        self.which_host(bin).await
    }
    /// Resolve on the user's login PATH first. Host-run capabilities need a real uv
    /// that can sync their project (and its extras); fall back to the bundled one
    /// only when the user has none on PATH (packaged installs).
    pub async fn which_host(&self, bin: &str) -> Option<PathBuf> {
        let found = which::which_in(
            bin,
            Some(self.path().await),
            std::env::current_dir().unwrap_or_default(),
        )
        .ok();
        // The app's own pinned runtimes (packaged Linux builds) when the user has none.
        if found.is_some() || !matches!(bin, "uv" | "bun") {
            return found;
        }
        self.resource_dir.as_ref()
            .map(|resource| resource.join("sandbox-runtime").join(bin))
            .filter(|bundled| bundled.is_file())
    }
    /// The app's resource folder (bundled skills, manifests, runtimes and apps).
    pub fn resource_dir(&self) -> Option<&std::path::Path> {
        self.resource_dir.as_deref()
    }
    pub async fn command(&self, bin: impl AsRef<std::ffi::OsStr>) -> Command {
        let mut cmd = Command::new(bin);
        cmd.env("PATH", self.path().await);
        cmd
    }
    pub async fn require(&self, bin: &str) -> Result<PathBuf, String> {
        self.which(bin)
            .await
            .ok_or_else(|| format!("`{bin}` was not found on PATH"))
    }
}

/// Resolve dispatch shims while host tool-manager configuration is available;
/// the actual harness never needs that configuration or host HOME in its sandbox.
async fn resolve_version_manager_shims(path: &str) -> String {
    let mut directories = Vec::new();
    for bin in ["claude", "codex", "opencode", "node", "bun", "uv"] {
        let Ok(shim) = which::which_in(bin, Some(path), "/") else { continue; };
        let Ok(manager) = std::fs::canonicalize(&shim) else { continue; };
        if manager.file_name() != Some(std::ffi::OsStr::new("mise")) { continue; }
        let mut command = Command::new(manager);
        if let Some(home) = dirs::home_dir() {
            command.current_dir(home);
        }
        command.args(["which", bin]).env("PATH", path);
        let Ok(result) = capture(command, 5, &CancellationToken::new(), Some(16 * 1024)).await else { continue; };
        if result.code != Some(0) { continue; }
        let program = PathBuf::from(result.stdout.trim());
        if !program.is_absolute() || !program.is_file() { continue; }
        if let Some(parent) = program.parent() {
            let directory = parent.to_string_lossy().into_owned();
            if !directories.contains(&directory) { directories.push(directory); }
        }
    }
    for directory in path.split(':').filter(|directory| !directory.is_empty()) {
        if !directories.iter().any(|known| known == directory) { directories.push(directory.to_owned()); }
    }
    directories.join(":")
}

/// Every owned process gets its own group, so stopping the CLI also stops MCP children.
/// The wrapper's fallback kills the group even if its future is dropped on cancellation.
pub(super) struct GroupChild(pub Child, Option<u32>);
pub(super) fn spawn_group(cmd: &mut Command) -> Result<GroupChild, String> {
    #[cfg(unix)]
    {
        cmd.process_group(0);
    }
    cmd.kill_on_drop(true);
    let child = cmd.spawn().map_err(|e| e.to_string())?;
    let id = child.id();
    Ok(GroupChild(child, id))
}
impl GroupChild {
    fn kill_group(&self) {
        #[cfg(unix)]
        if let Some(id) = self.1 {
            unsafe {
                libc::kill(-(id as i32), libc::SIGKILL);
            }
        }
        #[cfg(windows)]
        if let Some(id) = self.1 {
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &id.to_string(), "/T", "/F"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn();
        }
    }
    pub async fn cleanup(&mut self) {
        self.kill_group();
        let _ = self.0.start_kill();
        let _ = self.0.wait().await;
        self.1 = None;
    }
}
impl Drop for GroupChild {
    fn drop(&mut self) {
        self.kill_group();
        let _ = self.0.start_kill();
    }
}

pub(super) struct Capture {
    pub stdout: String,
    pub stderr: String,
    pub code: Option<i32>,
}
pub(super) async fn capture(
    mut command: Command,
    seconds: u64,
    cancel: &CancellationToken,
    limit: Option<usize>,
) -> Result<Capture, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = spawn_group(&mut command)?;
    let stdout = child.0.stdout.take().unwrap();
    let stderr = child.0.stderr.take().unwrap();
    let result = tokio::select! {
        biased;
        _=cancel.cancelled()=>Err("Cancelled".into()),
        _=tokio::time::sleep(Duration::from_secs(seconds))=>Err("Timed out".into()),
        result=async {
            let (out,err,status)=tokio::try_join!(read_bounded(stdout,limit),capture_stderr(stderr,limit.is_some()),async {child.0.wait().await.map_err(|e|e.to_string())})?;
            Ok(Capture{stdout:out,stderr:err,code:status.code()})
        }=>result,
    };
    child.cleanup().await;
    result
}
async fn capture_stderr(
    mut stream: impl AsyncRead + Unpin,
    discard: bool,
) -> Result<String, String> {
    if discard {
        tokio::io::copy(&mut stream, &mut tokio::io::sink())
            .await
            .map_err(|e| e.to_string())?;
        Ok(String::new())
    } else {
        read_bounded(stream, None).await
    }
}
async fn read_bounded(
    mut stream: impl AsyncRead + Unpin,
    limit: Option<usize>,
) -> Result<String, String> {
    let mut out = vec![];
    let mut buf = [0u8; 8192];
    loop {
        let n = stream.read(&mut buf).await.map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        if limit.is_some_and(|max| out.len() + n > max) {
            return Err("Context too large".into());
        }
        out.extend_from_slice(&buf[..n]);
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}
pub(super) fn parse_line(bytes: &[u8]) -> Option<Value> {
    let line = String::from_utf8_lossy(bytes);
    let trimmed = line.trim_start();
    if !trimmed.starts_with('{') {
        return None;
    }
    serde_json::from_str(trimmed).ok()
}
pub(super) async fn read_line(
    reader: &mut (impl tokio::io::AsyncBufRead + Unpin),
    buf: &mut Vec<u8>,
) -> Result<Option<Value>, String> {
    loop {
        let n = reader
            .read_until(b'\n', buf)
            .await
            .map_err(|e| e.to_string())?;
        let value = parse_line(buf);
        buf.clear();
        if let Some(value) = value {
            return Ok(Some(value));
        }
        if n == 0 {
            return Ok(None);
        }
    }
}
pub(super) fn tail(value: &str) -> String {
    value
        .trim()
        .lines()
        .rev()
        .take(6)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .into()
}
async fn stderr_tail(mut stream: impl AsyncRead + Unpin) -> String {
    let mut out = vec![];
    let mut buf = [0u8; 4096];
    while let Ok(n) = stream.read(&mut buf).await {
        if n == 0 {
            break;
        }
        out.extend_from_slice(&buf[..n]);
        if out.len() > 4000 {
            out.drain(..out.len() - 4000);
        }
    }
    tail(&String::from_utf8_lossy(&out))
}
pub(super) async fn stream(
    mut command: Command,
    input: String,
    cancel: &CancellationToken,
    mut map: impl FnMut(&Value) -> Vec<Value>,
    emit: &(dyn Fn(Value) + Send + Sync),
) -> Result<(), String> {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = spawn_group(&mut command)?;
    let mut stdin = child.0.stdin.take().unwrap();
    let writer = tokio::spawn(async move {
        stdin.write_all(input.as_bytes()).await?;
        stdin.shutdown().await
    });
    let stderr = tokio::spawn(stderr_tail(child.0.stderr.take().unwrap()));
    let mut reader = BufReader::new(child.0.stdout.take().unwrap());
    let mut bytes = vec![];
    let mut status: Option<std::process::ExitStatus> = None;
    let mut eof = false;
    let result = loop {
        if eof {
            if let Some(status) = status {
                break if status.success() {
                    Ok(())
                } else {
                    Err(format!(
                        "Process exited with code {}",
                        status
                            .code()
                            .map(|c| c.to_string())
                            .unwrap_or_else(|| "signal".into())
                    ))
                };
            }
        }
        tokio::select! {
            biased;
            _=cancel.cancelled()=>break Ok(()),
            next=read_line(&mut reader,&mut bytes),if !eof=>match next {
                Ok(Some(raw))=>for event in map(&raw) {emit(event);},
                Ok(None)=>eof=true,
                Err(error)=>break Err(error),
            },
            exited=child.0.wait(),if status.is_none()=>match exited {
                Ok(exited)=>{status=Some(exited);child.kill_group();},
                Err(error)=>break Err(error.to_string()),
            },
        }
    };
    child.cleanup().await;
    writer.abort();
    let _ = writer.await;
    let detail = stderr.await.unwrap_or_default();
    match result {
        Err(_) if !detail.is_empty() => Err(detail),
        other => other,
    }
}

type Pending = HashMap<u64, oneshot::Sender<Result<Value, String>>>;
/// Long-lived newline JSON-RPC; pending calls and listeners never hold async locks.
pub(super) struct Rpc {
    writer: AsyncMutex<ChildStdin>,
    next: AtomicU64,
    pending: Mutex<Pending>,
    listeners: Mutex<HashMap<u64, mpsc::UnboundedSender<Value>>>,
    listener_id: AtomicU64,
    closed: watch::Sender<Option<String>>,
    stop: CancellationToken,
    pub threads: Mutex<std::collections::HashSet<String>>,
    // Codex may restart an MCP while a thread is idle. Keep its config until
    // the app-server's process group has actually stopped, not just the turn.
    pub router_configs: Mutex<Vec<Arc<tempfile::NamedTempFile>>>,
    pub skills: Mutex<Option<Arc<crate::skills::Snapshot>>>,
}
impl Rpc {
    pub async fn spawn(mut command: Command) -> Result<Arc<Self>, String> {
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = spawn_group(&mut command)?;
        let stdin = child.0.stdin.take().unwrap();
        let stdout = child.0.stdout.take().unwrap();
        let stderr = child.0.stderr.take().unwrap();
        let (closed, _) = watch::channel(None);
        let rpc = Arc::new(Self {
            writer: AsyncMutex::new(stdin),
            next: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            listeners: Mutex::new(HashMap::new()),
            listener_id: AtomicU64::new(1),
            closed,
            stop: CancellationToken::new(),
            threads: Mutex::new(Default::default()),
            router_configs: Mutex::new(Vec::new()),
            skills: Mutex::new(None),
        });
        let actor = rpc.clone();
        tokio::spawn(async move {
            let stderr = tokio::spawn(stderr_tail(stderr));
            let mut reader = BufReader::new(stdout);
            let mut bytes = vec![];
            let reason = tokio::select! {
                _=actor.stop.cancelled()=>"Process stopped".to_owned(),
                status=child.0.wait()=>status.map(|s|format!("Process exited ({s})")).unwrap_or_else(|e|e.to_string()),
                result=async {
                    while let Some(message)=read_line(&mut reader,&mut bytes).await? {
                        if let Some(method)=message.get("method").and_then(Value::as_str) {
                            if let Some(id)=message.get("id") {
                                actor.send(json!({"id":id,"error":{"code":-32601,"message":format!("Unsupported request: {method}")}})).await?;
                            } else {
                                actor.listeners.lock().unwrap().retain(|_,tx|tx.send(message.clone()).is_ok());
                            }
                        } else if let Some(id)=message["id"].as_u64() {
                            if let Some(waiter)=actor.pending.lock().unwrap().remove(&id) {
                                let result=if !message["error"].is_null() {Err(message["error"]["message"].as_str().unwrap_or("Request failed").to_owned())} else {Ok(message.get("result").cloned().unwrap_or(json!({})))};
                                let _=waiter.send(result);
                            }
                        }
                    }
                    Ok::<_,String>("Process closed stdout".into())
                }=>result.unwrap_or_else(|e|e),
            };
            child.cleanup().await;
            actor.router_configs.lock().unwrap().clear();
            actor.skills.lock().unwrap().take();
            let detail = stderr.await.unwrap_or_default();
            let reason = if detail.is_empty() { reason } else { detail };
            actor.closed.send_replace(Some(reason.clone()));
            for (_, waiter) in actor.pending.lock().unwrap().drain() {
                let _ = waiter.send(Err(reason.clone()));
            }
            actor.listeners.lock().unwrap().clear();
        });
        Ok(rpc)
    }
    pub fn is_closed(&self) -> bool {
        self.closed.borrow().is_some() || self.stop.is_cancelled()
    }
    pub fn kill(&self) {
        self.stop.cancel();
    }
    pub async fn closed(&self) -> String {
        let mut rx = self.closed.subscribe();
        loop {
            if let Some(reason) = rx.borrow().clone() {
                return reason;
            }
            if rx.changed().await.is_err() {
                return "Process stopped".into();
            }
        }
    }
    pub async fn shutdown(&self) {
        self.kill();
        self.closed().await;
    }
    async fn send(&self, message: Value) -> Result<(), String> {
        if let Some(reason) = self.closed.borrow().clone() {
            return Err(reason);
        }
        let mut bytes = serde_json::to_vec(&message).map_err(|e| e.to_string())?;
        bytes.push(b'\n');
        self.writer
            .lock()
            .await
            .write_all(&bytes)
            .await
            .map_err(|e| e.to_string())
    }
    pub async fn notify(&self, method: &str, params: Option<Value>) -> Result<(), String> {
        let mut message = json!({"method":method});
        if let Some(p) = params {
            message["params"] = p;
        }
        self.send(message).await
    }
    pub async fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        if self.is_closed() {
            return Err(self.closed().await);
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let _pending = PendingRequest { rpc: self, id };
        let result = tokio::time::timeout(Duration::from_secs(30), async {
            self.send(json!({"id":id,"method":method,"params":params}))
                .await?;
            rx.await.map_err(|_| "Process stopped".to_string())?
        })
        .await
        .unwrap_or_else(|_| Err(format!("Request timed out: {method}")));
        self.pending.lock().unwrap().remove(&id);
        result
    }
    pub fn subscribe(self: &Arc<Self>) -> Subscription {
        let id = self.listener_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::unbounded_channel();
        self.listeners.lock().unwrap().insert(id, tx);
        Subscription {
            rpc: self.clone(),
            id,
            rx,
        }
    }
}
struct PendingRequest<'a> {
    rpc: &'a Rpc,
    id: u64,
}
impl Drop for PendingRequest<'_> {
    fn drop(&mut self) {
        self.rpc.pending.lock().unwrap().remove(&self.id);
    }
}
pub(super) struct Subscription {
    rpc: Arc<Rpc>,
    id: u64,
    pub rx: mpsc::UnboundedReceiver<Value>,
}
impl Drop for Subscription {
    fn drop(&mut self) {
        self.rpc.listeners.lock().unwrap().remove(&self.id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn json_lines_ignore_noise_and_preserve_unterminated_utf8() {
        assert!(parse_line(b"not json\n").is_none());
        assert!(parse_line(b"[1,2]").is_none());
        assert_eq!(
            parse_line("  {\"text\":\"café\"}".as_bytes()).unwrap()["text"],
            "café"
        );
        assert_eq!(tail("first\n1\n2\n3\n4\n5\nlast\n"), "1\n2\n3\n4\n5\nlast");
    }
    #[tokio::test]
    async fn interrupted_line_reads_preserve_partial_utf8_and_final_line() {
        let (mut writer, reader) = tokio::io::duplex(128);
        let mut reader = BufReader::new(reader);
        let mut bytes = vec![];
        writer.write_all(b"{\"text\":\"caf\xc3").await.unwrap();
        assert!(tokio::time::timeout(
            Duration::from_millis(10),
            read_line(&mut reader, &mut bytes)
        )
        .await
        .is_err());
        writer.write_all(b"\xa9\"}").await.unwrap();
        writer.shutdown().await.unwrap();
        assert_eq!(
            read_line(&mut reader, &mut bytes).await.unwrap().unwrap()["text"],
            "café"
        );
        assert!(read_line(&mut reader, &mut bytes).await.unwrap().is_none());
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn cancellation_kills_group_and_reaps_direct_child() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "sleep 60 & wait"]);
        let mut child = spawn_group(&mut cmd).unwrap();
        let pid = child.0.id().unwrap() as i32;
        child.cleanup().await;
        // wait() consumed the direct child; cancellation must not leave a zombie.
        assert_eq!(
            unsafe { libc::waitpid(pid, std::ptr::null_mut(), libc::WNOHANG) },
            -1
        );
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ECHILD)
        );
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn startup_capture_bounds_bytes_and_rejects_timeout() {
        let token = CancellationToken::new();
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "printf 123456789"]);
        assert_eq!(
            capture(cmd, 5, &token, Some(4)).await.err().as_deref(),
            Some("Context too large")
        );
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn json_rpc_correlates_errors_refuses_approval_and_reports_crashes() {
        let script = r#"
while IFS= read -r line; do
  case "$line" in
    *'"method":"echo"'*) printf '{"id":1,"result":{"ok":true}}\n';;
    *'"method":"fail"'*) printf '{"id":2,"error":{"message":"denied"}}\n';;
    *'"method":"ask"'*) printf '{"id":"server","method":"approve","params":{}}\n';;
    *'"code":-32601'*) printf '{"method":"answered","params":{"refused":true}}\n';;
    *'"method":"die"'*) printf 'fatal: gone\n' >&2; exit 2;;
  esac
done"#;
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]);
        let rpc = Rpc::spawn(command).await.unwrap();
        assert_eq!(
            rpc.request("echo", json!({})).await.unwrap(),
            json!({"ok":true})
        );
        assert_eq!(rpc.request("fail", json!({})).await.unwrap_err(), "denied");
        let mut notes = rpc.subscribe();
        rpc.notify("ask", None).await.unwrap();
        let note = tokio::time::timeout(Duration::from_secs(2), notes.rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(note["method"], "answered");
        assert_eq!(note["params"]["refused"], true);
        assert_eq!(
            rpc.request("die", json!({})).await.unwrap_err(),
            "fatal: gone"
        );
        assert!(rpc.is_closed());
        assert_eq!(
            rpc.request("echo", json!({})).await.unwrap_err(),
            "fatal: gone"
        );
        rpc.shutdown().await;
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn cancelled_stream_stops_after_first_observed_event() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "printf '{\"started\":true}\\n'; sleep 60"]);
        let token = CancellationToken::new();
        let stop = token.clone();
        let count = std::sync::atomic::AtomicUsize::new(0);
        stream(command, String::new(), &token, |v| vec![v.clone()], &|_| {
            count.fetch_add(1, Ordering::Relaxed);
            stop.cancel();
        })
        .await
        .unwrap();
        assert_eq!(count.load(Ordering::Relaxed), 1);
    }
}
