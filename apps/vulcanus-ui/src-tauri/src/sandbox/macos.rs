//! Native macOS confinement with Seatbelt (`/usr/bin/sandbox-exec`).
//!
//! The Linux sandbox builds a private mount/PID/network namespace. macOS has none of that, so the
//! same guarantees are expressed as one deny-by-default Seatbelt profile that the kernel enforces
//! on the harness and everything it spawns (a profile can only be tightened by descendants):
//!
//! * reads: only the managed Python runtime, the resolved tool installations and system essentials;
//! * writes: only the selected workspace, the harness's private profile and the shared memory dir;
//! * network: internet and DNS, but no host loopback services and no host Unix sockets (OpenCode,
//!   whose private server needs loopback, gets a narrower exception, see `Loopback`);
//! * environment: cleared and rebuilt from an allow-list; HOME is the private profile.
//!
//! Unlike bubblewrap there is no path remapping, so the private HOME is a real directory.
//! `sandbox-exec` is deprecated by Apple but is what Chromium, Codex and Claude Code use; it is
//! present on every macOS release and is SIP-protected.
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    net::TcpListener,
    os::{fd::AsRawFd, unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt}},
    path::{Component, Path, PathBuf},
    process::{Output, Stdio},
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command, sync::Mutex};
use tokio_util::sync::CancellationToken;

const PYTHON: &str = "3.13.17";
const NUMPY: &str = "2.5.4";
const PANDAS: &str = "3.1.1";
const DATEUTIL: &str = "2.9.0.post0";
const SIX: &str = "1.17.0";
const LOCK: &str = include_str!("requirements.macos.lock");
const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

/// Shown to agents on a new session so they do not try to extend the runtime.
pub(super) fn agent_notice() -> String {
    format!(
        "\n\n[Environment note from the app, not the user] You are running in a macOS sandbox. When no ready-made tool fits and you do need code, `python` is CPython {PYTHON} with only NumPy {NUMPY} and pandas {PANDAS} (plus python-dateutil and six). \
         That interpreter is read-only and has no pip, so extra Python packages cannot be installed into it. \
         Only the working folder and your private home (including its tmp folder) are writable; the rest of the host filesystem is not available. \
         Services listening on this computer's loopback interface are not reachable."
    )
}

/// Readiness stamp: the lock alone cannot detect an interpreter bump, so the
/// interpreter version is part of what `ready.lock` must match.
fn stamp() -> String { format!("python=={PYTHON}\n{LOCK}") }

/// Read-only system files the baseline `system.sb` profile does not already cover:
/// CA roots and resolver data, the `/bin/sh` and developer-tool dispatch shims (git, xcrun).
const SYSTEM_RUNTIME: &[&str] = &[
    "/private/etc/ssl", "/private/etc/hosts", "/private/etc/resolv.conf",
    "/private/var/select", "/Library/Developer/CommandLineTools",
];

/// The Seatbelt profile. Paths never appear in this text: every path is a `-D` parameter, so no
/// path can inject policy. Variable grants (`R*`, `W*`, `A*`) are appended by `render`.
const BASE_PROFILE: &str = r##"(version 1)
(deny default)
(import "system.sb")

; Executables are gated by read access: only granted trees can be executed.
(allow process-exec* process-fork)
(allow signal (target same-sandbox))

