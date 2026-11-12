use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    ffi::{OsStr, OsString},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::{fd::AsRawFd, unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt}},
    path::{Component, Path, PathBuf},
    process::{Output, Stdio},
    net::IpAddr,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command, sync::Mutex};
use tokio_util::sync::CancellationToken;

const PYTHON: &str = "3.13.17";
const NUMPY: &str = "2.5.4";
const PANDAS: &str = "3.1.1";
const DATEUTIL: &str = "2.9.0.post0";
const SIX: &str = "1.17.0";
const LOCK: &str = include_str!("requirements.lock");
const HOME: &str = "/home/sandbox";

/// Readiness stamp: the lock alone cannot detect an interpreter bump, so the
/// interpreter version is part of what `ready.lock` must match.
/// Shown to agents on a new session so they do not try to extend the runtime.
pub(super) fn agent_notice() -> String {
    format!(
        "\n\n[Environment note from the app, not the user] You are running in a Linux sandbox. When no ready-made tool fits and you do need code, `python` is CPython {PYTHON} with only NumPy {NUMPY} and pandas {PANDAS} (plus python-dateutil and six). \
         That interpreter is read-only and has no pip, so extra Python packages cannot be installed into it. \
         Only the working folder, your private home and /tmp are writable; the rest of the host filesystem is not available."
    )
}

fn stamp() -> String { format!("python=={PYTHON}\n{LOCK}") }
const SYSTEM_RUNTIME: &[&str] = &["/usr/bin", "/usr/lib", "/usr/lib64", "/lib", "/lib64", "/bin", "/usr/share/zoneinfo", "/usr/share/ca-certificates", "/etc/ssl/certs", "/etc/ssl/cert.pem", "/etc/pki/tls/certs", "/etc/pki/ca-trust/extracted", "/etc/ld.so.cache"];

pub(super) struct LinuxSandbox {
    root: PathBuf,
    resources: PathBuf,
    initialization: Result<(), String>,
    provisioning: Mutex<()>,
}

