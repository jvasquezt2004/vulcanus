//! Native confinement of the agent harness: bubblewrap namespaces on Linux, Seatbelt on macOS.
//! Other platforms explicitly retain unconfined execution.
use serde_json::Value;
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
use serde_json::json;
use std::path::{Path, PathBuf};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;

#[cfg(target_os = "linux")]
use linux::LinuxSandbox as Native;
#[cfg(target_os = "macos")]
use macos::MacSandbox as Native;

/// Whether this platform confines harness processes. Everything that only makes sense inside a
/// read-only sandbox (offline `uv run --no-sync`, private sessions) keys off this one flag.
pub const ENFORCED: bool = cfg!(any(target_os = "linux", target_os = "macos"));

/// Prefix of the session fingerprint. A session started outside a sandbox is never resumed
/// inside one: it would see host files and credentials the sandbox is meant to hide.
pub const FINGERPRINT: &str = if cfg!(target_os = "macos") { "macos-sandbox-v1" } else { "linux-sandbox-v1" };

pub struct Sandbox {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    inner: Native,
}

impl Sandbox {
    pub fn new(data_dir: PathBuf, resource_dir: PathBuf) -> Self {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        { Self { inner: Native::new(data_dir, resource_dir) } }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        { let _ = (data_dir, resource_dir); Self {} }
    }

    /// Text appended to a new session's first prompt, or empty where there is no sandbox runtime.
    pub fn agent_notice(&self) -> String {
        #[cfg(target_os = "linux")]
        { linux::agent_notice() }
        #[cfg(target_os = "macos")]
        { macos::agent_notice() }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        { String::new() }
    }

    pub fn config_dir(&self) -> Result<PathBuf, String> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        { self.inner.config_dir() }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        { Ok(std::env::temp_dir()) }
    }

    pub fn skills_dir(&self) -> Result<PathBuf, String> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        { self.inner.skills_dir() }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        { Ok(std::env::temp_dir()) }
    }

    pub async fn status(&self, path: &str) -> Result<Value, String> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        { Ok(self.inner.status(path).await) }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        { let _ = path; Ok(unsupported()) }
    }

    pub async fn prepare(&self, path: &str, cancel: &CancellationToken) -> Result<Value, String> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        { self.inner.prepare(path, cancel).await }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        { let _ = (path, cancel); Ok(unsupported()) }
    }

    /// Configure stdio on the returned command, not on the input command.
    /// Only explicit OPENCODE_CONFIG_CONTENT survives; PATH is used for tool discovery only.
    pub async fn wrap(&self, command: Command, harness: &str, workspace: Option<&Path>, read_only: &[PathBuf]) -> Result<Command, String> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        { self.inner.wrap(command, harness, workspace, read_only).await }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        { let _ = (harness, workspace, read_only); Ok(command) }
    }

    pub async fn wrap_with_skills(&self, command: Command, harness: &str, workspace: Option<&Path>, read_only: &[PathBuf], skills: &Path) -> Result<Command, String> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        { self.inner.wrap_with_skills(command, harness, workspace, read_only, Some(skills)).await }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        { let _ = (harness, workspace, read_only, skills); Ok(command) }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn unsupported() -> Value {
    json!({"supported":false,"ready":false,"reason":"Native confinement is available on Linux and macOS only. Commands on this platform are not sandboxed."})
}