; Terminals, so `vulcanus-ui sandbox claude auth login` can be interactive.
(allow pseudo-tty)
(allow file-read* file-write* (literal "/dev/tty") (regex #"^/dev/ttys[0-9]+$"))
(allow file-ioctl (literal "/dev/tty") (regex #"^/dev/ttys[0-9]+$"))
(allow file-write* (literal "/dev/null") (literal "/dev/dtracehelper"))

; Internet and DNS. Host Unix sockets stay denied (deny default) except the resolver.
(allow system-socket)
(allow network-outbound (remote ip "*:*"))
(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))
(allow mach-lookup
  (global-name "com.apple.dnssd.service")
  (global-name "com.apple.trustd")
  (global-name "com.apple.SystemConfiguration.DNSConfiguration")
  (global-name "com.apple.SystemConfiguration.configd")
  (global-name "com.apple.networkd"))
; Host loopback services (databases, dev servers, this app's own file server) are off limits.
; Later rules win, so this must stay after the allow above.
(deny network-outbound (remote ip "localhost:*"))
"##;

pub(super) struct MacSandbox {
    root: PathBuf,
    resources: PathBuf,
    initialization: Result<(), String>,
    provisioning: Mutex<()>,
}

impl MacSandbox {
    pub fn new(data: PathBuf, resources: PathBuf) -> Self {
        let root = data.join("sandbox");
        let initialization = (|| {
            private_dir(&root)?;
            for dir in STATE_DIRS {
                private_dir(&root.join(dir))?;
            }
            Ok(())
        })();
        Self { root, resources, initialization, provisioning: Mutex::new(()) }
    }

    pub fn config_dir(&self) -> Result<PathBuf, String> {
        self.initialized()?;
        Ok(self.root.join("configs"))
    }

    pub fn skills_dir(&self) -> Result<PathBuf, String> {
        self.initialized()?;
        Ok(self.root.join("skills"))
    }

    fn initialized(&self) -> Result<(), String> {
        self.initialization.clone()?;
        private_dir(&self.root)?;
        for dir in STATE_DIRS {
            private_dir(&self.root.join(dir))?;
        }
        Ok(())
    }

    fn python(&self) -> PathBuf { self.root.join("runtime/venv/bin/python") }

    pub async fn status(&self, path: &str) -> Value {
        match self.check(path, &CancellationToken::new()).await {
            Ok(python) => match self.ready(python) {
                Ok(status) => status,
                Err(reason) => json!({"supported":true,"ready":false,"reason":reason}),
            },
            Err(reason) => json!({"supported":true,"ready":false,"reason":reason}),
        }
    }

    fn ready(&self, python: Value) -> Result<Value, String> {
        let executable = std::env::current_exe().map_err(error)?;
        let executable = executable.to_str().ok_or("Desktop executable path is not UTF-8")?;
        let executable = format!("'{}'", executable.replace('\'', "'\\''"));
        Ok(json!({
            "supported":true,"ready":true,"python":python,
            "profileRoot":self.root.join("profiles"),
            "loginCommands":{
                "claude":format!("{executable} sandbox claude auth login"),
                "codex":format!("{executable} sandbox codex login --device-auth"),
                "opencode":format!("{executable} sandbox opencode auth login")
            }
        }))
    }

    async fn check(&self, path: &str, cancel: &CancellationToken) -> Result<Value, String> {
        self.initialized()?;
        helpers()?;
        if !self.python().is_file() {
            return Err("Prepare the private Python runtime before starting an agent.".into());
        }
        if fs::read_to_string(self.root.join("runtime/requirements.lock")).ok().as_deref() != Some(LOCK) {
            return Err("The managed scientific runtime is missing its current dependency lock; prepare it again.".into());
        }
        // A listener the workload must not be able to reach: host loopback services are denied.
        let listener = TcpListener::bind("127.0.0.1:0").map_err(error)?;
        let port = listener.local_addr().map_err(error)?.port();
        let profile = canonical(&self.root.join("profiles"))?.join("python");
        let real_home = dirs::home_dir().and_then(|h| fs::canonicalize(h).ok()).unwrap_or_default();
        let mut probe = Command::new(self.python());
        probe.env("PATH", path).args(["-I", "-c", PROBE]);
        probe.arg(&profile).arg(real_home).arg(canonical(&self.root)?)
            .args([PYTHON, NUMPY, PANDAS, DATEUTIL, SIX]).arg(port.to_string());
        let command = self.command(probe, "python", None, &[])?;
        let result = capture(command, cancel, Duration::from_secs(60)).await?;
        drop(listener);
        let python = serde_json::from_slice(&result.stdout)
            .map_err(|e| format!("Sandbox self-check returned invalid metadata: {e}"))?;
        atomic_file(&self.root.join("runtime/ready.lock"), stamp().as_bytes())?;
        Ok(python)
    }

    pub async fn prepare(&self, path: &str, cancel: &CancellationToken) -> Result<Value, String> {
        let _guard = tokio::select! {
            _ = cancel.cancelled() => return Err("Sandbox preparation cancelled".into()),
            guard = self.provisioning.lock() => guard,
        };
        self.initialized()?;
        helpers()?;
        // A file lock also serializes separate headless/desktop processes.
        let lock = private_file(&self.root.join("control/prepare.lock"))?;
        loop {
            if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 { break; }
            let e = std::io::Error::last_os_error();
            if e.kind() != std::io::ErrorKind::WouldBlock { return Err(error(e)); }
            tokio::select! {
                _ = cancel.cancelled() => return Err("Sandbox preparation cancelled".into()),
                _ = tokio::time::sleep(Duration::from_millis(100)) => {},
            }
        }
        if let Ok(python) = self.check(path, cancel).await { return self.ready(python); }
        match fs::remove_file(self.root.join("runtime/ready.lock")) {
            Ok(()) => {},
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
            Err(e) => return Err(error(e)),
        }
        let bundled = self.resources.join("sandbox-runtime/uv");
        let uv = if bundled.is_file() { canonical(&bundled)? } else { resolve(OsStr::new("uv"), path)? };
        // Trusted uv provisioning is the only host-side runtime operation. It has no
        // inherited credentials/config and can only install prebuilt locked wheels.
        let mut install = self.uv(&uv);
        install.args(["python", "install", PYTHON, "--no-bin"]);
        capture(install, cancel, Duration::from_secs(600)).await?;
        let mut venv = self.uv(&uv);
        venv.args(["venv", "--clear", "--python", PYTHON, "--managed-python"])
            .arg(self.root.join("runtime/venv"));
        capture(venv, cancel, Duration::from_secs(120)).await?;
        let lock_path = self.root.join("runtime/requirements.lock");
        atomic_file(&lock_path, LOCK.as_bytes())?;
        let mut sync = self.uv(&uv);
        sync.args(["pip", "sync", "--require-hashes", "--only-binary", ":all:", "--python"])
            .arg(self.python()).arg(&lock_path);
        capture(sync, cancel, Duration::from_secs(600)).await?;
        let python = self.check(path, cancel).await?;
        self.ready(python)
    }

    fn uv(&self, uv: &Path) -> Command {
        let mut command = Command::new(uv);
        command.env_clear().current_dir(self.root.join("provision"))
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", self.root.join("provision"))
            .env("XDG_CONFIG_HOME", self.root.join("provision/config"))
            .env("XDG_CACHE_HOME", self.root.join("provision/cache"))
            .env("UV_NO_CONFIG", "true")
            .env("UV_MANAGED_PYTHON", "true")
            .env("UV_PYTHON_INSTALL_DIR", self.root.join("runtime/python"))
            .env("UV_PYTHON_BIN_DIR", self.root.join("runtime/bin"))
            .env("UV_CACHE_DIR", self.root.join("provision/cache/uv"))
            .env("UV_PYTHON_DOWNLOADS", "automatic")
            .env("UV_DEFAULT_INDEX", "https://pypi.org/simple")
            .env("UV_KEYRING_PROVIDER", "disabled")
            .env("UV_LINK_MODE", "copy")
            .env("LANG", "en_US.UTF-8");
        lifecycle(&mut command);
        command
    }

    pub async fn wrap(&self, command: Command, harness: &str, workspace: Option<&Path>, read_only: &[PathBuf]) -> Result<Command, String> {
        self.wrap_with_skills(command, harness, workspace, read_only, None).await
    }

    pub async fn wrap_with_skills(&self, command: Command, harness: &str, workspace: Option<&Path>, read_only: &[PathBuf], skills: Option<&Path>) -> Result<Command, String> {
        self.initialized()?;
        if !self.python().is_file()
            || fs::read_to_string(self.root.join("runtime/requirements.lock")).ok().as_deref() != Some(LOCK)
            || fs::read_to_string(self.root.join("runtime/ready.lock")).ok().as_deref() != Some(stamp().as_str())
        {
            return Err("Prepare the private Python runtime in Capability settings before starting an agent.".into());
        }
        // Successful provisioning/status already exercised this policy. The real
        // launch enforces it again; do not make every process launch depend on a
        // redundant NumPy import.
        self.command_with_skills(command, harness, workspace, read_only, skills)
    }

    fn command(&self, input: Command, harness: &str, workspace: Option<&Path>, read_only: &[PathBuf]) -> Result<Command, String> {
        self.command_with_skills(input, harness, workspace, read_only, None)
    }

    fn command_with_skills(&self, input: Command, harness: &str, workspace: Option<&Path>, read_only: &[PathBuf], skills: Option<&Path>) -> Result<Command, String> {
        self.initialized()?;
        if !["claude", "codex", "opencode", "python"].contains(&harness) {
            return Err(format!("Unknown sandbox profile: {harness}"));
        }
        let path = explicit_path(&input)?;
        let sandbox_exec = helpers()?;
        let source = input.as_std();
        let program = if [OsStr::new("python"), OsStr::new("python3"), OsStr::new("python3.13")].contains(&source.get_program()) {
            self.python()
        } else { resolve(source.get_program(), &path)? };
        let profile = canonical(&self.root.join("profiles"))?.join(harness);
        private_dir(&profile)?;
        private_dir(&profile.join("tmp"))?;
        if harness == "codex" {
            private_dir(&profile.join(".codex"))?;
        }
        let workspace = workspace.map(canonical).transpose()?;
        let root = canonical(&self.root)?;
        let resources = canonical(&self.resources)?;
        let app = canonical(&std::env::current_exe().map_err(error)?)?;
        let memory = root.join("memory");
        let mut protected = vec![root.clone(), resources.clone(), app];
        if let Some(data) = root.parent() { protected.push(data.to_owned()); }
        let mut grants = BTreeSet::new();
        for runtime in SYSTEM_RUNTIME {
            let p = Path::new(runtime);
            if p.exists() { grants.insert(fs::canonicalize(p).map_err(error)?); grants.insert(p.to_owned()); }
        }
        grants.insert(root.join("runtime"));
        grants.insert(root.join("configs"));
        let mut pending = read_only.to_vec();
        pending.push(program.clone());
        // Resolve the runtime commands MCP descendants can actually launch without
        // propagating the host PATH (or exposing its other directories).
        // ffmpeg/ffprobe: the Vulcanus audio and video tools decode MP4, M4A, WebM and other containers with them.
        for tool in ["node", "bun", "uv", "git", "sh", "ffmpeg", "ffprobe"] {
            if let Ok(tool) = resolve(OsStr::new(tool), &path) { pending.push(tool); }
        }
        let mut seen = BTreeSet::new();
        let mut tool_dirs = BTreeSet::new();
        while let Some(grant) = pending.pop() {
            if !seen.insert(grant.clone()) { continue; }
            if seen.len() > 512 { return Err("Too many recursive runtime dependencies".into()); }
            validate_grant(&grant)?;
            let actual = canonical(&grant)?;
            validate_grant(&actual)?;
            for candidate in [&grant, &actual] {
                if let Some(prefix) = managed_installation(candidate) { pending.push(prefix); }
            }
            // Preserve the original path as well as a symlink's target: Seatbelt checks
            // the link itself when it is read and the real path when it is opened.
            grants.insert(grant.clone());
            grants.insert(actual.clone());
            if actual.is_dir() { pending.extend(node_dependencies(&actual)?); }
            if actual.is_file() {
                if let Some(parent) = grant.parent() { tool_dirs.insert(parent.to_owned()); }
                let mut file = File::open(&actual).map_err(error)?;
                let mut bytes = [0u8; 1024];
                let n = file.read(&mut bytes).map_err(error)?;
                if bytes[..n].starts_with(b"#!") {
                    let line = String::from_utf8_lossy(&bytes[2..n]);
                    let words: Vec<_> = line.lines().next().unwrap_or("").split_whitespace().collect();
                    if let Some(interpreter) = words.first() {
                        pending.push(resolve(OsStr::new(interpreter), &path)?);
                        if Path::new(interpreter).file_name() == Some(OsStr::new("env")) {
                            let name = words.iter().skip(1).find(|w| !w.starts_with('-')).ok_or("Unsupported env shebang")?;
                            pending.push(resolve(OsStr::new(name), &path)?);
                        }
                    }
                } else {
                    // Homebrew and other tools link dylibs by absolute path outside /usr/lib.
                    pending.extend(macho_dependencies(&actual)?);
                }
                // npm CLI scripts need package-local siblings, not the user's
                // entire npm/nvm installation or authentication directories.
                if let Some(package) = node_package(&actual) { pending.push(package); }
                if let Some(bin) = actual.parent() {
                    if bin.file_name() == Some(OsStr::new("bin")) {
                        if let Some(prefix) = bin.parent() {
                            let libraries = prefix.join("lib");
                            if actual.file_name().is_some_and(|n| n.to_string_lossy().starts_with("python")) && libraries.is_dir() && !prefix.starts_with("/usr") && !prefix.starts_with("/bin") {
                                pending.push(libraries);
                            }
                        }
                    }
                }
            }
            let venv = if actual.is_dir() && actual.join(".venv/pyvenv.cfg").is_file() {
                Some(actual.join(".venv"))
            } else if actual.is_dir() && actual.join("pyvenv.cfg").is_file() {
                Some(actual.clone())
            } else if let Some(bin) = grant.parent() {
                bin.parent().filter(|p| p.join("pyvenv.cfg").is_file()).map(Path::to_owned)
            } else { None };
            if let Some(venv) = venv {
                pending.push(venv.clone());
                let config = fs::read_to_string(venv.join("pyvenv.cfg")).map_err(error)?;
                for line in config.lines() {
                    if let Some((key, value)) = line.split_once('=') {
                        if key.trim() == "home" {
                            let bin = PathBuf::from(value.trim());
                            let base = bin.parent().ok_or("Invalid virtual environment interpreter home")?;
                            pending.push(base.to_owned());
                        }
                    }
                }
                pending.push(venv.join("bin/python"));
            }
        }
        for grant in &grants {
            protected.push(grant.clone());
            protected.push(canonical(grant)?);
        }
        if let Some(workspace) = &workspace { validate_workspace(workspace, &protected, &profile)?; }
        for grant in &grants {
            let actual = canonical(grant)?;
            if [grant.as_path(), actual.as_path()].iter().any(|p| overlaps(p, &root.join("profiles")) || overlaps(p, &memory)) {
                return Err(format!("Read-only runtime overlaps a writable private profile: {}", grant.display()));
            }
            if (actual.starts_with(&root) && !actual.starts_with(root.join("runtime")) && !actual.starts_with(root.join("configs"))) || root.starts_with(&actual) {
                return Err(format!("Runtime grant exposes private sandbox state: {}", grant.display()));
            }
        }
        let skills = skills.map(canonical).transpose()?;
        if let Some(skills) = &skills {
            if !skills.starts_with(root.join("skills")) || !skills.is_dir() {
                return Err("Skill snapshots must be directories in the private sandbox skills folder".into());
            }
            // The snapshot holds only enabled skills; the workload gets it read-only at its own path.
            grants.insert(skills.clone());
        }
        // The memory MCP finds its database under HOME (MCP servers inherit little else), so
        // HOME/.local/share/vulcanus must lead to the shared sandbox-owned memory directory.
        link_memory(&profile, &memory)?;
        let mut writable = vec![profile.clone(), memory];
        if let Some(workspace) = &workspace { writable.push(workspace.clone()); }
        let local = if harness == "opencode" { LocalProviders::from_host() } else { LocalProviders::default() };
        if harness == "opencode" { write_opencode_providers(&profile, local.config.as_ref())?; }
        // Host-run capabilities are reached through the app's Unix socket bridge.
        // Grant this exact socket; the rest of the host's Unix sockets stay denied.
        let bridge = root.parent().map(|data| data.join("bridge/bridge.sock")).filter(|path| path.exists());
        let (text, params) = render(&grants, &writable, Loopback::snapshot(harness, &local.ports)?.as_ref(), bridge.as_deref())?;

        let cwd = match source.get_current_dir() {
            Some(dir) => {
                let dir = canonical(dir)?;
                if !workspace.as_ref().is_some_and(|w| dir.starts_with(w)) && dir != profile {
                    return Err(format!("Working directory is outside the selected workspace: {}", dir.display()));
                }
                dir
            }
            None => workspace.clone().unwrap_or_else(|| profile.clone()),
        };
        // /usr/bin/git and friends are xcrun shims that cache lookups in the per-user temp dir
        // shared with the host. That cache must stay unwritable (a poisoned entry would redirect
        // the user's own git/clang), so prefer the real Command Line Tools binaries they dispatch to.
        let developer = Path::new("/Library/Developer/CommandLineTools");
        let mut child_path = vec![root.join("runtime/venv/bin")];
        child_path.extend(tool_dirs.into_iter().filter(|dir| dir != Path::new("/usr/bin") && dir != Path::new("/bin")));
        if developer.join("usr/bin").is_dir() { child_path.push(developer.join("usr/bin")); }
        child_path.extend([PathBuf::from("/usr/bin"), PathBuf::from("/bin")]);
        let child_path = std::env::join_paths(child_path).map_err(error)?;
        let home = profile.as_os_str().to_owned();
        let under = |relative: &str| profile.join(relative).into_os_string();
        let mut out = Command::new(sandbox_exec);
        out.env_clear().current_dir(cwd);
        for (key, value) in [
            ("HOME", home), ("USER", "sandbox".into()), ("LOGNAME", "sandbox".into()),
            ("PATH", child_path), ("LANG", "en_US.UTF-8".into()), ("TERM", "xterm-256color".into()),
            ("XDG_CONFIG_HOME", under(".config")), ("XDG_DATA_HOME", under(".local/share")),
            ("XDG_CACHE_HOME", under(".cache")), ("XDG_STATE_HOME", under(".local/state")),
            ("TMPDIR", under("tmp")), ("SHELL", "/bin/sh".into()),
            ("CLAUDE_CONFIG_DIR", under(".claude")),
            // Claude Code otherwise insists on /tmp/claude-<uid>, which is the host's own session dir.
            ("CLAUDE_CODE_TMPDIR", under("tmp")),
            ("CODEX_HOME", under(".codex")),
            ("UV_CACHE_DIR", under(".cache/uv")),
            ("UV_PYTHON_INSTALL_DIR", root.join("runtime/python").into_os_string()),
            ("UV_NO_CONFIG", "true".into()), ("UV_PYTHON_DOWNLOADS", "never".into()),
            ("PYTHONNOUSERSITE", "1".into()), ("PYTHONDONTWRITEBYTECODE", "1".into()),
        ] { out.env(key, value); }
        if developer.is_dir() { out.env("DEVELOPER_DIR", developer); }
        if let Some((_, Some(value))) = source.get_envs().find(|(key, _)| *key == "OPENCODE_CONFIG_CONTENT") {
            out.env("OPENCODE_CONFIG_CONTENT", value);
        }
        out.arg("-p").arg(text);
        for (name, value) in params { out.arg("-D").arg(format!("{name}={value}")); }
        out.arg(program).args(source.get_args());
        lifecycle(&mut out);
        Ok(out)
    }
}

/// OpenCode runs a private HTTP server on a random loopback port (`opencode serve --port 0`) and
/// talks to it from the CLI. Seatbelt cannot name "my own" ports or express a port range, so that
/// profile (and only that profile) may use loopback, except for every port a host process is
/// already listening on, and OpenCode's own background-service port, whose unsandboxed server
/// holds the host's provider credentials. Host services that start listening while an OpenCode
/// agent is running are not covered: this is weaker than the Linux network namespace.
#[derive(Debug)]
struct Loopback { denied: BTreeSet<u16> }

/// Providers from the host OpenCode config that live on this computer (a local model server).
/// Only these are copied into the sandbox's private OpenCode config, and only their ports are
/// re-opened: cloud providers and their API keys never leave the host config.
#[derive(Debug, Default, PartialEq)]
struct LocalProviders { config: Option<Value>, ports: BTreeSet<u16> }

impl LocalProviders {
    fn from_config(host: &Value) -> Self {
        let mut providers = serde_json::Map::new();
        let mut ports = BTreeSet::new();
        for (id, provider) in host.get("provider").and_then(Value::as_object).into_iter().flatten() {
            if let Some(port) = provider["options"]["baseURL"].as_str().and_then(loopback_port) {
                providers.insert(id.clone(), provider.clone());
                ports.insert(port);
            }
        }
        let config = (!providers.is_empty()).then(|| json!({"$schema": "https://opencode.ai/config.json", "provider": providers}));
        Self { config, ports }
    }

    fn from_host() -> Self {
        dirs::home_dir().map(|home| home.join(".config/opencode/opencode.json"))
            .and_then(|path| fs::read(path).ok()).and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .map(|config| Self::from_config(&config)).unwrap_or_default()
    }
}

/// The port of an `http(s)` URL that points at this computer; nothing else qualifies.
fn loopback_port(url: &str) -> Option<u16> {
    let (scheme, rest) = url.split_once("://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.contains('@') { return None; }
    let (host, port) = match authority.strip_prefix('[') {
        Some(v6) => { let (host, tail) = v6.split_once(']')?; (host, tail.strip_prefix(':')) }
        None => match authority.rsplit_once(':') { Some((host, port)) => (host, Some(port)), None => (authority, None) },
    };
    if !["127.0.0.1", "localhost", "::1"].contains(&host) { return None; }
    match (port, scheme) {
        (Some(port), "http" | "https") => port.parse().ok(),
        (None, "http") => Some(80),
        (None, "https") => Some(443),
        _ => None,
    }
}

/// Where OpenCode's host background service listens unless `service.json` says otherwise.
const OPENCODE_SERVICE_PORT: u16 = 49374;

impl Loopback {
    /// `local`: ports the user's own OpenCode config points local models at; they stay reachable.
    fn snapshot(harness: &str, local: &BTreeSet<u16>) -> Result<Option<Self>, String> {
        if harness != "opencode" { return Ok(None); }
        // Two sources, unioned. `netstat` sees every user's sockets but macOS returns it an empty
        // table for some callers (ad-hoc signed binaries such as this app); `lsof` always works but
        // only sees this user's processes. At least one must answer, or the exception is not granted.
        let run = |program: &str, args: &[&str]| std::process::Command::new(program).args(args).stdin(Stdio::null()).stderr(Stdio::null()).output()
            .ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).into_owned());
        let netstat = run("/usr/sbin/netstat", &["-an", "-p", "tcp"]);
        let lsof = run("/usr/sbin/lsof", &["-nP", "-iTCP", "-sTCP:LISTEN", "-Fn"]);
        if netstat.is_none() && lsof.is_none() { return Err("Cannot list host network listeners for the OpenCode sandbox".into()); }
        let mut denied = netstat.map(|text| listening_ports(&text)).unwrap_or_default();
        denied.extend(lsof.map(|text| lsof_ports(&text)).unwrap_or_default());
        denied.insert(OPENCODE_SERVICE_PORT);
        if let Some(port) = dirs::home_dir().map(|h| h.join(".config/opencode/service.json"))
            .and_then(|path| fs::read(path).ok()).and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .and_then(|config| config["port"].as_u64()).and_then(|port| u16::try_from(port).ok()) {
            denied.insert(port);
        }
        denied.retain(|port| !local.contains(port));
        Ok(Some(Self { denied }))
    }

    fn rules(&self) -> String {
        let mut text = String::from("\n; OpenCode's private server listens on, and its CLI connects to, a random loopback port.\n(allow network-bind (local ip \"localhost:*\"))\n(allow network-inbound (local ip \"localhost:*\"))\n(allow network-outbound (remote ip \"localhost:*\"))\n; ...but never to a service that already runs on the host (later rules win).\n");
        for port in &self.denied { text.push_str(&format!("(deny network-outbound (remote ip \"localhost:{port}\"))\n")); }
        text
    }
}

/// Ports with a TCP listener in `netstat -an -p tcp` output: loopback or wildcard addresses, v4 or v6.
fn listening_ports(netstat: &str) -> BTreeSet<u16> {
    netstat.lines().filter(|line| line.starts_with("tcp") && line.contains("LISTEN"))
        .filter_map(|line| line.split_whitespace().nth(3))
        .filter(|local| local.starts_with("127.") || local.starts_with("*.") || local.starts_with("::1.") || local.starts_with("localhost."))
        .filter_map(|local| local.rsplit('.').next()?.parse().ok())
        .collect()
}

/// Ports from `lsof -Fn` output (`n127.0.0.1:8000`, `n*:5000`, `n[::1]:6379`).
fn lsof_ports(lsof: &str) -> BTreeSet<u16> {
    lsof.lines().filter_map(|line| line.strip_prefix('n'))
        .filter(|name| !name.contains("->"))
        .filter(|name| ["127.", "*:", "[::1]:", "[::]:", "localhost:"].iter().any(|prefix| name.starts_with(prefix)))
        .filter_map(|name| name.rsplit(':').next()?.parse().ok())
        .collect()
}

const STATE_DIRS: [&str; 7] = ["configs", "skills", "runtime", "profiles", "memory", "control", "provision"];

/// Appends the variable grants to the base profile. Every path is a parameter.
fn render(read: &BTreeSet<PathBuf>, write: &[PathBuf], loopback: Option<&Loopback>, bridge: Option<&Path>) -> Result<(String, Vec<(String, String)>), String> {
    let mut text = String::from(BASE_PROFILE);
    if let Some(loopback) = loopback { text.push_str(&loopback.rules()); }
    let mut params = Vec::new();
    let mut ancestors = BTreeSet::new();
    let utf8 = |p: &Path| p.to_str().map(str::to_owned).ok_or_else(|| format!("Sandbox paths must be UTF-8: {}", p.display()));
    if let Some(socket) = bridge {
        text.push_str("\n; The host capability bridge (exact socket only, later rules still win).\n");
        text.push_str("(allow network-outbound (remote unix-socket (path-literal (param \"S\"))))\n");
        params.push(("S".into(), utf8(socket)?));
    }
    for (index, path) in read.iter().enumerate() {
        let kind = if path.is_dir() { "subpath" } else { "literal" };
        text.push_str(&format!("(allow file-read* ({kind} (param \"R{index}\")))\n"));
        params.push((format!("R{index}"), utf8(path)?));
        ancestors.extend(path.ancestors().skip(1).map(Path::to_owned));
    }
    for (index, path) in write.iter().enumerate() {
        text.push_str(&format!("(allow file-read* file-write* (subpath (param \"W{index}\")))\n"));
        params.push((format!("W{index}"), utf8(path)?));
        ancestors.extend(path.ancestors().skip(1).map(Path::to_owned));
    }
    // realpath()/getcwd() stat every parent directory. Metadata only: listing or reading
    // an ancestor (for example the real HOME) stays denied.
    for (index, path) in ancestors.iter().filter(|p| p.as_path() != Path::new("/")).enumerate() {
        text.push_str(&format!("(allow file-read-metadata (literal (param \"A{index}\")))\n"));
        params.push((format!("A{index}"), utf8(path)?));
    }
    Ok((text, params))
}

/// Keeps the sandbox's own OpenCode config in step with the host's local-model providers
/// (and removes it when there are none). It is the only config the sandbox's OpenCode has.
fn write_opencode_providers(profile: &Path, config: Option<&Value>) -> Result<(), String> {
    let directory = profile.join(".config/opencode");
    let file = directory.join("opencode.json");
    let Some(config) = config else {
        return match fs::remove_file(&file) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(error(e)),
        };
    };
    fs::create_dir_all(&directory).map_err(error)?;
    let mut temporary = tempfile::NamedTempFile::new_in(&directory).map_err(error)?;
    temporary.write_all(serde_json::to_string_pretty(config).map_err(error)?.as_bytes()).map_err(error)?;
    temporary.persist(&file).map_err(error)?;
    Ok(())
}

/// Points `HOME/.local/share/vulcanus` at the shared memory directory.
fn link_memory(profile: &Path, memory: &Path) -> Result<(), String> {
    let parent = profile.join(".local/share");
    fs::create_dir_all(&parent).map_err(error)?;
    let link = parent.join("vulcanus");
    match fs::read_link(&link) {
        Ok(target) if target == memory => return Ok(()),
        Ok(_) => fs::remove_file(&link).map_err(error)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
        // A real file or directory (for example created by an agent) must not shadow the shared memory.
        Err(_) => match fs::symlink_metadata(&link).map(|m| m.is_dir()) {
            Ok(true) => fs::remove_dir_all(&link).map_err(error)?,
            _ => fs::remove_file(&link).map_err(error)?,
        },
    }
    std::os::unix::fs::symlink(memory, &link).map_err(error)
}

fn explicit_path(command: &Command) -> Result<String, String> {
    command.as_std().get_envs().find(|(key, _)| *key == "PATH")
        .and_then(|(_, value)| value).and_then(OsStr::to_str).map(str::to_owned)
        .ok_or_else(|| "Sandbox commands require an explicit tool-discovery PATH".into())
}

fn helpers() -> Result<PathBuf, String> {
    if unsafe { libc::geteuid() } == 0 { return Err("Refusing to start a user sandbox as root".into()); }
    let helper = canonical(Path::new(SANDBOX_EXEC)).map_err(|e| format!("Required OS component sandbox-exec: {e}"))?;
    let metadata = fs::metadata(&helper).map_err(error)?;
    if metadata.mode() & 0o6022 != 0 || metadata.uid() != 0 {
        return Err(format!("OS helper must be owned by root, non-setuid, and not writable by group/others: {}", helper.display()));
    }
    Ok(helper)
}

fn resolve(program: &OsStr, path: &str) -> Result<PathBuf, String> {
    let p = Path::new(program);
    if p.is_absolute() { canonical(p)?; return Ok(p.to_owned()); }
    if p.components().count() != 1 { return Err(format!("Relative executable paths are not allowed: {}", p.display())); }
    let found = which::which_in(program, Some(path), "/").map_err(|e| format!("Cannot resolve {}: {e}", p.display()))?;
    // PATH entries such as `~/.local/share/../bin` are common. Resolve the directory
    // but keep the file name: multi-call binaries and venv launchers depend on it.
    let (Some(directory), Some(name)) = (found.parent(), found.file_name()) else { return Ok(found); };
    Ok(fs::canonicalize(directory).map_err(|e| format!("{}: {e}", directory.display()))?.join(name))
}

fn canonical(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return Err(format!("Sandbox paths must be absolute and normalized: {}", path.display()));
    }
    fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))
}

