import Darwin
import Foundation

/// Native macOS confinement with Seatbelt (`/usr/bin/sandbox-exec`). Ported from `sandbox/macos.rs`.
///
/// One deny-by-default profile, enforced by the kernel on the harness and everything it spawns:
/// * reads: only the managed Python runtime, the resolved tool installations and system essentials;
/// * writes: only the selected workspace, the harness's private profile and the shared memory dir;
/// * network: internet and DNS, but no host loopback services and no host Unix sockets
///   (OpenCode gets a narrower loopback exception, see `Loopback`);
/// * environment: cleared and rebuilt from an allow-list; HOME is the private profile.
public final class SeatbeltSandbox: HarnessSandbox {
    public static let python = "3.13.17"
    public static let numpy = "2.5.4"
    public static let pandas = "3.1.1"
    static let dateutil = "2.9.0.post0"
    static let six = "1.17.0"
    static let sandboxExec = "/usr/bin/sandbox-exec"

    /// The hash-locked wheels of the private runtime (macOS arm64 and x86_64). This app owns the macOS
    /// lock; a test checks it against the version constants.
    static let lock = """
        # CPython 3.13, macOS arm64 (11.0+) and x86_64 (10.13+) wheels, PyPI release SHA-256 digests.
        # No source builds or optional scientific dependencies.
        numpy==2.5.4 \\
            --hash=sha256:2377da2dd3ba2c1200956acbab2a358c83b8e1f8531191672d1cd6ad83250d53 \\
            --hash=sha256:6d6a71b9d9a97c03633aa12565ef2825ffa036cc1d99cfd50dacf0f128af4fe2 \\
            --hash=sha256:7415db95818b39ec475a5eea54d9e3b6bc83e3912158e46da3438cdce399804d \\
            --hash=sha256:d8200f16437b289a5bb927c6e184eccc3e8389bc0070fea4cd5b9e13c1757959
        pandas==3.1.1 \\
            --hash=sha256:01bd1d4c5fc999324382d55499cef0f9cc7c1b09d91ae6dabe82f0237e43b3a0 \\
            --hash=sha256:269716b079899a92953837d13ed215ef2d36dbf8dd3787faf617f1160a2f5062
        python-dateutil==2.9.0.post0 --hash=sha256:a8b2bc7bffae282281c8140a97d3aa9c14da0b136dfe83f850eea9a5f7470427
        six==1.17.0 --hash=sha256:4721f391ed90541fddacab5acf947aa0d3dc7d27b2e1e8eda2be8970586c3274

        """

    /// Readiness stamp: the lock alone cannot detect an interpreter bump.
    static var stamp: String { "python==\(python)\n\(lock)" }

    /// Read-only system files `system.sb` does not already cover: CA roots and resolver data,
    /// the `/bin/sh` and developer-tool dispatch shims (git, xcrun), and the SIP-protected system
    /// commands in `/bin` and `/usr/bin` (ls, cat, grep, sed, …) that agents' shell tools rely on.
    /// Not in the Tauri app, whose macOS profile leaves agents without them.
    static let systemRuntime = [
        "/private/etc/ssl", "/private/etc/hosts", "/private/etc/resolv.conf", "/private/var/select", "/Library/Developer/CommandLineTools",
        "/bin", "/usr/bin",
    ]

    static let stateDirectories = ["configs", "skills", "runtime", "profiles", "memory", "control", "provision"]

    /// Paths never appear in this text: every path is a `-D` parameter, so no path can inject policy.
    static let baseProfile = #"""
        (version 1)
        (deny default)
        (import "system.sb")

        ; Executables are gated by read access: only granted trees can be executed.
        (allow process-exec* process-fork)
        (allow signal (target same-sandbox))

        ; Terminals, so `Vulcanus sandbox claude auth login` can be interactive.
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
        ; Host loopback services (databases, dev servers) are off limits.
        ; Later rules win, so this must stay after the allow above.
        (deny network-outbound (remote ip "localhost:*"))

