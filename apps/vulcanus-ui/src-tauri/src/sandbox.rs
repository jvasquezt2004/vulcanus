//! Native confinement of the agent harness: bubblewrap namespaces on Linux.
//! Windows explicitly retains unconfined execution. On macOS this app does not run agents: the
//! native macOS app (`apps/vulcanus-macos`) is the macOS client and confines them with Seatbelt.
use serde_json::Value;
#[cfg(not(target_os = "linux"))]
use serde_json::json;
use std::path::{Path, PathBuf};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

#[cfg(target_os = "linux")]
mod linux;

#[cfg(target_os = "linux")]
use linux::LinuxSandbox as Native;

/// Whether this platform confines harness processes. Everything that only makes sense inside a
/// read-only sandbox (offline `uv run --no-sync`, private sessions) keys off this one flag.
pub const ENFORCED: bool = cfg!(target_os = "linux");

/// Prefix of the session fingerprint. A session started outside a sandbox is never resumed
/// inside one: it would see host files and credentials the sandbox is meant to hide.
pub const FINGERPRINT: &str = "linux-sandbox-v1";

/// Shown wherever this build would start an agent on macOS.
#[cfg(target_os = "macos")]
const USE_NATIVE_APP: &str = "On macOS, use the native Vulcanus app (apps/vulcanus-macos), which confines agents with Seatbelt. This build runs agents on Linux (sandboxed) and Windows only.";

pub struct Sandbox {
    #[cfg(target_os = "linux")]
    inner: Native,
}

impl Sandbox {
    pub fn new(data_dir: PathBuf, resource_dir: PathBuf) -> Self {
        #[cfg(target_os = "linux")]
        { Self { inner: Native::new(data_dir, resource_dir) } }
        #[cfg(not(target_os = "linux"))]
        { let _ = (data_dir, resource_dir); Self {} }
    }

    /// Text appended to a new session's first prompt, or empty where there is no sandbox runtime.
    pub fn agent_notice(&self) -> String {
        #[cfg(target_os = "linux")]
        { linux::agent_notice() }
        #[cfg(not(target_os = "linux"))]
        { String::new() }
    }

    pub fn config_dir(&self) -> Result<PathBuf, String> {
        #[cfg(target_os = "linux")]
        { self.inner.config_dir() }
        #[cfg(not(target_os = "linux"))]
        { Ok(std::env::temp_dir()) }
    }

    pub fn skills_dir(&self) -> Result<PathBuf, String> {
        #[cfg(target_os = "linux")]
        { self.inner.skills_dir() }
        #[cfg(not(target_os = "linux"))]
        { Ok(std::env::temp_dir()) }
    }

    pub async fn status(&self, path: &str) -> Result<Value, String> {
        #[cfg(target_os = "linux")]
        { Ok(self.inner.status(path).await) }
        #[cfg(not(target_os = "linux"))]
        { let _ = path; Ok(unsupported()) }
    }

    pub async fn prepare(&self, path: &str, cancel: &CancellationToken) -> Result<Value, String> {
        #[cfg(target_os = "linux")]
        { self.inner.prepare(path, cancel).await }
        #[cfg(not(target_os = "linux"))]
        { let _ = (path, cancel); Ok(unsupported()) }
    }

    /// Configure stdio on the returned command, not on the input command.
    /// Only explicit OPENCODE_CONFIG_CONTENT survives; PATH is used for tool discovery only.
    pub async fn wrap(&self, command: Command, harness: &str, workspace: Option<&Path>, read_only: &[PathBuf]) -> Result<Command, String> {
        #[cfg(target_os = "linux")]
        { self.inner.wrap(command, harness, workspace, read_only).await }
        #[cfg(target_os = "macos")]
        { let _ = (command, harness, workspace, read_only); Err(USE_NATIVE_APP.into()) }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        { let _ = (harness, workspace, read_only); Ok(command) }
    }

    pub async fn wrap_with_skills(&self, command: Command, harness: &str, workspace: Option<&Path>, read_only: &[PathBuf], skills: &Path) -> Result<Command, String> {
        #[cfg(target_os = "linux")]
        { self.inner.wrap_with_skills(command, harness, workspace, read_only, Some(skills)).await }
        #[cfg(target_os = "macos")]
        { let _ = (command, harness, workspace, read_only, skills); Err(USE_NATIVE_APP.into()) }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        { let _ = (harness, workspace, read_only, skills); Ok(command) }
    }
}

#[cfg(not(target_os = "linux"))]
fn unsupported() -> Value {
    #[cfg(target_os = "macos")]
    { json!({"supported":false,"ready":false,"reason":USE_NATIVE_APP}) }
    #[cfg(not(target_os = "macos"))]
    { json!({"supported":false,"ready":false,"reason":"Native confinement is available on Linux only. Commands on this platform are not sandboxed."}) }
}