fn overlaps(a: &Path, b: &Path) -> bool { a.starts_with(b) || b.starts_with(a) }

fn validate_workspace(workspace: &Path, protected: &[PathBuf], profile: &Path) -> Result<(), String> {
    if !workspace.is_dir() { return Err("Selected workspace is not a directory".into()); }
    let home = dirs::home_dir().and_then(|p| fs::canonicalize(p).ok());
    if workspace == Path::new("/") || home.as_ref().is_some_and(|h| h.starts_with(workspace)) {
        return Err("A workspace must not be the host HOME or one of its ancestors".into());
    }
    for forbidden in ["/System", "/usr", "/bin", "/sbin", "/etc", "/private/etc", "/private/var/db", "/dev", "/Library", "/Applications", "/cores"] {
        if overlaps(workspace, Path::new(forbidden)) {
            return Err(format!("Workspace overlaps a protected system path: {forbidden}"));
        }
    }
    if protected.iter().any(|p| overlaps(workspace, p)) || overlaps(workspace, profile) {
        return Err("Workspace overlaps application state, a runtime, helper, or private profile".into());
    }
    validate_grant(workspace).map_err(|reason| format!("Unsafe working folder: {reason}"))?;
    Ok(())
}

fn validate_grant(path: &Path) -> Result<(), String> {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return Err(format!("Runtime grant must be absolute and normalized: {}", path.display()));
    }
    for forbidden in ["/dev", "/private/var/db", "/private/var/root"] {
        if overlaps(path, Path::new(forbidden)) { return Err(format!("Unsafe runtime grant: {}", path.display())); }
    }
    for broad in ["/Users", "/private", "/private/etc", "/private/tmp", "/private/var", "/etc", "/tmp", "/var", "/opt", "/opt/homebrew", "/usr/local", "/Library", "/Applications", "/System", "/Volumes"] {
        if path == Path::new(broad) { return Err(format!("Runtime grant is too broad: {}", path.display())); }
    }
    if let Some(home) = dirs::home_dir().and_then(|h| fs::canonicalize(h).ok()) {
        if home.starts_with(path) {
            return Err(format!("Runtime grant exposes the host HOME: {}", path.display()));
        }
        for secret in [
            ".local/share/opencode", ".local/share/keyrings", ".local/state", ".claude.json", ".npmrc", ".netrc", ".git-credentials", ".gitconfig",
            "Library/Keychains", "Library/Cookies", "Library/Safari", "Library/Mail", "Library/Messages", "Library/Containers", "Library/Group Containers",
            "Library/Application Support/Google", "Library/Application Support/Firefox", "Library/Application Support/AddressBook", "Library/Application Support/com.apple.TCC",
        ] {
            if overlaps(path, &home.join(secret)) {
                return Err(format!("Runtime grant overlaps host credentials or private application data: {}", path.display()));
            }
        }
    }
    let metadata = fs::metadata(path).map_err(error)?;
    if !metadata.is_file() && !metadata.is_dir() { return Err(format!("Runtime grants must be ordinary files or directories: {}", path.display())); }
    for part in path.components() {
        let s = part.as_os_str().to_string_lossy();
        if [".ssh", ".aws", ".gnupg", ".docker", ".kube", ".claude", ".codex", ".config"].contains(&s.as_ref()) {
            return Err(format!("Runtime grant overlaps a host credential/configuration directory: {}", path.display()));
        }
    }
    Ok(())
}