        """#

    /// `data/sandbox`.
    let root: String
    let resources: String
    /// The app executable, which doubles as the bridge (never a workspace).
    let executable: String
    /// When true, the host's CLI logins are shared with each harness's private profile: `codex` and
    /// `claude` here, OpenCode's (and its cloud providers) as described in `OpenCodeLogins`.
    public let syncsHostCredentials: Bool
    private let initialization: Result<Void, VulcanusError>

    public init(
        data: URL, resources: URL, executable: URL? = Bundle.main.executableURL, syncHostCredentials: Bool = false
    ) {
        root = data.appending(path: "sandbox").path
        self.resources = resources.path
        self.executable = executable?.path ?? CommandLine.arguments[0]
        syncsHostCredentials = syncHostCredentials
        let root = self.root
        initialization = Result<Void, Error>(catching: {
            try privateDirectory(root)
            for directory in Self.stateDirectories { try privateDirectory(joinPath(root, directory)) }
        }).mapError { VulcanusError($0.userMessage) }
    }

    public func pruneTemporaryFiles() {
        let profiles = URL(filePath: joinPath(root, "profiles"), directoryHint: .isDirectory)
        for harness in ["claude", "codex", "opencode", "python"] {
            TemporaryPruning.standard.prune(profiles.appending(path: "\(harness)/tmp", directoryHint: .isDirectory))
        }
    }

    public var enforced: Bool { true }
    /// Distinct from the Tauri app's `macos-sandbox-v1`: imported sessions start fresh in this app.
    public var fingerprint: String { "macos-swift-sandbox-v1" }

    public var agentNotice: String {
        "\n\n[Environment note from the app, not the user] You are running in a macOS sandbox. When no ready-made tool fits and you do need code, `python` is CPython \(Self.python) with only NumPy \(Self.numpy) and pandas \(Self.pandas) (plus python-dateutil and six). That interpreter is read-only and has no pip, so extra Python packages cannot be installed into it. Only the working folder and your private home (including its tmp folder) are writable; the rest of the host filesystem is not available. Services listening on this computer's loopback interface are not reachable."
    }

    private func initialized() throws {
        try initialization.get()
        try privateDirectory(root)
        for directory in Self.stateDirectories { try privateDirectory(joinPath(root, directory)) }
    }

    public func configDirectory() throws -> URL {
        try initialized()
        return URL(filePath: joinPath(root, "configs"), directoryHint: .isDirectory)
    }

    public func skillsDirectory() throws -> URL {
        try initialized()
        return URL(filePath: joinPath(root, "skills"), directoryHint: .isDirectory)
    }

    var pythonPath: String { joinPath(root, "runtime/venv/bin/python") }
    private var lockPath: String { joinPath(root, "runtime/requirements.lock") }
    private var readyPath: String { joinPath(root, "runtime/ready.lock") }

    private func contents(_ path: String) -> String? { try? String(contentsOfFile: path, encoding: .utf8) }

    // MARK: - Status and provisioning

    public func status(path: String) async -> SandboxStatus {
        do {
            return try ready(try await check(path: path))
        } catch {
            return SandboxStatus(supported: true, ready: false, reason: error.userMessage)
        }
    }

    private func ready(_ python: SandboxStatus.Python) throws -> SandboxStatus {
        let quoted = "'" + executable.replacingOccurrences(of: "'", with: "'\\''") + "'"
        return SandboxStatus(
            supported: true, ready: true, python: python, profileRoot: joinPath(root, "profiles"),
            loginCommands: [
                "claude": "\(quoted) sandbox claude auth login",
                "codex": "\(quoted) sandbox codex login --device-auth",
                "opencode": "\(quoted) sandbox opencode auth login",
            ])
    }

    /// Runs the self-check inside the real policy: versions, confinement, private storage and network rules.
    private func check(path: String) async throws -> SandboxStatus.Python {
        try initialized()
        _ = try Self.helper()
        guard isFile(pythonPath) else { throw VulcanusError("Prepare the private Python runtime before starting an agent.") }
        guard contents(lockPath) == Self.lock else {
            throw VulcanusError("The managed scientific runtime is missing its current dependency lock; prepare it again.")
        }
        // A listener the workload must not be able to reach: host loopback services are denied.
        let listener = try LoopbackListener()
        defer { listener.close() }
        let profile = joinPath(try sandboxCanonical(joinPath(root, "profiles")), "python")
        var probe = Command(pythonPath, ["-I", "-c", Self.probe])
        probe.environment["PATH"] = path
        probe.currentDirectory = nil
        probe.arguments += [profile, hostHome ?? "", try sandboxCanonical(root), Self.python, Self.numpy, Self.pandas, Self.dateutil, Self.six, String(listener.port)]
        let command = try await self.command(probe, harness: "python", workspace: nil, readOnly: [], skills: nil)
        let output = try await Self.run(command, timeout: 60)
        let python: SandboxStatus.Python
        do {
            python = try JSONDecoder().decode(SandboxStatus.Python.self, from: Data(output.stdout.utf8))
        } catch {
            throw VulcanusError("Sandbox self-check returned invalid metadata: \(error.userMessage)")
        }
        try writePrivateFile(readyPath, Data(Self.stamp.utf8))
        return python
    }

    /// Installs CPython and the hash-locked wheels with the bundled uv. Cancelled with the task.
    public func prepare(path: String) async throws -> SandboxStatus {
        try initialized()
        _ = try Self.helper()
        // A file lock serializes desktop and headless processes (and concurrent calls in this one).
        let lockFile = joinPath(root, "control/prepare.lock")
        let fd = open(lockFile, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw VulcanusError("\(lockFile): \(String(cString: strerror(errno)))") }
        defer { Darwin.close(fd) }
        while flock(fd, LOCK_EX | LOCK_NB) != 0 {
            guard errno == EWOULDBLOCK else { throw VulcanusError(String(cString: strerror(errno))) }
            do { try await Task.sleep(for: .milliseconds(100)) } catch { throw VulcanusError("Sandbox preparation cancelled") }
        }
        if let python = try? await check(path: path) { return try ready(python) }
        if FileManager.default.fileExists(atPath: readyPath) { try FileManager.default.removeItem(atPath: readyPath) }
        let bundled = joinPath(resources, "sandbox-runtime/uv")
        let uv = isFile(bundled) ? try sandboxCanonical(bundled) : try resolveProgram("uv", path: path)
        // Trusted uv provisioning is the only host-side runtime operation: no inherited
        // credentials or config, and only prebuilt, hash-locked wheels.
        _ = try await Self.run(uvCommand(uv, ["python", "install", Self.python, "--no-bin"]), timeout: 600)
        _ = try await Self.run(
            uvCommand(uv, ["venv", "--clear", "--python", Self.python, "--managed-python", joinPath(root, "runtime/venv")]), timeout: 120)
        try writePrivateFile(lockPath, Data(Self.lock.utf8))
        _ = try await Self.run(
            uvCommand(uv, ["pip", "sync", "--require-hashes", "--only-binary", ":all:", "--python", pythonPath, lockPath]), timeout: 600)
        return try ready(try await check(path: path))
    }

    private func uvCommand(_ uv: String, _ arguments: [String]) -> Command {
        let provision = joinPath(root, "provision")
        return Command(
            uv, arguments,
            environment: [
                "PATH": "/usr/bin:/bin", "HOME": provision, "XDG_CONFIG_HOME": joinPath(provision, "config"),
                "XDG_CACHE_HOME": joinPath(provision, "cache"), "UV_NO_CONFIG": "true", "UV_MANAGED_PYTHON": "true",
                "UV_PYTHON_INSTALL_DIR": joinPath(root, "runtime/python"), "UV_PYTHON_BIN_DIR": joinPath(root, "runtime/bin"),
                "UV_CACHE_DIR": joinPath(provision, "cache/uv"), "UV_PYTHON_DOWNLOADS": "automatic",
                "UV_DEFAULT_INDEX": "https://pypi.org/simple", "UV_KEYRING_PROVIDER": "disabled", "UV_LINK_MODE": "copy", "LANG": "en_US.UTF-8",
            ], currentDirectory: provision)
    }

    /// Runs a sandbox maintenance command; a failing exit includes its stderr.
    static func run(_ command: Command, timeout: Double) async throws -> Capture {
        let result: Capture
        do {
            result = try await capture(command, timeout: timeout)
        } catch is CancellationError {
            throw VulcanusError("Sandbox operation cancelled")
        } catch let error as VulcanusError where error.message == "Timed out" {
            throw VulcanusError("Sandbox operation timed out")
        }
        if Task.isCancelled { throw VulcanusError("Sandbox operation cancelled") }
        guard result.code == 0 else {
            let status = result.code.map { "exit status: \($0)" } ?? "signal"
            throw VulcanusError("Sandbox operation failed (\(status)): \(result.stderr)")
        }
        return result
    }

    /// The system `sandbox-exec`, after checking it is root-owned and not group/world-writable or setuid.
    static func helper() throws -> String {
        if geteuid() == 0 { throw VulcanusError("Refusing to start a user sandbox as root") }
        let helper: String
        do { helper = try canonicalPath(sandboxExec) } catch { throw VulcanusError("Required OS component sandbox-exec: \(error.userMessage)") }
        guard let info = fileInfo(helper), info.mode & 0o6022 == 0, info.uid == 0 else {
            throw VulcanusError("OS helper must be owned by root, non-setuid, and not writable by group/others: \(helper)")
        }
        return helper
    }

    // MARK: - Wrapping

    public func wrap(_ command: Command, harness: String, workspace: String?, readOnly: [String], skills: URL?) async throws -> Command {
        try initialized()
        guard isFile(pythonPath), contents(lockPath) == Self.lock, contents(readyPath) == Self.stamp else {
            throw VulcanusError("Prepare the private Python runtime in Capability settings before starting an agent.")
        }
        // Provisioning/status already exercised this policy; the real launch enforces it again.
        return try await self.command(command, harness: harness, workspace: workspace, readOnly: readOnly, skills: skills?.path)
    }

    func command(_ input: Command, harness: String, workspace: String?, readOnly: [String], skills: String?) async throws -> Command {
        try initialized()
        guard ["claude", "codex", "opencode", "python"].contains(harness) else { throw VulcanusError("Unknown sandbox profile: \(harness)") }
        guard let path = input.environment["PATH"] else { throw VulcanusError("Sandbox commands require an explicit tool-discovery PATH") }
        let sandboxExec = try Self.helper()
        let program = ["python", "python3", "python3.13"].contains(input.executable) ? pythonPath : try resolveProgram(input.executable, path: path)
        let profile = joinPath(try sandboxCanonical(joinPath(root, "profiles")), harness)
        try privateDirectory(profile)
        try privateDirectory(joinPath(profile, "tmp"))
        if harness == "codex" { try privateDirectory(joinPath(profile, ".codex")) }
        let workspace = try workspace.map(sandboxCanonical)
        let root = try sandboxCanonical(self.root)
        let resources = try sandboxCanonical(self.resources)
        let app = try sandboxCanonical(executable)
        let memory = joinPath(root, "memory")
        var protected = [root, resources, app]
        if let data = parentPath(root) { protected.append(data) }

        var grants = Set<String>()
        for runtime in Self.systemRuntime where FileManager.default.fileExists(atPath: runtime) {
            grants.insert(try canonicalPath(runtime))
            grants.insert(runtime)
        }
        grants.insert(joinPath(root, "runtime"))
        grants.insert(joinPath(root, "configs"))
        var pending = readOnly + [program]
        // Runtime commands MCP descendants can launch, without exposing the host PATH's other directories.
        // ffmpeg/ffprobe: the audio and video tools decode MP4, M4A, WebM and other containers with them.
        for tool in ["node", "bun", "uv", "git", "sh", "ffmpeg", "ffprobe"] {
            if let found = try? resolveProgram(tool, path: path) { pending.append(found) }
        }
        var seen = Set<String>()
        var toolDirectories = Set<String>()
        while let grant = pending.popLast() {
            guard seen.insert(grant).inserted else { continue }
            if seen.count > 512 { throw VulcanusError("Too many recursive runtime dependencies") }
            try validateGrant(grant)
            let actual = try sandboxCanonical(grant)
            try validateGrant(actual)
            for candidate in [grant, actual] {
                if let prefix = managedInstallation(candidate) { pending.append(prefix) }
            }
            // Seatbelt checks a symlink itself when it is read and the real path when it is opened.
            grants.insert(grant)
            grants.insert(actual)
            if isDirectory(actual) { pending += try nodeDependencies(actual) }
            if isFile(actual) {
                if let parent = parentPath(grant) { toolDirectories.insert(parent) }
                let head = (try? FileHandle(forReadingFrom: URL(filePath: actual)).read(upToCount: 1024)) ?? Data()
                if head.starts(with: Data("#!".utf8)) {
                    let line = String(decoding: head.dropFirst(2), as: UTF8.self).split(separator: "\n", omittingEmptySubsequences: false).first ?? ""
                    let words = line.split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
                    if let interpreter = words.first {
                        pending.append(try resolveProgram(interpreter, path: path))
                        if lastComponent(interpreter) == "env" {
                            guard let name = words.dropFirst().first(where: { !$0.hasPrefix("-") }) else {
                                throw VulcanusError("Unsupported env shebang")
                            }
                            pending.append(try resolveProgram(name, path: path))
                        }
                    }
                } else {
                    // Homebrew and other tools link dylibs by absolute path outside /usr/lib.
                    pending += machoDependencies(actual)
                }
                // npm CLI scripts need package-local siblings, not the whole npm installation.
                if let package = nodePackage(actual) { pending.append(package) }
                if let bin = parentPath(actual), lastComponent(bin) == "bin", let prefix = parentPath(bin) {
                    let libraries = joinPath(prefix, "lib")
                    if lastComponent(actual).hasPrefix("python") && isDirectory(libraries) && !isWithin(prefix, "/usr") && !isWithin(prefix, "/bin") {
                        pending.append(libraries)
                    }
                }
            }
            var venv: String?
            if isDirectory(actual) && isFile(joinPath(actual, ".venv/pyvenv.cfg")) {
                venv = joinPath(actual, ".venv")
            } else if isDirectory(actual) && isFile(joinPath(actual, "pyvenv.cfg")) {
                venv = actual
            } else if let bin = parentPath(grant), let candidate = parentPath(bin), isFile(joinPath(candidate, "pyvenv.cfg")) {
                venv = candidate
            }
            if let venv {
                pending.append(venv)
                let config = try String(contentsOfFile: joinPath(venv, "pyvenv.cfg"), encoding: .utf8)
                for line in config.split(separator: "\n") {
                    let parts = line.split(separator: "=", maxSplits: 1)
                    guard parts.count == 2, parts[0].trimmingCharacters(in: .whitespaces) == "home" else { continue }
                    guard let base = parentPath(parts[1].trimmingCharacters(in: .whitespaces)) else {
                        throw VulcanusError("Invalid virtual environment interpreter home")
                    }
                    pending.append(base)
                }
                pending.append(joinPath(venv, "bin/python"))
            }
        }
        for grant in grants {
            protected.append(grant)
            protected.append(try sandboxCanonical(grant))
        }
        if let workspace { try validateWorkspace(workspace, protected: protected, profile: profile) }
        for grant in grants {
            let actual = try sandboxCanonical(grant)
            let profiles = joinPath(root, "profiles")
            if [grant, actual].contains(where: { overlaps($0, profiles) || overlaps($0, memory) }) {
                throw VulcanusError("Read-only runtime overlaps a writable private profile: \(grant)")
            }
            if (isWithin(actual, root) && !isWithin(actual, joinPath(root, "runtime")) && !isWithin(actual, joinPath(root, "configs")))
                || isWithin(root, actual)
            {
                throw VulcanusError("Runtime grant exposes private sandbox state: \(grant)")
            }
        }
        if let skills {
            let snapshot = try sandboxCanonical(skills)
            guard isWithin(snapshot, joinPath(root, "skills")), isDirectory(snapshot) else {
                throw VulcanusError("Skill snapshots must be directories in the private sandbox skills folder")
            }
            // Only enabled skills, read-only at their own path.
            grants.insert(snapshot)
        }
        // The memory MCP finds its database under HOME, so HOME/.local/share/vulcanus leads to the shared memory.
        try linkMemory(profile: profile, memory: memory)
        var writable = [profile, memory]
        if let workspace { writable.append(workspace) }
        let providers = harness == "opencode" ? HostProviders.fromHost(includeCloud: syncsHostCredentials) : HostProviders()
        if harness == "opencode" { try writeOpenCodeProviders(profile: profile, config: providers.config) }
        if syncsHostCredentials {
            if harness == "codex" { HostAuth.syncCodex(profile: profile) }
            if harness == "claude" { HostAuth.syncClaude(profile: profile) }
        }
        // Host-run capabilities are reached through the app's bridge socket: grant that exact socket only.
        let bridge = parentPath(root).map { HostSupervisor.socketPath(data: URL(filePath: $0, directoryHint: .isDirectory)) }
            .flatMap { FileManager.default.fileExists(atPath: $0) ? $0 : nil }
        let loopback = try await Loopback.snapshot(harness: harness, local: providers.localPorts)
        let (text, params) = Self.render(read: grants, write: writable, loopback: loopback, bridge: bridge)

        let cwd: String
        if let directory = input.currentDirectory {
            let resolved = try sandboxCanonical(directory)
            guard workspace.map({ isWithin(resolved, $0) }) == true || resolved == profile else {
                throw VulcanusError("Working directory is outside the selected workspace: \(resolved)")
            }
            cwd = resolved
        } else {
            cwd = workspace ?? profile
        }
        // /usr/bin/git and friends are xcrun shims that cache lookups in the per-user temp dir shared
        // with the host; that cache stays unwritable, so prefer the real Command Line Tools binaries.
        let developer = "/Library/Developer/CommandLineTools"
        var childPath = [joinPath(root, "runtime/venv/bin")]
        childPath += toolDirectories.sorted().filter { $0 != "/usr/bin" && $0 != "/bin" }
        if isDirectory(joinPath(developer, "usr/bin")) { childPath.append(joinPath(developer, "usr/bin")) }
        childPath += ["/usr/bin", "/bin"]
        let under = { (relative: String) in joinPath(profile, relative) }
        var environment: [String: String] = [
            "HOME": profile, "USER": "sandbox", "LOGNAME": "sandbox", "PATH": childPath.joined(separator: ":"), "LANG": "en_US.UTF-8",
            "TERM": "xterm-256color", "XDG_CONFIG_HOME": under(".config"), "XDG_DATA_HOME": under(".local/share"),
            "XDG_CACHE_HOME": under(".cache"), "XDG_STATE_HOME": under(".local/state"), "TMPDIR": under("tmp"), "SHELL": "/bin/sh",
            "CLAUDE_CONFIG_DIR": under(".claude"),
            // Claude Code otherwise insists on /tmp/claude-<uid>, the host's own session folder.
            "CLAUDE_CODE_TMPDIR": under("tmp"), "CODEX_HOME": under(".codex"), "UV_CACHE_DIR": under(".cache/uv"),
            "UV_PYTHON_INSTALL_DIR": joinPath(root, "runtime/python"), "UV_NO_CONFIG": "true", "UV_PYTHON_DOWNLOADS": "never",
            "PYTHONNOUSERSITE": "1", "PYTHONDONTWRITEBYTECODE": "1",
        ]
        if isDirectory(developer) { environment["DEVELOPER_DIR"] = developer }
        // Use the read-only system CA bundle so Rust/OpenSSL CLIs (such as Codex) verify TLS
        // without needing macOS Keychain / SecurityServer IPC inside the sandbox.
        if isFile("/private/etc/ssl/cert.pem") { environment["SSL_CERT_FILE"] = "/private/etc/ssl/cert.pem" }
        if let config = input.environment["OPENCODE_CONFIG_CONTENT"] { environment["OPENCODE_CONFIG_CONTENT"] = config }
        if let password = input.environment["OPENCODE_PASSWORD"] { environment["OPENCODE_PASSWORD"] = password }
        var arguments = ["-p", text]
        for (name, value) in params { arguments += ["-D", "\(name)=\(value)"] }
        arguments.append(program)
        arguments += input.arguments
        return Command(sandboxExec, arguments, environment: environment, currentDirectory: cwd)
    }

    /// Appends the variable grants to the base profile. Every path is a parameter.
    static func render(read: Set<String>, write: [String], loopback: Loopback?, bridge: String?) -> (String, [(String, String)]) {
        var text = baseProfile
        if let loopback { text += loopback.rules }
        var params: [(String, String)] = []
        var parents = Set<String>()
        if let bridge {
            text += "\n; The host capability bridge (exact socket only, later rules still win).\n"
            text += "(allow network-outbound (remote unix-socket (path-literal (param \"S\"))))\n"
            params.append(("S", bridge))
        }
        for (index, path) in read.sorted().enumerated() {
            text += "(allow file-read* (\(isDirectory(path) ? "subpath" : "literal") (param \"R\(index)\")))\n"
            params.append(("R\(index)", path))
            parents.formUnion(ancestors(path))
        }
        for (index, path) in write.enumerated() {
            text += "(allow file-read* file-write* (subpath (param \"W\(index)\")))\n"
            params.append(("W\(index)", path))
            parents.formUnion(ancestors(path))
        }
        // realpath()/getcwd() stat every parent directory. Metadata only: listing an ancestor stays denied.
        for (index, path) in parents.filter({ $0 != "/" }).sorted().enumerated() {
            text += "(allow file-read-metadata (literal (param \"A\(index)\")))\n"
            params.append(("A\(index)", path))
        }
        return (text, params)
    }

    /// argv: 1 sandbox HOME, 2 host HOME, 3 sandbox root, 4-8 pinned versions, 9 host loopback port.
    static let probe = #"""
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
        """#
}

/// A listening TCP socket on 127.0.0.1 with an ephemeral port.
final class LoopbackListener {
    let fd: Int32
    let port: UInt16

    init() throws {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw VulcanusError("Cannot create a socket: \(String(cString: strerror(errno)))") }
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        address.sin_port = 0
        let length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let bound = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, length) } }
        guard bound == 0, listen(fd, 1) == 0 else {
            Darwin.close(fd)
            throw VulcanusError("Cannot listen on loopback: \(String(cString: strerror(errno)))")
        }
        var actual = sockaddr_in()
        var size = length
        _ = withUnsafeMutablePointer(to: &actual) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &size) } }
        self.fd = fd
        port = UInt16(bigEndian: actual.sin_port)
    }

    func close() { Darwin.close(fd) }
}