impl LinuxSandbox {
    pub fn new(data: PathBuf, resources: PathBuf) -> Self {
        let root = data.join("sandbox");
        let initialization = (|| {
            private_dir(&root)?;
            for dir in ["configs", "skills", "runtime", "profiles", "memory", "control", "provision"] {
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
        for dir in ["", "configs", "skills", "runtime", "profiles", "memory", "control", "provision"] {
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
        helpers(path)?;
        if !self.python().is_file() {
            return Err("Prepare the private Python runtime before starting an agent.".into());
        }
        if fs::read_to_string(self.root.join("runtime/requirements.lock")).ok().as_deref() != Some(LOCK) {
            return Err("The managed scientific runtime is missing its current dependency lock; prepare it again.".into());
        }
        let host_net = fs::read_link("/proc/self/ns/net").map_err(error)?;
        let host_pid = fs::read_link("/proc/self/ns/pid").map_err(error)?;
        let mut probe = Command::new(self.python());
        probe.env("PATH", path).args(["-I", "-c", PROBE]);
        probe.arg(host_net).arg(host_pid).arg(PYTHON).arg(NUMPY).arg(PANDAS).arg(DATEUTIL).arg(SIX);
        let command = self.command(probe, "python", None, &[])?;
        let result = capture(command, cancel, Duration::from_secs(30)).await?;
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
        helpers(path)?;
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
            .env("LANG", "C.UTF-8");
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
        // redundant NumPy import and external connectivity probe.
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
        let (bwrap, pasta, setpriv) = helpers(&path)?;
        let source = input.as_std();
        let program = if [OsStr::new("python"), OsStr::new("python3"), OsStr::new("python3.13")].contains(&source.get_program()) {
            self.python()
        } else { resolve(source.get_program(), &path)? };
        let profile = self.root.join("profiles").join(harness);
        private_dir(&profile)?;
        if harness == "codex" {
            private_dir(&profile.join(".codex"))?;
        }
        let workspace = workspace.map(canonical).transpose()?;
        let root = canonical(&self.root)?;
        let resources = canonical(&self.resources)?;
        let app = canonical(&std::env::current_exe().map_err(error)?)?;
        let mut protected = vec![root.clone(), resources.clone(), app, bwrap.clone(), pasta.clone(), canonical(&pasta)?, setpriv.clone()];
        if let Some(data) = root.parent() { protected.push(data.to_owned()); }
        let mut grants = BTreeSet::new();
        for runtime in SYSTEM_RUNTIME {
            let p = Path::new(runtime);
            if p.exists() { grants.insert(p.to_owned()); }
        }
        grants.insert(self.root.join("runtime"));
        grants.insert(self.root.join("configs"));
        let mut pending = read_only.to_vec();
        pending.push(program.clone());
        // Resolve the runtime commands MCP descendants can actually launch without
        // propagating the host PATH (or exposing its other directories).
        for tool in ["node", "bun", "uv", "git", "sh"] {
            if let Ok(tool) = resolve(OsStr::new(tool), &path) { pending.push(tool); }
        }
        let mut seen = BTreeSet::new();
        let mut tool_dirs = BTreeSet::new();
        while let Some(grant) = pending.pop() {
            if !seen.insert(grant.clone()) { continue; }
            if seen.len() > 256 { return Err("Too many recursive runtime dependencies".into()); }
            validate_grant(&grant)?;
            let actual = canonical(&grant)?;
            validate_grant(&actual)?;
            for candidate in [&grant, &actual] {
                if let Some(prefix) = managed_installation(candidate) { pending.push(prefix); }
            }
            // Preserve the original path as well as a symlink's target. Venv
            // shebangs and Node launchers depend on their installation paths.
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
                }
                // npm CLI scripts need package-local siblings, not the user's
                // entire npm/mise installation or authentication directories.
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
            if [grant.as_path(), actual.as_path()].iter().any(|p| overlaps(p, &self.root.join("profiles")) || overlaps(p, &self.root.join("memory"))) {
                return Err(format!("Read-only runtime overlaps a writable private profile: {}", grant.display()));
            }
            if (actual.starts_with(&root) && !actual.starts_with(root.join("runtime")) && !actual.starts_with(root.join("configs"))) || root.starts_with(&actual) {
                return Err(format!("Runtime grant exposes private sandbox state: {}", grant.display()));
            }
        }
        let control = self.root.join("control");
        let resolvers = dns_resolvers()?;
        let mut resolv_conf = String::new();
        for resolver in &resolvers {
            resolv_conf.push_str(if resolver.is_ipv4() { "nameserver 169.254.1.1\n" } else { "nameserver fd00:7663:6c63::53\n" });
        }
        resolv_conf.push_str("options timeout:2 attempts:3\n");
        atomic_file(&control.join("resolv.conf"), resolv_conf.as_bytes())?;
        atomic_file(&control.join("passwd"), b"sandbox:x:1000:1000:Sandbox:/home/sandbox:/bin/sh\n")?;
        atomic_file(&control.join("group"), b"sandbox:x:1000:\n")?;
        atomic_file(&control.join("hosts"), b"127.0.0.1 localhost\n::1 localhost\n")?;
        atomic_file(&control.join("nsswitch.conf"), b"passwd: files\ngroup: files\nhosts: files dns\n")?;
        atomic_file(&control.join("seccomp.bpf"), &seccomp())?;
        let mut candidates: Vec<_> = grants.into_iter().collect();
        candidates.extend([bwrap.clone(), pasta.clone(), setpriv.clone()]);
        candidates.sort_by_key(|p| p.components().count());
        let mut mounts = Vec::<PathBuf>::new();
        for grant in candidates {
            if !mounts.iter().any(|parent| grant.starts_with(parent)) { mounts.push(grant); }
        }
        let skills = skills.map(canonical).transpose()?;
        if let Some(skills) = &skills {
            if !skills.starts_with(root.join("skills")) || !skills.is_dir() {
                return Err("Skill snapshots must be directories in the private sandbox skills folder".into());
            }
        }
        let mut out = Command::new(&bwrap);
        out.env_clear().current_dir("/").env("PATH", "/usr/bin:/bin").env("HOME", &profile)
            // The outer namespace contains trusted networking setup, not the
            // workload. PID-namespace teardown kills every descendant, including
            // the brief pre-inner-bwrap exec window, on application death.
            .args(["--die-with-parent", "--unshare-user", "--unshare-pid", "--uid", "1000", "--gid", "1000", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"])
            .args(["--cap-add", "CAP_SYS_ADMIN", "--cap-add", "CAP_NET_ADMIN", "--cap-add", "CAP_NET_BIND_SERVICE"])
            .args(["--dev-bind", "/dev/net/tun", "/dev/net/tun"])
            .arg("--ro-bind").arg(&control).arg(&control)
            .args(["--ro-bind", "/etc/resolv.conf", "/etc/resolv.conf"])
            .arg("--ro-bind").arg(control.join("passwd")).arg("/etc/passwd")
            .arg("--ro-bind").arg(control.join("group")).arg("/etc/group")
            .arg("--bind").arg(&profile).arg(&profile)
            .arg("--bind").arg(self.root.join("memory")).arg(self.root.join("memory"));
        for grant in &mounts { out.arg("--ro-bind").arg(grant).arg(grant); }
        // Only this snapshot is visible to trusted namespace setup. The inner
        // workload receives it solely at its native discovery path, not here.
        if let Some(skills) = &skills { out.arg("--ro-bind").arg(skills).arg(skills); }
        if let Some(workspace) = &workspace {
            out.arg("--bind").arg(workspace).arg(workspace);
        }
        out.arg("--")
            .arg(pasta)
            .args(["--foreground", "--quiet", "--netns-only", "--config-net", "--no-map-gw", "--map-host-loopback", "none", "--map-guest-addr", "none", "--tcp-ports", "none", "--udp-ports", "none", "--tcp-ns", "none", "--udp-ns", "none"]);
        for resolver in resolvers {
            let forward = if resolver.is_ipv4() { "169.254.1.1" } else { "fd00:7663:6c63::53" };
            out.arg("--dns-host").arg(resolver.to_string()).args(["--dns-forward", forward, "--dns", forward]);
        }
        // Keep pasta in the outer user namespace; clear its setup capabilities
        // before the inner bwrap creates the final unprivileged workload.
        out.arg("/bin/sh").args(["-c", "policy=$1; shift; exec 3<\"$policy\"; exec \"$@\"", "vulcanus-sandbox"])
            .arg(control.join("seccomp.bpf")).arg(setpriv)
            .args(["--inh-caps=-all", "--ambient-caps=-all", "--"]).arg(bwrap)
            .args(["--die-with-parent", "--new-session", "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup", "--disable-userns", "--assert-userns-disabled", "--uid", "1000", "--gid", "1000", "--cap-drop", "ALL", "--hostname", "vulcanus-sandbox", "--clearenv", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--tmpfs", "/run", "--dir", "/home", "--dir", HOME]);
        // No --share-net: bwrap retains pasta's *new* network namespace, never
        // the application's host namespace. Every other namespace is explicit.
        for grant in &mounts { out.arg("--ro-bind").arg(grant).arg(grant); }
        for file in ["resolv.conf", "passwd", "group", "hosts", "nsswitch.conf"] {
            out.arg("--ro-bind").arg(control.join(file)).arg(format!("/etc/{file}"));
        }
        out.arg("--bind").arg(&profile).arg(HOME)
            .arg("--bind").arg(self.root.join("memory")).arg(format!("{HOME}/.local/share/vulcanus"));
        if let Some(workspace) = &workspace { out.arg("--bind").arg(workspace).arg(workspace); }
        if let Some(skills) = &skills {
            let destination = match harness {
                "claude" => ".claude/skills",
                "codex" => ".agents/skills",
                "opencode" => ".config/opencode/skills",
                _ => return Err("Skills can only be attached to an agent harness".into()),
            };
            out.arg("--ro-bind").arg(skills).arg(format!("{HOME}/{destination}"));
        }
        let cwd = match source.get_current_dir() {
            Some(dir) => {
                let dir = canonical(dir)?;
                if !workspace.as_ref().is_some_and(|w| dir.starts_with(w)) && dir != profile {
                    return Err(format!("Working directory is outside the selected workspace: {}", dir.display()));
                }
                if dir == profile { PathBuf::from(HOME) } else { dir }
            }
            None => workspace.clone().unwrap_or_else(|| PathBuf::from(HOME)),
        };
        let mut child_path = vec![self.root.join("runtime/venv/bin")];
        child_path.extend(tool_dirs);
        child_path.extend([PathBuf::from("/usr/bin"), PathBuf::from("/bin")]);
        let child_path = std::env::join_paths(child_path).map_err(error)?;
        for (key, value) in [
            ("HOME", OsString::from(HOME)), ("USER", "sandbox".into()), ("LOGNAME", "sandbox".into()),
            ("PATH", child_path), ("LANG", "C.UTF-8".into()), ("TERM", "xterm-256color".into()),
            ("XDG_CONFIG_HOME", format!("{HOME}/.config").into()),
            ("XDG_DATA_HOME", format!("{HOME}/.local/share").into()),
            ("XDG_CACHE_HOME", format!("{HOME}/.cache").into()),
            ("XDG_STATE_HOME", format!("{HOME}/.local/state").into()),
            ("XDG_RUNTIME_DIR", "/run/user/1000".into()),
            ("TMPDIR", "/tmp".into()), ("SHELL", "/bin/sh".into()),
            ("CLAUDE_CONFIG_DIR", format!("{HOME}/.claude").into()),
            ("CODEX_HOME", format!("{HOME}/.codex").into()),
            ("UV_CACHE_DIR", format!("{HOME}/.cache/uv").into()),
            ("UV_PYTHON_INSTALL_DIR", self.root.join("runtime/python").into_os_string()),
            ("UV_NO_CONFIG", "true".into()), ("UV_PYTHON_DOWNLOADS", "never".into()),
            ("PYTHONNOUSERSITE", "1".into()), ("PYTHONDONTWRITEBYTECODE", "1".into()),
        ] { out.arg("--setenv").arg(key).arg(value); }
        if let Some((_, Some(value))) = source.get_envs().find(|(key, _)| *key == "OPENCODE_CONFIG_CONTENT") {
            out.args(["--setenv", "OPENCODE_CONFIG_CONTENT"]).arg(value);
        }
        out.args(["--dir", "/run/user/1000", "--seccomp", "3", "--chdir"]).arg(cwd)
            .arg("--remount-ro").arg("/").arg("--").arg(program).args(source.get_args());
        lifecycle(&mut out);
        Ok(out)
    }
}

fn explicit_path(command: &Command) -> Result<String, String> {
    command.as_std().get_envs().find(|(key, _)| *key == "PATH")
        .and_then(|(_, value)| value).and_then(OsStr::to_str).map(str::to_owned)
        .ok_or_else(|| "Sandbox commands require an explicit tool-discovery PATH".into())
}

fn helpers(path: &str) -> Result<(PathBuf, PathBuf, PathBuf), String> {
    if !cfg!(any(target_arch = "x86_64", target_arch = "aarch64")) {
        return Err("Native Linux sandbox supports x86_64 and aarch64 only".into());
    }
    if unsafe { libc::geteuid() } == 0 { return Err("Refusing to start a user sandbox as root".into()); }
    let bwrap = canonical(&resolve(OsStr::new("bwrap"), path).map_err(|e| format!("Required OS dependency bubblewrap: {e}"))?)?;
    // pasta and passt may be the same binary: argv[0] selects namespace mode.
    let pasta = resolve(OsStr::new("pasta"), path).map_err(|e| format!("Required OS dependency pasta (passt package): {e}"))?;
    let setpriv = canonical(&resolve(OsStr::new("setpriv"), path).map_err(|e| format!("Required OS dependency setpriv (util-linux package): {e}"))?)?;
    for helper in [&bwrap, &pasta, &setpriv] {
        let metadata = fs::metadata(helper).map_err(error)?;
        if metadata.mode() & 0o6022 != 0 || ![0, unsafe { libc::geteuid() }].contains(&metadata.uid()) {
            return Err(format!("OS helper must be owned by root/current user, non-setuid, and not writable by group/others: {}", helper.display()));
        }
    }
    use std::os::unix::fs::FileTypeExt;
    if !fs::metadata("/dev/net/tun").is_ok_and(|m| m.file_type().is_char_device()) {
        return Err("pasta requires the Linux TUN device at /dev/net/tun; install/enable the host networking prerequisite".into());
    }
    Ok((bwrap, pasta, setpriv))
}

fn dns_resolvers() -> Result<Vec<IpAddr>, String> {
    let resolv = fs::read_to_string("/etc/resolv.conf").map_err(error)?;
    let mut resolvers: Vec<IpAddr> = Vec::with_capacity(2);
    for line in resolv.lines() {
        let mut fields = line.split_whitespace();
        if fields.next() != Some("nameserver") { continue; }
        if let Some(address) = fields.next().and_then(|field| field.parse::<IpAddr>().ok()) {
            if !resolvers.iter().any(|resolver| resolver.is_ipv4() == address.is_ipv4()) {
                resolvers.push(address);
            }
        }
    }
    if resolvers.is_empty() { return Err("Internet-enabled sandbox requires a DNS resolver in /etc/resolv.conf".into()); }
    Ok(resolvers)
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
    for forbidden in ["/etc", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/proc", "/sys", "/dev", "/run", "/boot", "/root", HOME] {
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
    for forbidden in ["/proc", "/sys", "/dev", "/run", "/root"] {
        if overlaps(path, Path::new(forbidden)) { return Err(format!("Unsafe runtime grant: {}", path.display())); }
    }
    if path == Path::new("/etc") || path == Path::new("/home") || path == Path::new("/tmp") || path == Path::new("/var") {
        return Err(format!("Runtime grant is too broad: {}", path.display()));
    }
    if let Some(home) = dirs::home_dir().and_then(|h| fs::canonicalize(h).ok()) {
        if home.starts_with(path) {
            return Err(format!("Runtime grant exposes the host HOME: {}", path.display()));
        }
        for secret in [".local/share/opencode", ".local/share/keyrings", ".local/state", ".claude.json", ".npmrc", ".netrc", ".git-credentials", ".gitconfig"] {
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

/// A version-manager installation is one immutable runtime, including its
/// generated launchers and package-local resources, never the manager's HOME.
fn managed_installation(file: &Path) -> Option<PathBuf> {
    for version in file.ancestors() {
        let installs = version.parent()?.parent()?;
        if installs.file_name() != Some(OsStr::new("installs")) { continue; }
        let manager = installs.parent()?;
        let is_mise = manager.file_name() == Some(OsStr::new("mise"))
            || std::env::var_os("MISE_DATA_DIR").is_some_and(|path| manager == Path::new(&path));
        if is_mise { return Some(version.to_owned()); }
    }
    None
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

fn lifecycle(command: &mut Command) {
    let parent = unsafe { libc::getpid() };
    command.kill_on_drop(true).process_group(0);
    unsafe {
        command.pre_exec(move || {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) != 0 || libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            if libc::getppid() != parent { return Err(std::io::Error::from_raw_os_error(libc::ESRCH)); }
            // CLOEXEC leaves Tokio's exec-error pipe usable until exec, while
            // ensuring no app sockets/files cross into uv/pasta or descendants.
            if libc::syscall(libc::SYS_close_range, 3u32, u32::MAX, 4u32) != 0 {
                return Err(std::io::Error::last_os_error());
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

/// Classic BPF seccomp: reject foreign ABI/x32, Unix/vsock sockets (including
/// workspace socket files), io_uring socket bypasses, and ptrace/process-vm.
fn seccomp() -> Vec<u8> {
    let arch = if cfg!(target_arch = "x86_64") { 0xc000003e } else { 0xc00000b7 };
    let mut filters: Vec<(u16, u8, u8, u32)> = vec![
        (0x20, 0, 0, 4), (0x15, 1, 0, arch), (0x06, 0, 0, 0x80000000),
        (0x20, 0, 0, 0),
    ];
    if cfg!(target_arch = "x86_64") { filters.extend([(0x45, 0, 1, 0x40000000), (0x06, 0, 0, 0x80000000)]); }
    for nr in [libc::SYS_io_uring_setup, libc::SYS_ptrace, libc::SYS_process_vm_readv, libc::SYS_process_vm_writev] {
        filters.extend([(0x15, 0, 1, nr as u32), (0x06, 0, 0, 0x00050000 | libc::EACCES as u32)]);
    }
    // Connected stream/seqpacket pairs support asyncio and Rust subprocesses.
    // Datagram pairs can address host pathname sockets through sendto().
    filters.extend([
        (0x15, 0, 8, libc::SYS_socketpair as u32),
        (0x20, 0, 0, 16), (0x15, 0, 4, libc::AF_UNIX as u32),
        (0x20, 0, 0, 24), (0x54, 0, 0, 0xf),
        (0x15, 2, 0, libc::SOCK_STREAM as u32),
        (0x15, 1, 0, libc::SOCK_SEQPACKET as u32),
        (0x06, 0, 0, 0x00050000 | libc::EACCES as u32), (0x06, 0, 0, 0x7fff0000),
    ]);
    filters.extend([
        (0x15, 0, 5, libc::SYS_socket as u32), (0x20, 0, 0, 16),
        (0x15, 2, 0, libc::AF_UNIX as u32), (0x15, 1, 0, libc::AF_VSOCK as u32),
        (0x06, 0, 0, 0x7fff0000), (0x06, 0, 0, 0x00050000 | libc::EACCES as u32),
        (0x06, 0, 0, 0x7fff0000),
    ]);
    let mut bytes = Vec::with_capacity(filters.len() * 8);
    for (code, jt, jf, k) in filters { bytes.extend(code.to_ne_bytes()); bytes.extend([jt, jf]); bytes.extend(k.to_ne_bytes()); }
    bytes
}

const PROBE: &str = r#"
import asyncio,ctypes,errno,json,os,pathlib,socket,sys
import numpy,pandas,dateutil,six
assert sys.version.split()[0] == sys.argv[3], sys.version
assert numpy.__version__ == sys.argv[4], numpy.__version__
assert pandas.__version__ == sys.argv[5], pandas.__version__
assert dateutil.__version__ == sys.argv[6] and six.__version__ == sys.argv[7]
assert str(pathlib.Path('/proc/self/ns/net').readlink()) != sys.argv[1], 'host network namespace'
assert str(pathlib.Path('/proc/self/ns/pid').readlink()) != sys.argv[2], 'host PID namespace'
assert ctypes.CDLL(None).prctl(39,0,0,0,0) == 1, 'no_new_privs missing'
caps = dict(line.split(':',1) for line in pathlib.Path('/proc/self/status').read_text().splitlines() if ':' in line)
assert all(int(caps[name].strip(),16) == 0 for name in ('CapEff','CapPrm','CapInh','CapAmb')), 'workload retained setup capabilities'
assert os.environ['HOME'] == '/home/sandbox'
assert not pathlib.Path('/run/dbus/system_bus_socket').exists()
assert not pathlib.Path('/var/run/docker.sock').exists()
assert not pathlib.Path('/sys').exists()
assert 'SSH_AUTH_SOCK' not in os.environ and 'DBUS_SESSION_BUS_ADDRESS' not in os.environ
assert 'OPENAI_API_KEY' not in os.environ and 'ANTHROPIC_API_KEY' not in os.environ
for family in (socket.AF_UNIX,socket.AF_VSOCK):
 try: socket.socket(family,socket.SOCK_STREAM)
 except OSError as e: assert e.errno == errno.EACCES,e
 else: raise AssertionError('host-capable socket allowed')
try: pathlib.Path(sys.prefix,'sandbox-write-probe').write_text('forbidden')
except OSError as e: assert e.errno in (errno.EROFS,errno.EACCES),e
else: raise AssertionError('baseline Python is writable')
with open('/tmp/sandbox-write-probe','w') as f: f.write('private temporary filesystem')
assert numpy.array([1,2,3]).sum() == 6
assert pandas.DataFrame({'x':[1,2]}).x.sum() == 3
try: socket.socketpair(socket.AF_UNIX,socket.SOCK_DGRAM | socket.SOCK_CLOEXEC)
except OSError as e: assert e.errno == errno.EACCES,e
else: raise AssertionError('Unix datagram socketpair bypass allowed')
for pair_type in (socket.SOCK_STREAM,socket.SOCK_SEQPACKET):
 a,b=socket.socketpair(socket.AF_UNIX,pair_type)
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
        let runtime = temp.path().join("runtime");
        fs::create_dir(&runtime).unwrap();
        let profile = temp.path().join("profile");
        assert!(validate_workspace(Path::new("/"), &[], &profile).is_err());
        assert!(validate_workspace(Path::new("/usr"), &[], &profile).is_err());
        assert!(validate_workspace(temp.path(), &[runtime.clone()], &profile).is_err());
        assert!(validate_workspace(&runtime, &[runtime.clone()], &profile).is_err());
    }
    #[test]
    fn rejects_symlinked_storage_and_workspace_aliases() {
        let temp = tempfile::tempdir().unwrap();
        let real = temp.path().join("real");
        fs::create_dir(&real).unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o700)).unwrap();
        let alias = temp.path().join("alias");
        std::os::unix::fs::symlink(&real, &alias).unwrap();
        assert!(private_dir(&alias).is_err());
        let resolved = canonical(&alias).unwrap();
        assert!(validate_workspace(&resolved, &[real], &temp.path().join("profile")).is_err());
    }
    #[test]
    fn rejects_credential_socket_and_ancestor_grants() {
        for path in ["/", "/home", "/run", "/proc/self/fd", "/etc", "/tmp"] {
            assert!(validate_grant(Path::new(path)).is_err(), "{path}");
        }
        let temp = tempfile::tempdir().unwrap();
        let socket = temp.path().join("socket");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        assert!(validate_grant(&socket).is_err());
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
    #[test]
    fn seccomp_rejects_unix_vsock_and_foreign_abi() {
        // Exercise the generated policy with an independent classic-BPF evaluator.
        fn evaluate(bytes: &[u8], arch: u32, nr: u32, arg0: u32, arg1: u32) -> u32 {
            let mut pc = 0usize; let mut accumulator = 0u32;
            loop {
                let i = &bytes[pc*8..pc*8+8];
                let code = u16::from_ne_bytes([i[0],i[1]]);
                let k = u32::from_ne_bytes(i[4..8].try_into().unwrap());
                match code {
                    0x20 => accumulator = match k { 0 => nr, 4 => arch, 16 => arg0, 24 => arg1, _ => panic!("bad offset") },
                    0x15 => pc += if accumulator == k { i[2] } else { i[3] } as usize,
                    0x45 => pc += if accumulator & k != 0 { i[2] } else { i[3] } as usize,
                    0x54 => accumulator &= k,
                    0x06 => return k,
                    _ => panic!("unsupported instruction"),
                }
                pc += 1;
            }
        }
        let bytes = seccomp();
        let arch = if cfg!(target_arch="x86_64") { 0xc000003e } else { 0xc00000b7 };
        let denied = 0x00050000 | libc::EACCES as u32;
        assert_eq!(evaluate(&bytes, arch, libc::SYS_socket as u32, libc::AF_UNIX as u32, 0), denied);
        assert_eq!(evaluate(&bytes, arch, libc::SYS_socket as u32, libc::AF_VSOCK as u32, 0), denied);
        assert_eq!(evaluate(&bytes, arch, libc::SYS_socket as u32, libc::AF_INET as u32, 0), 0x7fff0000);
        assert_eq!(evaluate(&bytes, arch, libc::SYS_io_uring_setup as u32, 0, 0), denied);
        assert_eq!(evaluate(&bytes, 0, libc::SYS_socket as u32, 2, 0), 0x80000000);
        assert_eq!(evaluate(&bytes, arch, libc::SYS_socketpair as u32, libc::AF_UNIX as u32, libc::SOCK_DGRAM as u32), denied);
        assert_eq!(evaluate(&bytes, arch, libc::SYS_socketpair as u32, libc::AF_UNIX as u32, (libc::SOCK_DGRAM | libc::SOCK_CLOEXEC) as u32), denied);
        assert_eq!(evaluate(&bytes, arch, libc::SYS_socketpair as u32, libc::AF_UNIX as u32, (libc::SOCK_STREAM | libc::SOCK_NONBLOCK | libc::SOCK_CLOEXEC) as u32), 0x7fff0000);
        assert_eq!(evaluate(&bytes, arch, libc::SYS_socketpair as u32, libc::AF_UNIX as u32, (libc::SOCK_SEQPACKET | libc::SOCK_CLOEXEC) as u32), 0x7fff0000);
    }
    /// Fake helpers let the argument builder run anywhere; nothing is executed.
    struct Fixture { _temp: tempfile::TempDir, sandbox: LinuxSandbox, path: String, workspace: PathBuf, secret: PathBuf }
    fn fixture() -> Fixture {
        let temp = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(temp.path()).unwrap();
        let bin = base.join("bin");
        fs::create_dir(&bin).unwrap();
        for helper in ["bwrap", "pasta", "setpriv"] {
            fs::write(bin.join(helper), "not executed").unwrap();
            fs::set_permissions(bin.join(helper), fs::Permissions::from_mode(0o755)).unwrap();
        }
        let resources = base.join("resources");
        fs::create_dir(&resources).unwrap();
        let sandbox = LinuxSandbox::new(base.join("data"), resources);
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
    fn has(arguments: &[String], sequence: &[&str]) -> bool {
        arguments.windows(sequence.len()).any(|w| w.iter().zip(sequence).all(|(a, b)| a == b))
    }
    #[test]
    fn command_confines_the_workload() {
        let f = fixture();
        if helpers(&f.path).is_err() || dns_resolvers().is_err() {
            eprintln!("skipped: host lacks /dev/net/tun or a DNS resolver");
            return;
        }
        let mut input = Command::new("python");
        input.env("PATH", &f.path).env("OPENAI_API_KEY", "host-secret")
            .env("OPENCODE_CONFIG_CONTENT", "{}").args(["-I", "-c", "pass"]).current_dir(&f.workspace);
        let out = f.sandbox.command(input, "python", Some(&f.workspace), &[]).unwrap();
        let args = arguments(&out);
        let ws = f.workspace.to_string_lossy().into_owned();
        // Outer namespace: pasta is wrapped, then capabilities are dropped for the inner sandbox.
        assert!(out.as_std().get_program().to_string_lossy().ends_with("/bwrap"));
        assert!(has(&args, &["--unshare-user", "--unshare-pid", "--uid", "1000"]));
        assert!(args.iter().any(|a| a.ends_with("/pasta")));
        assert!(has(&args, &["--inh-caps=-all", "--ambient-caps=-all", "--"]));
        // Inner workload: no nested namespaces, no capabilities, scrubbed environment, seccomp.
        for flag in ["--disable-userns", "--assert-userns-disabled", "--clearenv", "--new-session", "--unshare-ipc", "--unshare-cgroup", "--remount-ro"] {
            assert!(args.iter().any(|a| a == flag), "missing {flag}");
        }
        assert!(has(&args, &["--cap-drop", "ALL"]));
        assert!(has(&args, &["--seccomp", "3"]));
        assert!(!args.iter().any(|a| a == "--share-net" || a == "--unshare-net"), "network namespace must come from pasta");
        // Filesystem: the workspace is writable; nothing else of the host leaks in.
        assert!(has(&args, &["--bind", &ws, &ws]));
        assert!(!args.iter().any(|a| a.contains(&*f.secret.to_string_lossy())));
        assert!(has(&args, &["--ro-bind", &f.sandbox.root.join("runtime").to_string_lossy(), &f.sandbox.root.join("runtime").to_string_lossy()]));
        // Environment: only the explicit allow-list reaches the workload.
        let path_value = args.windows(3).find(|w| w[0] == "--setenv" && w[1] == "PATH").map(|w| w[2].clone()).unwrap();
        assert!(path_value.starts_with(&f.sandbox.root.join("runtime/venv/bin").to_string_lossy().into_owned()));
        assert!(!args.iter().any(|a| a.contains("OPENAI_API_KEY") || a == "host-secret"));
        assert!(has(&args, &["--setenv", "OPENCODE_CONFIG_CONTENT", "{}"]));
        assert!(has(&args, &["--setenv", "PYTHONNOUSERSITE", "1"]));
        let host_env: Vec<_> = out.as_std().get_envs().map(|(k, _)| k.to_string_lossy().into_owned()).collect();
        assert!(host_env.iter().all(|k| ["PATH", "HOME"].contains(&k.as_str())), "{host_env:?}");
        // Program and arguments are the last thing before exec.
        assert_eq!(&args[args.len() - 3..], ["-I", "-c", "pass"]);
        assert!(has(&args, &["--chdir", &ws]));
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
        if helpers(&f.path).is_err() || dns_resolvers().is_err() {
            eprintln!("skipped: host lacks /dev/net/tun or a DNS resolver");
            return;
        }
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
    fn skill_mounts_are_private_read_only_and_harness_specific() {
        let f = fixture();
        if helpers(&f.path).is_err() || dns_resolvers().is_err() {
            eprintln!("skipped: host lacks /dev/net/tun or a DNS resolver");
            return;
        }
        let skills = f.sandbox.root.join("skills/snapshot");
        fs::create_dir(&skills).unwrap();
        for (harness, native) in [("claude", ".claude/skills"), ("codex", ".agents/skills"), ("opencode", ".config/opencode/skills")] {
            let mut input = Command::new("python");
            input.env("PATH", &f.path);
            let command = f.sandbox.command_with_skills(input, harness, Some(&f.workspace), &[], Some(&skills)).unwrap();
            let args = arguments(&command);
            let destination = format!("{HOME}/{native}");
            assert!(has(&args, &["--ro-bind", skills.to_str().unwrap(), &destination]));
            assert!(!has(&args, &["--bind", skills.to_str().unwrap(), &destination]));
            // The source path is mounted only in trusted outer setup. The
            // workload sees neither sibling snapshots nor source paths.
            assert_eq!(args.windows(3).filter(|a| a[0] == "--ro-bind" && a[1] == skills.to_str().unwrap() && a[2] == a[1]).count(), 1);
        }
        let mut input = Command::new("python");
        input.env("PATH", &f.path);
        assert!(f.sandbox.command_with_skills(input, "claude", None, &[], Some(&f.workspace)).unwrap_err().contains("private sandbox skills"));
    }

    #[tokio::test]
    #[ignore = "requires real bwrap/pasta/setpriv, /dev/net/tun, user namespaces and /usr/bin/python3"]
    async fn live_skill_mounts_preserve_resources_without_leaking_to_host_profiles() {
        let f = fixture();
        let data = f.sandbox.root.parent().unwrap();
        let source = data.join("skills/report");
        fs::create_dir_all(source.join("scripts")).unwrap();
        fs::write(source.join("SKILL.md"), "---\nname: report\ndescription: Create a report.\n---\nUse scripts/report.sh\n").unwrap();
        fs::write(source.join("scripts/report.sh"), "#!/bin/sh\nprintf 'report-ready'\n").unwrap();
        fs::set_permissions(source.join("scripts/report.sh"), fs::Permissions::from_mode(0o755)).unwrap();
        fs::create_dir_all(data.join("skills/disabled")).unwrap();
        fs::write(data.join("skills/disabled/SKILL.md"), "---\nname: disabled\ndescription: Disabled.\n---\n").unwrap();
        let catalog = crate::skills::Skills::new(&f.sandbox.resources, data);
        let snapshot = catalog.snapshot(&f.sandbox.root.join("skills"), &json!({"skillEnabled":{"disabled":false}})).unwrap();
        let path = std::env::var("PATH").unwrap();
        for (harness, native) in [("claude", ".claude/skills"), ("codex", ".agents/skills"), ("opencode", ".config/opencode/skills")] {
            let script = r#"
import pathlib, subprocess, sys
native = pathlib.Path.home() / sys.argv[1]
assert (native / 'report/SKILL.md').is_file()
assert not (native / 'disabled').exists()
assert subprocess.check_output([str(native / 'report/scripts/report.sh')]) == b'report-ready'
for target in (native / 'extra', native / 'report/SKILL.md'):
    try: target.write_text('changed')
    except OSError: pass
    else: raise AssertionError('skill mount is writable')
assert not pathlib.Path(sys.argv[2]).exists(), 'source snapshot leaked'
assert not pathlib.Path(sys.argv[3]).exists(), 'source skill leaked'
pathlib.Path('skill-result').write_text('ok')
print('ok')
"#;
            let mut input = Command::new("/usr/bin/python3");
            input.env("PATH", &path).args(["-I", "-c", script, native]).arg(snapshot.path()).arg(&source);
            let command = f.sandbox.command_with_skills(input, harness, Some(&f.workspace), &[], Some(snapshot.path())).unwrap();
            let output = capture(command, &CancellationToken::new(), Duration::from_secs(30)).await.unwrap();
            assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "ok", "{harness}");
            let host_discovery = f.sandbox.root.join("profiles").join(harness).join(native);
            assert!(!host_discovery.join("report/SKILL.md").exists(), "host profile was modified");
        }
        assert_eq!(fs::read_to_string(f.workspace.join("skill-result")).unwrap(), "ok");
    }
    #[tokio::test]
    #[ignore = "requires installed bwrap/pasta/uv, allowed user namespaces and internet; provisions private test runtime"]
    async fn isolated_scientific_runtime_and_host_secret_denial() {
        let temp = tempfile::tempdir().unwrap();
        let resources = temp.path().join("resources");
        fs::create_dir(&resources).unwrap();
        let sandbox = LinuxSandbox::new(temp.path().join("data"), resources);
        let path = std::env::var("PATH").unwrap();
        sandbox.prepare(&path, &CancellationToken::new()).await.unwrap();
        let secret = temp.path().join("host-secret");
        fs::write(&secret, "must not be visible").unwrap();
        let workspace = temp.path().join("work");
        fs::create_dir(&workspace).unwrap();
        let mut command = Command::new("python");
        command.env("PATH", &path).env("OPENAI_API_KEY", "host-secret")
            .args(["-I", "-c", "import os,pathlib,sys; assert not pathlib.Path(sys.argv[1]).exists(); assert 'OPENAI_API_KEY' not in os.environ; pathlib.Path('allowed').write_text('workspace')"])
            .arg(secret);
        let command = sandbox.wrap(command, "python", Some(&workspace), &[]).await.unwrap();
        capture(command, &CancellationToken::new(), Duration::from_secs(30)).await.unwrap();
        assert_eq!(fs::read_to_string(workspace.join("allowed")).unwrap(), "workspace");

        // The scientific stack works on workspace data, the host stays invisible,
        // writes are confined, and internet access works through pasta.
        const SCRIPT: &str = r#"
import os, pathlib, sys, urllib.request
import numpy as np, pandas as pd
frame = pd.DataFrame({'a': np.arange(5), 'b': np.linspace(0, 1, 5)})
frame.to_csv('data.csv', index=False)
assert pd.read_csv('data.csv').a.sum() == 10
home = pathlib.Path(sys.argv[1])
leaked = [n for n in sys.argv[2:] if (home / n).exists()]
# Read-only tool grants (node, bun, uv, git) make their parent directories exist,
# but only those installations may be visible, never other files beside them.
allowed = tuple(str(home / p) for p in ('.local/bin/', '.local/share/mise/installs/', '.cargo/bin/'))
files = [os.path.join(d, f) for n in leaked for d, _, names in os.walk(home / n) for f in names]
stray = [f for f in files if not f.startswith(allowed)]
assert not stray, f'host HOME files leaked: {stray[:20]}'
for forbidden in ('/etc/shadow', '/usr/lib/sandbox-write-probe', str(home / 'sandbox-write-probe')):
    try: open(forbidden, 'w').write('x')
    except OSError: pass
    else: raise AssertionError(f'wrote outside the workspace: {forbidden}')
assert urllib.request.urlopen('https://pypi.org/simple/six/', timeout=20).status == 200
print('ok')
"#;
        // The temp directory may live under HOME, which then exists as a mount parent;
        // what must not be visible is everything else in it.
        let home = dirs::home_dir().unwrap();
        let ancestor = temp.path().strip_prefix(&home).ok().and_then(|p| p.components().next()).map(|c| c.as_os_str().to_owned());
        let entries: Vec<_> = fs::read_dir(&home).unwrap().flatten().map(|e| e.file_name())
            .filter(|name| Some(name) != ancestor.as_ref()).collect();
        assert!(!entries.is_empty(), "test needs a non-empty HOME");
        let mut command = Command::new("python");
        command.env("PATH", &path).args(["-I", "-c", SCRIPT]).arg(&home).args(&entries);
        let command = sandbox.wrap(command, "python", Some(&workspace), &[]).await.unwrap();
        let output = capture(command, &CancellationToken::new(), Duration::from_secs(60)).await.unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "ok");
        assert!(workspace.join("data.csv").is_file());
        assert!(!home.join("sandbox-write-probe").exists());
    }
}