/// A version-manager or Homebrew installation is one immutable runtime, including its
/// generated launchers, libraries and package-local resources, never the manager's HOME
/// (or the rest of the Cellar).
fn managed_installation(file: &Path) -> Option<PathBuf> {
    for version in file.ancestors() {
        let Some(parent) = version.parent() else { continue };
        let name = |p: &Path| p.file_name().map(OsStr::to_owned).unwrap_or_default();
        // mise/asdf: <manager>/installs/<tool>/<version>
        if let Some(installs) = parent.parent() {
            if installs.file_name() == Some(OsStr::new("installs")) {
                if let Some(manager) = installs.parent() {
                    let known = ["mise", ".asdf", "asdf"].iter().any(|n| manager.file_name() == Some(OsStr::new(n)))
                        || std::env::var_os("MISE_DATA_DIR").is_some_and(|path| manager == Path::new(&path));
                    if known { return Some(version.to_owned()); }
                }
            }
            // Homebrew: <prefix>/Cellar/<formula>/<version>
            if installs.file_name() == Some(OsStr::new("Cellar")) { return Some(version.to_owned()); }
            // nvm: ~/.nvm/versions/node/<version>
            if name(parent) == "node" && name(installs) == "versions" {
                let nvm = installs.parent();
                if nvm.is_some_and(|n| n.file_name() == Some(OsStr::new(".nvm"))
                    || std::env::var_os("NVM_DIR").is_some_and(|dir| n == Path::new(&dir))) {
                    return Some(version.to_owned());
                }
            }
        }
        // fnm: <fnm>/node-versions/<version>/installation
        if name(version) == "installation" && parent.parent().is_some_and(|p| p.file_name() == Some(OsStr::new("node-versions"))) {
            return Some(parent.to_owned());
        }
    }
    None
}

/// Absolute, non-system dylib install names a Mach-O executable or library links against.
/// Weak, re-exported and upward links are included; `@rpath`-style names are not followed
/// (Homebrew links absolutely) and system libraries come from the dyld shared cache.
fn macho_dependencies(file: &Path) -> Result<Vec<PathBuf>, String> {
    const DYLIB_COMMANDS: [u32; 5] = [0xc, 0x20, 0x8000_0018, 0x8000_001f, 0x8000_0023];
    const CPU_ARM64: u32 = 0x0100_000c;
    const CPU_X86_64: u32 = 0x0100_0007;
    let host = if cfg!(target_arch = "aarch64") { CPU_ARM64 } else { CPU_X86_64 };
    let mut file = File::open(file).map_err(error)?;
    let mut head = [0u8; 8];
    if file.read_exact(&mut head).is_err() { return Ok(Vec::new()); }
    let mut base = 0u64;
    if u32::from_be_bytes(head[0..4].try_into().unwrap()) == 0xcafe_babe {
        // Universal binary: pick this machine's slice.
        let count = u32::from_be_bytes(head[4..8].try_into().unwrap()).min(16);
        let mut found = None;
        for _ in 0..count {
            let mut entry = [0u8; 20];
            if file.read_exact(&mut entry).is_err() { return Ok(Vec::new()); }
            if u32::from_be_bytes(entry[0..4].try_into().unwrap()) == host {
                found = Some(u32::from_be_bytes(entry[8..12].try_into().unwrap()) as u64);
                break;
            }
        }
        let Some(offset) = found else { return Ok(Vec::new()) };
        base = offset;
    }
    file.seek(SeekFrom::Start(base)).map_err(error)?;
    let mut header = [0u8; 32];
    if file.read_exact(&mut header).is_err() || u32::from_le_bytes(header[0..4].try_into().unwrap()) != 0xfeed_facf {
        return Ok(Vec::new());
    }
    let count = u32::from_le_bytes(header[16..20].try_into().unwrap());
    let size = u32::from_le_bytes(header[20..24].try_into().unwrap()) as usize;
    if size > 1 << 20 { return Ok(Vec::new()); }
    let mut commands = vec![0u8; size];
    if file.read_exact(&mut commands).is_err() { return Ok(Vec::new()); }
    let (mut offset, mut found) = (0usize, Vec::new());
    for _ in 0..count {
        if offset + 8 > commands.len() { break; }
        let command = u32::from_le_bytes(commands[offset..offset + 4].try_into().unwrap());
        let length = u32::from_le_bytes(commands[offset + 4..offset + 8].try_into().unwrap()) as usize;
        if length < 8 || offset + length > commands.len() { break; }
        if DYLIB_COMMANDS.contains(&command) && length > 24 {
            let name = u32::from_le_bytes(commands[offset + 8..offset + 12].try_into().unwrap()) as usize;
            if name < length {
                let bytes = &commands[offset + name..offset + length];
                let end = bytes.iter().position(|b| *b == 0).unwrap_or(bytes.len());
                if let Ok(name) = std::str::from_utf8(&bytes[..end]) {
                    if name.starts_with('/') && !name.starts_with("/usr/lib/") && !name.starts_with("/System/") {
                        found.push(PathBuf::from(name));
                    }
                }
            }
        }
        offset += length;
    }
    // Only libraries that exist: stale install names of optional dependencies are ignored.
    found.retain(|p| p.exists());
    Ok(found)
}

fn node_package(file: &Path) -> Option<PathBuf> {
    let components: Vec<_> = file.components().collect();
    let index = components.iter().rposition(|c| c.as_os_str() == "node_modules")?;
    let name = components.get(index + 1)?.as_os_str().to_string_lossy();
    let end = index + if name.starts_with('@') { 3 } else { 2 };
    if components.len() < end { return None; }
    Some(components[..end].iter().collect())
}

/// Resolve installed npm dependencies using Node's ancestor search without
/// mounting an entire global node_modules (and unrelated installed tools).
fn node_dependencies(package: &Path) -> Result<Vec<PathBuf>, String> {
    let manifest = package.join("package.json");
    if !manifest.is_file() { return Ok(Vec::new()); }
    let bytes = fs::read(&manifest).map_err(error)?;
    let metadata: Value = serde_json::from_slice(&bytes)
        .map_err(|e| format!("Cannot read installed CLI metadata {}: {e}", manifest.display()))?;
    let mut dependencies = BTreeSet::new();
    for section in ["dependencies", "optionalDependencies", "peerDependencies"] {
        if let Some(names) = metadata.get(section).and_then(Value::as_object) {
            for name in names.keys() {
                let parts: Vec<_> = name.split('/').collect();
                let valid = if name.starts_with('@') { parts.len() == 2 } else { parts.len() == 1 };
                if !valid || parts.iter().any(|part| part.is_empty() || *part == "." || *part == ".." || part.contains('\\')) {
                    return Err(format!("Unsafe installed npm dependency name: {name}"));
                }
                for ancestor in package.ancestors() {
                    let candidate = ancestor.join("node_modules").join(name);
                    if candidate.is_dir() {
                        dependencies.insert(candidate);
                        break;
                    }
                }
            }
        }
    }
    Ok(dependencies.into_iter().collect())
}

fn private_dir(path: &Path) -> Result<(), String> {
    if !path.is_absolute() { return Err("Sandbox storage must be absolute".into()); }
    let mut current = PathBuf::new();
    for part in path.components() {
        if matches!(part, Component::ParentDir | Component::CurDir) { return Err("Sandbox storage must be normalized".into()); }
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(m) if m.file_type().is_symlink() || !m.is_dir() => return Err(format!("Sandbox storage must not traverse symlinks or non-directories: {}", current.display())),
            Ok(_) => {},
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                fs::DirBuilder::new().mode(0o700).create(&current).map_err(error)?;
            }
            Err(e) => return Err(error(e)),
        }
    }
    let m = fs::metadata(path).map_err(error)?;
    if m.uid() != unsafe { libc::geteuid() } || m.mode() & 0o077 != 0 {
        return Err(format!("Private sandbox directory must be owned by this user with mode 0700: {}", path.display()));
    }
    Ok(())
}

fn private_file(path: &Path) -> Result<File, String> {
    OpenOptions::new().read(true).write(true).create(true).mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC).open(path).map_err(error)
}

fn atomic_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("Missing private file parent")?;
    private_dir(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(error)?;
    file.write_all(bytes).map_err(error)?;
    file.persist(path).map_err(error)?;
    Ok(())
}

/// macOS has no parent-death signal: the process group is killed when the owning handle drops
/// or is cancelled, and stdio harnesses exit on their own when the app's pipes close. Descriptors
/// the app happens to hold are marked close-on-exec so none cross into the workload.
fn lifecycle(command: &mut Command) {
    command.kill_on_drop(true).process_group(0);
    unsafe {
        command.pre_exec(|| {
            // CLOEXEC (not close) leaves Tokio's exec-error pipe usable until exec.
            let limit = libc::getdtablesize().clamp(0, 16384);
            for fd in 3..limit {
                if libc::fcntl(fd, libc::F_GETFD) >= 0 { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC); }
            }
            Ok(())
        });
    }
}

struct ProcessTree(tokio::process::Child, Option<u32>);
impl Drop for ProcessTree {
    fn drop(&mut self) {
        if let Some(pid) = self.1 { unsafe { libc::kill(-(pid as i32), libc::SIGKILL); } }
        let _ = self.0.start_kill();
    }
}

async fn capture(mut command: Command, cancel: &CancellationToken, timeout: Duration) -> Result<Output, String> {
    if cancel.is_cancelled() { return Err("Sandbox operation cancelled".into()); }
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let child = command.spawn().map_err(|e| format!("Sandbox process failed to start: {e}"))?;
    let pid = child.id();
    let mut child = ProcessTree(child, pid);
    let mut stdout = child.0.stdout.take().ok_or("Missing sandbox stdout")?;
    let mut stderr = child.0.stderr.take().ok_or("Missing sandbox stderr")?;
    let result = tokio::select! {
        _ = cancel.cancelled() => Err("Sandbox operation cancelled".into()),
        _ = tokio::time::sleep(timeout) => Err("Sandbox operation timed out".into()),
        result = async {
            let mut out = Vec::new(); let mut err = Vec::new();
            let (status, _, _) = tokio::try_join!(child.0.wait(), stdout.read_to_end(&mut out), stderr.read_to_end(&mut err)).map_err(error)?;
            if !status.success() {
                return Err(format!("Sandbox operation failed ({status}): {}", String::from_utf8_lossy(&err)));
            }
            Ok(Output { status, stdout: out, stderr: err })
        } => result,
    };
    if result.is_ok() { child.1 = None; }
    result
}

fn error(e: impl std::fmt::Display) -> String { e.to_string() }

/// argv: 1 sandbox HOME, 2 host HOME, 3 sandbox root, 4-8 pinned versions, 9 host loopback port.
const PROBE: &str = r#"
import asyncio,ctypes,errno,json,os,pathlib,socket,sys
import numpy,pandas,dateutil,six
home,real,root,py,np,pd,du,sx,port = sys.argv[1:10]
assert sys.version.split()[0] == py, sys.version
assert numpy.__version__ == np, numpy.__version__
assert pandas.__version__ == pd, pandas.__version__
assert dateutil.__version__ == du and six.__version__ == sx
libsystem = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
libsystem.sandbox_check.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
assert libsystem.sandbox_check(os.getpid(), None, 0) != 0, 'Seatbelt profile is not applied'
assert os.environ['HOME'] == home
assert 'SSH_AUTH_SOCK' not in os.environ and 'DBUS_SESSION_BUS_ADDRESS' not in os.environ
assert 'OPENAI_API_KEY' not in os.environ and 'ANTHROPIC_API_KEY' not in os.environ
def refused(call, *args):
    try: call(*args)
    except OSError as e: return e.errno in (errno.EPERM, errno.EACCES)
    return False
assert not real or refused(os.listdir, real), 'host HOME is readable'
assert refused(os.listdir, os.path.join(root, 'control')), 'private sandbox state is readable'
assert refused(os.listdir, os.path.join(root, 'profiles')), 'sibling harness profiles are listable'
assert refused(pathlib.Path(sys.prefix, 'sandbox-write-probe').write_text, 'forbidden'), 'baseline Python is writable'
assert not real or refused(pathlib.Path(real, 'sandbox-write-probe').write_text, 'forbidden'), 'host HOME is writable'
with open(os.path.join(os.environ['TMPDIR'], 'sandbox-write-probe'), 'w') as f: f.write('private temporary folder')
assert numpy.array([1,2,3]).sum() == 6
assert pandas.DataFrame({'x':[1,2]}).x.sum() == 3
assert refused(socket.create_connection, ('127.0.0.1', int(port)), 3), 'host loopback service reachable'
if os.path.exists('/var/run/syslog'):
    s = socket.socket(socket.AF_UNIX)
    assert refused(s.connect, '/var/run/syslog'), 'host Unix socket reachable'
a, b = socket.socketpair()
a.send(b'private IPC')
assert b.recv(11) == b'private IPC'
a.close(); b.close()
asyncio.run(asyncio.sleep(0))
print(json.dumps({'version':sys.version.split()[0],'numpy':numpy.__version__,'pandas':pandas.__version__}))
"#;

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn lock_matches_version_constants() {
        // Every pinned package must appear in the lock exactly once, with hashes
        // and nothing else, so the constants (and the probe) cannot drift.
        let mut pinned = Vec::new();
        for line in LOCK.lines().filter(|l| !l.trim_start().starts_with('#') && !l.trim().is_empty()) {
            if line.starts_with(char::is_whitespace) {
                assert!(line.trim_start().starts_with("--hash=sha256:"), "unexpected lock line: {line}");
            } else {
                let requirement = line.split_whitespace().next().unwrap();
                pinned.push(requirement.trim_end_matches('\\').to_owned());
            }
        }
        pinned.sort();
        let mut expected = vec![
            format!("numpy=={NUMPY}"), format!("pandas=={PANDAS}"),
            format!("python-dateutil=={DATEUTIL}"), format!("six=={SIX}"),
        ];
        expected.sort();
        assert_eq!(pinned, expected);
        assert!(LOCK.lines().filter(|l| !l.starts_with('#') && !l.trim().is_empty()).all(|l| l.contains("--hash=") || l.ends_with('\\')), "every requirement needs a hash");
    }

    #[test]
    fn ready_stamp_changes_with_interpreter() {
        assert!(stamp().contains(&format!("python=={PYTHON}")));
        assert!(stamp().ends_with(LOCK));
        assert_ne!(stamp(), LOCK);
    }

    #[test]
    fn rejects_system_and_runtime_workspace_overlaps() {
        let temp = tempfile::tempdir().unwrap();
        let temp = fs::canonicalize(temp.path()).unwrap();
        let runtime = temp.join("runtime");
        fs::create_dir(&runtime).unwrap();
        let profile = temp.join("profile");
        assert!(validate_workspace(Path::new("/"), &[], &profile).is_err());
        assert!(validate_workspace(Path::new("/usr"), &[], &profile).is_err());
        assert!(validate_workspace(Path::new("/System/Library"), &[], &profile).is_err());
        assert!(validate_workspace(&temp, &[runtime.clone()], &profile).is_err());
        assert!(validate_workspace(&runtime, &[runtime.clone()], &profile).is_err());
        // Ordinary folders, including ones under the per-user temp area, are fine.
        let work = temp.join("work");
        fs::create_dir(&work).unwrap();
        assert!(validate_workspace(&work, &[runtime], &profile).is_ok());
    }

    #[test]
    fn rejects_symlinked_storage_and_workspace_aliases() {
        let temp = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(temp.path()).unwrap();
        let real = base.join("real");
        fs::create_dir(&real).unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o700)).unwrap();
        let alias = base.join("alias");
        std::os::unix::fs::symlink(&real, &alias).unwrap();
        assert!(private_dir(&alias).is_err());
        let resolved = canonical(&alias).unwrap();
        assert!(validate_workspace(&resolved, &[real], &base.join("profile")).is_err());
    }

    #[test]
    fn rejects_credential_socket_and_ancestor_grants() {
        for path in ["/", "/Users", "/private/tmp", "/private/var", "/etc", "/tmp", "/dev/null", "/opt/homebrew"] {
            assert!(validate_grant(Path::new(path)).is_err(), "{path}");
        }
        if let Some(home) = dirs::home_dir().and_then(|h| fs::canonicalize(h).ok()) {
            assert!(validate_grant(&home).is_err());
            for secret in [".ssh", "Library/Keychains"] {
                let path = home.join(secret);
                if path.exists() { assert!(validate_grant(&path).is_err(), "{secret}"); }
            }
        }
        let temp = tempfile::tempdir().unwrap();
        let socket = temp.path().join("socket");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        assert!(validate_grant(&socket).is_err());
    }

    #[test]
    fn version_manager_and_homebrew_installations_are_whole_units() {
        let installed = |path: &str| managed_installation(Path::new(path));
        assert_eq!(installed("/opt/homebrew/Cellar/node/25.1.0/bin/node"), Some("/opt/homebrew/Cellar/node/25.1.0".into()));
        assert_eq!(installed("/home/u/.nvm/versions/node/v26.1.0/bin/node"), Some("/home/u/.nvm/versions/node/v26.1.0".into()));
        assert_eq!(installed("/home/u/.local/share/mise/installs/node/26/bin/node"), Some("/home/u/.local/share/mise/installs/node/26".into()));
        assert_eq!(installed("/home/u/.local/share/fnm/node-versions/v26.1.0/installation/bin/node"), Some("/home/u/.local/share/fnm/node-versions/v26.1.0".into()));
        assert_eq!(installed("/opt/homebrew/bin/bun"), None);
        assert_eq!(installed("/usr/bin/git"), None);
        assert_eq!(installed("/home/u/random/installs/node/26/bin/node"), None);
    }

    #[test]
    fn npm_dependency_inventory_excludes_unrelated_tools() {
        let temp = tempfile::tempdir().unwrap();
        let modules = temp.path().join("node_modules");
        let package = modules.join("@vendor/cli");
        let dependency = modules.join("needed");
        fs::create_dir_all(&package).unwrap();
        fs::create_dir_all(&dependency).unwrap();
        fs::create_dir_all(modules.join("unrelated")).unwrap();
        fs::write(package.join("package.json"), r#"{"dependencies":{"needed":"1"},"optionalDependencies":{"absent":"1"}}"#).unwrap();
        assert_eq!(node_dependencies(&package).unwrap(), vec![dependency]);
        fs::write(package.join("package.json"), r#"{"dependencies":{"../secret":"1"}}"#).unwrap();
        assert!(node_dependencies(&package).is_err());
    }

    /// A minimal arm64/x86-64 Mach-O image with the given dylib load commands.
    fn macho(libraries: &[&str]) -> Vec<u8> {
        let mut commands = Vec::new();
        for library in libraries {
            let mut name = library.as_bytes().to_vec();
            name.push(0);
            while name.len() % 8 != 0 { name.push(0); }
            let length = (24 + name.len()) as u32;
            commands.extend(0xcu32.to_le_bytes());
            commands.extend(length.to_le_bytes());
            commands.extend(24u32.to_le_bytes());
            commands.extend([0u8; 12]);
            commands.extend(name);
        }
        let mut image = Vec::new();
        image.extend(0xfeed_facfu32.to_le_bytes());
        image.extend([0u8; 12]);
        image.extend((libraries.len() as u32).to_le_bytes());
        image.extend((commands.len() as u32).to_le_bytes());
        image.extend([0u8; 8]);
        image.extend(commands);
        image
    }

    #[test]
    fn macho_dependencies_keep_only_existing_non_system_libraries() {
        let temp = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(temp.path()).unwrap();
        let library = base.join("libneeded.dylib");
        fs::write(&library, "x").unwrap();
        let tool = base.join("tool");
        let present = library.to_str().unwrap();
        fs::write(&tool, macho(&["/usr/lib/libSystem.B.dylib", "/System/Library/Frameworks/Security.framework/Security", "@rpath/libx.dylib", present, "/opt/stale/libgone.dylib"])).unwrap();
        assert_eq!(macho_dependencies(&tool).unwrap(), vec![library]);
        // Scripts, short files and truncated images are not an error.
        fs::write(&tool, "#!/bin/sh\n").unwrap();
        assert!(macho_dependencies(&tool).unwrap().is_empty());
        fs::write(&tool, &macho(&["/opt/x"])[..20]).unwrap();
        assert!(macho_dependencies(&tool).unwrap().is_empty());
        // A real system binary links only the dyld shared cache.
        assert!(macho_dependencies(Path::new("/bin/ls")).unwrap().is_empty());
    }

    #[test]
    fn profile_is_deny_by_default_and_parameterizes_every_path() {
        let temp = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(temp.path()).unwrap();
        let tool = base.join("tools/bin/tool");
        fs::create_dir_all(tool.parent().unwrap()).unwrap();
        fs::write(&tool, "x").unwrap();
        let work = base.join("evil\") (allow file-write* (subpath \"");
        fs::create_dir(&work).unwrap();
        let read: BTreeSet<_> = [tool.clone(), base.join("tools")].into();
        let (text, params) = render(&read, &[work.clone()], None, None).unwrap();
        assert!(text.starts_with("(version 1)\n(deny default)"));
        assert!(text.contains(r#"(literal (param "R"#) && text.contains(r#"(subpath (param "R"#));
        // Hostile path text can only ever be a parameter value, never policy.
        assert!(!text.contains("evil"));
        assert!(params.iter().any(|(k, v)| k == "W0" && Path::new(v) == work));
        // Ancestors are metadata-only.
        let ancestor = params.iter().find(|(k, v)| k.starts_with('A') && Path::new(v) == base).expect("ancestor param");
        assert!(text.contains(&format!("(allow file-read-metadata (literal (param \"{}\")))", ancestor.0)));
        assert!(!text.contains("(allow file-read* (subpath (param \"A"));
        // Loopback denial must follow the internet allowance because later rules win.
        assert!(text.find("(remote ip \"*:*\")").unwrap() < text.find("(deny network-outbound (remote ip \"localhost:*\"))").unwrap());
        assert!(!text.contains("network-bind") && !text.contains("network-inbound"));
    }

    /// Runs against the real `sandbox-exec`; nothing is executed in the workload.
    struct Fixture { _temp: tempfile::TempDir, sandbox: MacSandbox, path: String, workspace: PathBuf, secret: PathBuf }
    fn fixture() -> Fixture {
        let temp = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(temp.path()).unwrap();
        let bin = base.join("bin");
        fs::create_dir(&bin).unwrap();
        let resources = base.join("resources");
        fs::create_dir(&resources).unwrap();
        let sandbox = MacSandbox::new(base.join("data"), resources);
        fs::create_dir_all(sandbox.python().parent().unwrap()).unwrap();
        fs::write(sandbox.python(), "not python").unwrap();
        let workspace = base.join("work");
        fs::create_dir(&workspace).unwrap();
        let secret = base.join("host-secret");
        fs::write(&secret, "secret").unwrap();
        Fixture { _temp: temp, sandbox, path: bin.to_string_lossy().into_owned(), workspace, secret }
    }
    fn arguments(command: &Command) -> Vec<String> {
        command.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect()
    }
    fn param<'a>(arguments: &'a [String], name: &str) -> Option<&'a str> {
        arguments.windows(2).find(|w| w[0] == "-D" && w[1].starts_with(&format!("{name}="))).map(|w| &w[1][name.len() + 1..])
    }
    fn has(arguments: &[String], sequence: &[&str]) -> bool {
        arguments.windows(sequence.len()).any(|w| w.iter().zip(sequence).all(|(a, b)| a == b))
    }

    #[test]
    fn command_confines_the_workload() {
        let f = fixture();
        let mut input = Command::new("python");
        input.env("PATH", &f.path).env("OPENAI_API_KEY", "host-secret")
            .env("OPENCODE_CONFIG_CONTENT", "{}").args(["-I", "-c", "pass"]).current_dir(&f.workspace);
        let out = f.sandbox.command(input, "python", Some(&f.workspace), &[]).unwrap();
        let args = arguments(&out);
        let ws = f.workspace.to_string_lossy().into_owned();
        assert_eq!(out.as_std().get_program(), SANDBOX_EXEC);
        assert_eq!(args[0], "-p");
        assert!(args[1].contains("(deny default)"));
        // Filesystem: the workspace and private profile are writable; nothing else of the host leaks in.
        let writable: Vec<_> = args.windows(2).filter(|w| w[0] == "-D" && w[1].starts_with('W')).map(|w| w[1].clone()).collect();
        assert!(writable.iter().any(|w| w.ends_with(&format!("={ws}"))), "{writable:?}");
        assert!(writable.iter().any(|w| w.ends_with("/profiles/python")));
        assert!(writable.iter().any(|w| w.ends_with("/memory")));
        assert_eq!(writable.len(), 3);
        assert!(!args.iter().any(|a| a.contains(&*f.secret.to_string_lossy())));
        let runtime = f.sandbox.root.join("runtime");
        assert!(args.iter().any(|a| a.starts_with('R') && a.ends_with(&format!("={}", runtime.display()))));
        // The managed interpreter is the program; arguments follow it unchanged.
        assert_eq!(&args[args.len() - 4..], [f.sandbox.python().to_str().unwrap(), "-I", "-c", "pass"]);
        // Environment: only the explicit allow-list reaches the workload.
        let environment: std::collections::BTreeMap<_, _> = out.as_std().get_envs()
            .filter_map(|(k, v)| Some((k.to_string_lossy().into_owned(), v?.to_string_lossy().into_owned()))).collect();
        let profile = f.sandbox.root.join("profiles/python").to_string_lossy().into_owned();
        assert_eq!(environment["HOME"], profile);
        assert_eq!(environment["TMPDIR"], format!("{profile}/tmp"));
        assert_eq!(environment["CLAUDE_CODE_TMPDIR"], format!("{profile}/tmp"));
        assert!(environment["PATH"].starts_with(&f.sandbox.root.join("runtime/venv/bin").to_string_lossy().into_owned()));
        assert_eq!(environment["OPENCODE_CONFIG_CONTENT"], "{}");
        assert_eq!(environment["PYTHONNOUSERSITE"], "1");
        assert!(!environment.contains_key("OPENAI_API_KEY"), "{environment:?}");
        assert_eq!(out.as_std().get_current_dir(), Some(f.workspace.as_path()));
        // The shared memory directory is reachable through HOME.
        assert_eq!(fs::read_link(f.sandbox.root.join("profiles/python/.local/share/vulcanus")).unwrap(), f.sandbox.root.join("memory"));
    }

    #[test]
    fn memory_link_replaces_anything_that_shadows_it() {
        let temp = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(temp.path()).unwrap();
        let (profile, memory) = (base.join("profile"), base.join("memory"));
        fs::create_dir_all(profile.join(".local/share/vulcanus/nested")).unwrap();
        fs::create_dir(&memory).unwrap();
        link_memory(&profile, &memory).unwrap();
        let link = profile.join(".local/share/vulcanus");
        assert_eq!(fs::read_link(&link).unwrap(), memory);
        link_memory(&profile, &memory).unwrap();
        fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink(base.join("elsewhere"), &link).unwrap();
        link_memory(&profile, &memory).unwrap();
        assert_eq!(fs::read_link(&link).unwrap(), memory);
    }

    #[test]
    fn resolve_normalizes_path_entries_but_keeps_the_program_name() {
        let temp = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(temp.path()).unwrap();
        fs::create_dir_all(base.join("a")).unwrap();
        fs::create_dir_all(base.join("real")).unwrap();
        fs::write(base.join("real/tool-1.2"), "x").unwrap();
        fs::set_permissions(base.join("real/tool-1.2"), fs::Permissions::from_mode(0o755)).unwrap();
        std::os::unix::fs::symlink("tool-1.2", base.join("real/tool")).unwrap();
        std::os::unix::fs::symlink(base.join("real"), base.join("alias")).unwrap();
        let path = format!("{}/a/../alias", base.display());
        let found = resolve(OsStr::new("tool"), &path).unwrap();
        assert_eq!(found, base.join("real/tool"));
        assert!(canonical(&found).is_ok());
    }

    #[test]
    fn command_rejects_unsafe_requests() {
        let f = fixture();
        let build = |harness: &str, workspace: Option<&Path>, cwd: Option<&Path>| {
            let mut input = Command::new("python");
            input.env("PATH", &f.path);
            if let Some(cwd) = cwd { input.current_dir(cwd); }
            f.sandbox.command(input, harness, workspace, &[])
        };
        assert!(build("python", Some(&f.workspace), None).is_ok());
        assert!(build("emacs", Some(&f.workspace), None).unwrap_err().contains("Unknown sandbox profile"));
        // A workspace may not cover the managed runtime or private state.
        assert!(build("python", Some(&f.sandbox.root.join("runtime")), None).is_err());
        assert!(build("python", Some(&f.sandbox.root), None).is_err());
        // The working directory must stay inside the workspace.
        assert!(build("python", Some(&f.workspace), Some(f.secret.parent().unwrap())).unwrap_err().contains("outside the selected workspace"));
        // Commands must opt in to an explicit tool-discovery PATH.
        assert!(f.sandbox.command(Command::new("python"), "python", Some(&f.workspace), &[]).unwrap_err().contains("PATH"));
        // Read-only grants may not expose private state or writable profiles.
        let mut input = Command::new("python");
        input.env("PATH", &f.path);
        assert!(f.sandbox.command(input, "python", Some(&f.workspace), &[f.sandbox.root.join("profiles")]).is_err());
        let mut input = Command::new("python");
        input.env("PATH", &f.path);
        assert!(f.sandbox.command(input, "python", Some(&f.workspace), &[f.sandbox.root.join("control")]).is_err());
    }

    #[tokio::test]
    async fn wrap_refuses_until_the_runtime_is_ready() {
        let f = fixture();
        let mut input = Command::new("python");
        input.env("PATH", &f.path);
        assert!(f.sandbox.wrap(input, "python", None, &[]).await.unwrap_err().contains("Prepare the private Python runtime"));
        // A stale stamp (e.g. another interpreter) is not ready either.
        let runtime = f.sandbox.root.join("runtime");
        fs::write(runtime.join("requirements.lock"), LOCK).unwrap();
        fs::write(runtime.join("ready.lock"), LOCK).unwrap();
        let mut input = Command::new("python");
        input.env("PATH", &f.path);
        assert!(f.sandbox.wrap(input, "python", None, &[]).await.is_err());
    }

    #[test]
    fn skill_snapshots_are_read_only_and_confined_to_the_skills_folder() {
        let f = fixture();
        let skills = f.sandbox.root.join("skills/snapshot");
        fs::create_dir(&skills).unwrap();
        for harness in ["claude", "codex", "opencode"] {
            let mut input = Command::new("python");
            input.env("PATH", &f.path);
            let command = f.sandbox.command_with_skills(input, harness, Some(&f.workspace), &[], Some(&skills)).unwrap();
            let args = arguments(&command);
            let skills = skills.to_str().unwrap();
            let granted = args.windows(2).any(|w| w[0] == "-D" && w[1].starts_with('R') && w[1].ends_with(&format!("={skills}")));
            assert!(granted, "{harness}: snapshot must be readable");
            assert!(!args.iter().any(|a| a.starts_with('W') && a.ends_with(&format!("={skills}"))), "{harness}: snapshot must not be writable");
        }
        let mut input = Command::new("python");
        input.env("PATH", &f.path);
        assert!(f.sandbox.command_with_skills(input, "claude", None, &[], Some(&f.workspace)).unwrap_err().contains("private sandbox skills"));
    }

    #[test]
    fn helper_is_the_system_sandbox_exec() {
        assert_eq!(helpers().unwrap(), PathBuf::from(SANDBOX_EXEC));
        assert!(param(&[], "R0").is_none() && !has(&[], &["-p"]));
    }

    /// Enforcement, not construction: real processes under the real kernel policy. Needs no
    /// network and no provisioning because it uses the system Python-free toolbox in /bin.
    #[tokio::test]
    async fn kernel_enforces_the_profile_on_a_real_process() {
        let f = fixture();
        let home = fs::canonicalize(dirs::home_dir().unwrap()).unwrap();
        let script = r#"
set -u
[ "$HOME" = "$1" ] || { echo "HOME=$HOME"; exit 10; }
ls "$2" >/dev/null 2>&1 && { echo "host HOME readable"; exit 11; }
cat "$3" >/dev/null 2>&1 && { echo "host secret readable"; exit 12; }
echo ok > "$4/inside" || { echo "workspace not writable"; exit 13; }
echo x > "$2/outside" 2>/dev/null && { echo "host HOME writable"; exit 14; }
echo x > "$TMPDIR/t" || { echo "tmp not writable"; exit 15; }
[ -z "${OPENAI_API_KEY:-}" ] || { echo "env leaked"; exit 16; }
# The per-user temp dir is shared with the host (xcrun's tool cache lives there): never writable.
echo x > "$5/xcrun_db" 2>/dev/null && { echo "host temp writable"; exit 17; }
echo confined
"#;
        let host_temp = std::process::Command::new("/usr/bin/getconf").arg("DARWIN_USER_TEMP_DIR").output().unwrap();
        let host_temp = String::from_utf8(host_temp.stdout).unwrap().trim().trim_end_matches('/').to_owned();
        assert!(!host_temp.is_empty());
        let mut input = Command::new("/bin/sh");
        input.env("PATH", &f.path).env("OPENAI_API_KEY", "host-secret").current_dir(&f.workspace)
            .args(["-c", script, "sh"])
            .arg(f.sandbox.root.join("profiles/python")).arg(&home).arg(&f.secret).arg(&f.workspace).arg(&host_temp);
        let command = f.sandbox.command(input, "python", Some(&f.workspace), &[]).unwrap();
        let output = capture(command, &CancellationToken::new(), Duration::from_secs(30)).await.unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "confined");
        assert_eq!(fs::read_to_string(f.workspace.join("inside")).unwrap().trim(), "ok");
        assert!(!home.join("outside").exists());
    }

    /// Kernel-enforced proof that the sandbox can reach the host bridge. The
    /// sandboxed process is the real app binary running its hidden bridge command.
    #[tokio::test]
    #[ignore = "requires the built app binary, a real sandbox-exec and the host supervisor"]
    async fn sandboxed_bridge_reaches_the_host_supervisor() {
        use crate::host::{HostLaunch, Supervisor};
        use std::sync::Arc;

        let f = fixture();
        // The supervisor and the sandbox profile must agree on the socket path.
        let data = f.sandbox.root.parent().unwrap().to_owned();
        let cancel = CancellationToken::new();
        let supervisor = Arc::new(Supervisor::new(&data, cancel.clone()));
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
        let socket_dir = supervisor.socket().parent().unwrap().to_owned();
        let app = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/debug/vulcanus-ui");
        assert!(app.is_file(), "build the app first: cargo build --manifest-path src-tauri/Cargo.toml");

        let mut input = Command::new(&app);
        input.args([crate::host::SUBCOMMAND, &supervisor.socket().to_string_lossy(), "echo", "host"])
            .env("PATH", &f.path)
            .current_dir(&f.workspace)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let command = f.sandbox.command_with_skills(input, "python", Some(&f.workspace), &[socket_dir], None).unwrap();
        let output = capture(command, &cancel, Duration::from_secs(30)).await.unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "from host");
        cancel.cancel();
        task.await.unwrap();
    }

    #[test]
    fn bridge_socket_rule_is_compiled_as_a_parameter() {
        let socket = PathBuf::from("/tmp/vulcanus-bridge-test.sock");
        let (text, params) = render(&BTreeSet::new(), &[], None, Some(&socket)).unwrap();
        assert!(text.contains("(remote unix-socket (path-literal (param \"S\")))"));
        assert!(params.iter().any(|(key, value)| key == "S" && value == socket.to_str().unwrap()));
        let mut command = std::process::Command::new(SANDBOX_EXEC);
        command.arg("-p").arg(&text);
        for (key, value) in &params { command.arg("-D").arg(format!("{key}={value}")); }
        command.arg("/usr/bin/true");
        assert!(command.status().unwrap().success(), "the kernel must accept the bridge profile");
    }

    #[test]
    fn listener_snapshot_reads_loopback_and_wildcard_tcp_listeners() {
        let netstat = "Active Internet connections (including servers)\n\
Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)\n\
tcp4       0      0  127.0.0.1.8000         *.*                    LISTEN\n\
tcp6       0      0  *.50901                *.*                    LISTEN\n\
tcp4       0      0  *.5000                 *.*                    LISTEN\n\
tcp6       0      0  ::1.6379               *.*                    LISTEN\n\
tcp4       0      0  192.168.1.5.9999       *.*                    LISTEN\n\
tcp4       0      0  127.0.0.1.49721        127.0.0.1.52000        ESTABLISHED\n\
udp4       0      0  *.5353                 *.*\n";
        assert_eq!(listening_ports(netstat), BTreeSet::from([5000, 6379, 8000, 50901]));
        let lsof = "p123\nf7\nn127.0.0.1:8000\nf8\nn*:5000\nf9\nn[::1]:6379\nf10\nn192.168.1.5:9999\nf11\nn127.0.0.1:49721->127.0.0.1:52000\n";
        assert_eq!(lsof_ports(lsof), BTreeSet::from([5000, 6379, 8000]));
        assert!(listening_ports("").is_empty());
        // Only OpenCode gets the exception, and a failure to enumerate listeners must not widen it.
        assert!(Loopback::snapshot("claude", &BTreeSet::new()).unwrap().is_none());
        assert!(Loopback::snapshot("python", &BTreeSet::new()).unwrap().is_none());
        let opencode = Loopback::snapshot("opencode", &BTreeSet::new()).unwrap().unwrap();
        assert!(opencode.denied.contains(&OPENCODE_SERVICE_PORT));
    }

    #[test]
    fn only_loopback_providers_are_imported_and_only_their_ports_reopen() {
        for (url, port) in [
            ("http://127.0.0.1:8000/v1", Some(8000)), ("http://localhost:11434/v1", Some(11434)), ("https://localhost/v1", Some(443)),
            ("http://[::1]:1234/v1", Some(1234)), ("http://localhost/v1", Some(80)),
            ("https://api.openai.com/v1", None), ("http://127.0.0.1.evil.example:8000/v1", None), ("http://localhost@evil.example:80/", None),
            ("http://192.168.1.5:8000/v1", None), ("http://0.0.0.0:8000", None), ("ftp://localhost:21", None), ("not a url", None),
        ] {
            assert_eq!(loopback_port(url), port, "{url}");
        }
        let host = json!({
            "$schema": "https://opencode.ai/config.json",
            "mcp": {"secret-server": {"command": ["x"]}},
            "provider": {
                "mtplx": {"npm": "@ai-sdk/openai-compatible", "options": {"baseURL": "http://127.0.0.1:8000/v1"}, "models": {"m": {}}},
                "openai": {"options": {"apiKey": "sk-host-secret", "baseURL": "https://api.openai.com/v1"}},
                "proxy": {"options": {"apiKey": "sk-other-secret", "baseURL": "https://localhost.evil.example/v1"}},
            }
        });
        let local = LocalProviders::from_config(&host);
        assert_eq!(local.ports, BTreeSet::from([8000]));
        let config = local.config.unwrap().to_string();
        assert!(config.contains("mtplx") && !config.contains("sk-") && !config.contains("api.openai.com") && !config.contains("evil") && !config.contains("secret-server"), "{config}");
        assert_eq!(LocalProviders::from_config(&json!({"provider": {"openai": {"options": {"baseURL": "https://api.openai.com/v1"}}}})), LocalProviders::default());
        assert_eq!(LocalProviders::from_config(&json!({})), LocalProviders::default());
        // The local model port is carved out of the host-listener denials; every other one stays.
        let sandbox_view = Loopback::snapshot("opencode", &local.ports).unwrap().unwrap();
        assert!(!sandbox_view.denied.contains(&8000));
        assert!(sandbox_view.denied.contains(&OPENCODE_SERVICE_PORT));
    }

    #[test]
    fn private_opencode_config_follows_the_host_and_disappears_with_it() {
        let temp = tempfile::tempdir().unwrap();
        let profile = temp.path();
        let file = profile.join(".config/opencode/opencode.json");
        let config = json!({"provider": {"mtplx": {}}});
        write_opencode_providers(profile, Some(&config)).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&fs::read(&file).unwrap()).unwrap(), config);
        write_opencode_providers(profile, Some(&json!({"provider": {}}))).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap().replace([' ', '\n'], ""), "{\"provider\":{}}");
        write_opencode_providers(profile, None).unwrap();
        assert!(!file.exists());
        write_opencode_providers(profile, None).unwrap();
    }

    #[test]
    fn opencode_loopback_rules_open_it_then_deny_each_host_port() {
        let loopback = Loopback { denied: BTreeSet::from([8000, 49374]) };
        let (text, _) = render(&BTreeSet::new(), &[], Some(&loopback), None).unwrap();
        let open = text.find("(allow network-outbound (remote ip \"localhost:*\"))").unwrap();
        let base = text.find("(deny network-outbound (remote ip \"localhost:*\"))").unwrap();
        let denied = text.find("(deny network-outbound (remote ip \"localhost:49374\"))").unwrap();
        assert!(base < open && open < denied, "later rules win, so the order is the policy");
        assert!(text.contains("(deny network-outbound (remote ip \"localhost:8000\"))"));
        assert!(text.contains("(allow network-bind (local ip \"localhost:*\"))"));
        // Other profiles never get the exception.
        let (plain, _) = render(&BTreeSet::new(), &[], None, None).unwrap();
        assert!(!plain.contains("network-bind") && !plain.contains("network-inbound"));
        assert!(!plain.contains("(allow network-outbound (remote ip \"localhost:*\"))"));
    }

    #[tokio::test]
    async fn only_opencode_may_use_loopback_and_never_reaches_existing_host_listeners() {
        let f = fixture();
        let host = TcpListener::bind("127.0.0.1:0").unwrap();
        let host_port = host.local_addr().unwrap().port();
        let own_port = { let l = TcpListener::bind("127.0.0.1:0").unwrap(); l.local_addr().unwrap().port() };
        let snapshot = Loopback::snapshot("opencode", &BTreeSet::new()).unwrap().unwrap();
        assert!(snapshot.denied.contains(&host_port), "snapshot missed the host listener {host_port}: {:?}", snapshot.denied);
        // Starts a loopback server inside the sandbox, then tries the host's listener and its own.
        let script = r#"
/usr/bin/nc -l 127.0.0.1 "$2" >/dev/null 2>&1 &
server=$!
sleep 1
own=no;  /usr/bin/nc -z -w 2 127.0.0.1 "$2" >/dev/null 2>&1 && own=yes
host=no; /usr/bin/nc -z -w 2 127.0.0.1 "$1" >/dev/null 2>&1 && host=yes
kill $server 2>/dev/null
echo "own=$own host=$host"
"#;
        let run = |harness: &'static str| {
            let mut input = Command::new("/bin/sh");
            input.env("PATH", &f.path).current_dir(&f.workspace).args(["-c", script, "sh"]).arg(host_port.to_string()).arg(own_port.to_string());
            let command = f.sandbox.command(input, harness, Some(&f.workspace), &[]).unwrap();
            async move {
                let output = capture(command, &CancellationToken::new(), Duration::from_secs(30)).await.unwrap();
                String::from_utf8_lossy(&output.stdout).trim().to_owned()
            }
        };
        assert_eq!(run("opencode").await, "own=yes host=no", "OpenCode: its own server yes, the host's listener never");
        assert_eq!(run("claude").await, "own=no host=no", "other harnesses get no loopback at all");
        assert_eq!(run("python").await, "own=no host=no");
        drop(host);
    }

    #[tokio::test]
    async fn dropping_a_run_kills_its_whole_process_group() {
        use tokio::io::{AsyncBufReadExt, BufReader};
        let f = fixture();
        let mut input = Command::new("/bin/sh");
        input.env("PATH", &f.path).current_dir(&f.workspace).args(["-c", "sleep 300 & echo $!; wait"]);
        let mut command = f.sandbox.command(input, "python", Some(&f.workspace), &[]).unwrap();
        command.stdin(Stdio::null()).stdout(Stdio::piped());
        let child = command.spawn().unwrap();
        let pid = child.id();
        let mut tree = ProcessTree(child, pid);
        let mut line = String::new();
        BufReader::new(tree.0.stdout.take().unwrap()).read_line(&mut line).await.unwrap();
        let grandchild: i32 = line.trim().parse().expect("grandchild pid");
        let alive = |pid: i32| unsafe { libc::kill(pid, 0) } == 0;
        assert!(alive(grandchild), "background process should be running");
        drop(tree);
        for _ in 0..50 {
            if !alive(grandchild) { return; }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("background process survived its run");
    }

    #[tokio::test]
    #[ignore = "provisions a private runtime: needs the internet and about 100 MB; uses `uv` from PATH"]
    async fn isolated_scientific_runtime_and_host_secret_denial() {
        let temp = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(temp.path()).unwrap();
        let resources = base.join("resources");
        fs::create_dir(&resources).unwrap();
        let sandbox = MacSandbox::new(base.join("data"), resources);
        let path = std::env::var("PATH").unwrap();
        let status = sandbox.prepare(&path, &CancellationToken::new()).await.unwrap();
        assert_eq!(status["ready"], true, "{status}");
        assert_eq!(sandbox.status(&path).await["python"]["numpy"], NUMPY);
        let secret = base.join("host-secret");
        fs::write(&secret, "must not be visible").unwrap();
        let workspace = base.join("work");
        fs::create_dir(&workspace).unwrap();
        const SCRIPT: &str = r#"
import os, pathlib, sys, urllib.request
import numpy as np, pandas as pd
frame = pd.DataFrame({'a': np.arange(5), 'b': np.linspace(0, 1, 5)})
frame.to_csv('data.csv', index=False)
assert pd.read_csv('data.csv').a.sum() == 10
try: pathlib.Path(sys.argv[1]).stat()
except (FileNotFoundError, PermissionError): pass
else: raise AssertionError('host secret visible')
assert 'OPENAI_API_KEY' not in os.environ
for forbidden in (sys.argv[2], '/etc/hosts', '/usr/lib/sandbox-write-probe'):
    try: open(forbidden, 'w').write('x')
    except OSError: pass
    else: raise AssertionError(f'wrote outside the workspace: {forbidden}')
assert urllib.request.urlopen('https://pypi.org/simple/six/', timeout=20).status == 200
print('ok')
"#;
        let mut command = Command::new("python");
        command.env("PATH", &path).env("OPENAI_API_KEY", "host-secret").args(["-I", "-c", SCRIPT])
            .arg(&secret).arg(base.join("outside"));
        let command = sandbox.wrap(command, "python", Some(&workspace), &[]).await.unwrap();
        let output = capture(command, &CancellationToken::new(), Duration::from_secs(60)).await.unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "ok");
        assert!(workspace.join("data.csv").is_file());
        assert!(!base.join("outside").exists());
    }
}
