import Darwin
import Foundation
import Security

// Path validation and runtime discovery for the Seatbelt sandbox.
// Ported from `sandbox/macos.rs`; every rule here is a security boundary, keep them identical.

/// Component-wise prefix test (like Rust's `Path::starts_with`).
func isWithin(_ path: String, _ base: String) -> Bool {
    if base == "/" { return path.hasPrefix("/") }
    return path == base || path.hasPrefix(base + "/")
}

func overlaps(_ a: String, _ b: String) -> Bool { isWithin(a, b) || isWithin(b, a) }

/// `path` without its last component ("/" for top-level entries, `nil` for "/").
func parentPath(_ path: String) -> String? {
    guard path != "/" else { return nil }
    let parent = (path as NSString).deletingLastPathComponent
    return parent.isEmpty ? "/" : parent
}

func lastComponent(_ path: String) -> String { (path as NSString).lastPathComponent }

func joinPath(_ base: String, _ relative: String) -> String {
    base == "/" ? "/" + relative : base + "/" + relative
}

/// Every strict ancestor of `path`, nearest first, ending with "/".
func ancestors(_ path: String) -> [String] {
    var out: [String] = []
    var current = path
    while let parent = parentPath(current) {
        out.append(parent)
        current = parent
    }
    return out
}

/// Absolute and normalized (no "." or ".." components).
func isNormalizedAbsolute(_ path: String) -> Bool {
    guard path.hasPrefix("/") else { return false }
    return !path.split(separator: "/").contains { $0 == "." || $0 == ".." }
}

/// The real path of an absolute, normalized path.
func sandboxCanonical(_ path: String) throws -> String {
    guard isNormalizedAbsolute(path) else { throw VulcanusError("Sandbox paths must be absolute and normalized: \(path)") }
    do { return try canonicalPath(path) } catch { throw VulcanusError("\(path): \(error.userMessage)") }
}

struct FileInfo {
    var isDirectory: Bool
    var isRegular: Bool
    var isSymlink: Bool
    var uid: uid_t
    var mode: mode_t
}

/// `stat` (following links) or `lstat`.
func fileInfo(_ path: String, follow: Bool = true) -> FileInfo? {
    var info = stat()
    let result = follow ? stat(path, &info) : lstat(path, &info)
    guard result == 0 else { return nil }
    let type = info.st_mode & S_IFMT
    return FileInfo(isDirectory: type == S_IFDIR, isRegular: type == S_IFREG, isSymlink: type == S_IFLNK, uid: info.st_uid, mode: info.st_mode)
}

func isDirectory(_ path: String) -> Bool { fileInfo(path)?.isDirectory ?? false }
func isFile(_ path: String) -> Bool { fileInfo(path)?.isRegular ?? false }

var hostHome: String? {
    try? canonicalPath(FileManager.default.homeDirectoryForCurrentUser.path)
}

/// Finds `program` on `path` (relative names only) and canonicalizes its directory, keeping
/// the file name: multi-call binaries and venv launchers depend on it.
func resolveProgram(_ program: String, path: String) throws -> String {
    if program.hasPrefix("/") {
        _ = try sandboxCanonical(program)
        return program
    }
    guard !program.isEmpty, !program.contains("/") else { throw VulcanusError("Relative executable paths are not allowed: \(program)") }
    guard let found = ShellEnvironment.which(program, in: path) else { throw VulcanusError("Cannot resolve \(program): not found") }
    let directory = found.deletingLastPathComponent().path
    do {
        return joinPath(try canonicalPath(directory), found.lastPathComponent)
    } catch {
        throw VulcanusError("\(directory): \(error.userMessage)")
    }
}

/// Rejects grants that are too broad or expose credentials, devices or private application data.
func validateGrant(_ path: String) throws {
    guard isNormalizedAbsolute(path) else { throw VulcanusError("Runtime grant must be absolute and normalized: \(path)") }
    for forbidden in ["/dev", "/private/var/db", "/private/var/root"] where overlaps(path, forbidden) {
        throw VulcanusError("Unsafe runtime grant: \(path)")
    }
    let broad = [
        "/", "/Users", "/private", "/private/etc", "/private/tmp", "/private/var", "/etc", "/tmp", "/var", "/opt", "/opt/homebrew",
        "/usr/local", "/Library", "/Applications", "/System", "/Volumes",
    ]
    if broad.contains(path) { throw VulcanusError("Runtime grant is too broad: \(path)") }
    if let home = hostHome {
        if isWithin(home, path) { throw VulcanusError("Runtime grant exposes the host HOME: \(path)") }
        let secrets = [
            ".local/share/opencode", ".local/share/keyrings", ".local/state", ".claude.json", ".npmrc", ".netrc", ".git-credentials",
            ".gitconfig", "Library/Keychains", "Library/Cookies", "Library/Safari", "Library/Mail", "Library/Messages",
            "Library/Containers", "Library/Group Containers", "Library/Application Support/Google",
            "Library/Application Support/Firefox", "Library/Application Support/AddressBook", "Library/Application Support/com.apple.TCC",
        ]
        for secret in secrets where overlaps(path, joinPath(home, secret)) {
            throw VulcanusError("Runtime grant overlaps host credentials or private application data: \(path)")
        }
    }
    guard let info = fileInfo(path) else { throw VulcanusError("\(path): \(String(cString: strerror(errno)))") }
    if !info.isRegular && !info.isDirectory { throw VulcanusError("Runtime grants must be ordinary files or directories: \(path)") }
    let credentials: Set<Substring> = [".ssh", ".aws", ".gnupg", ".docker", ".kube", ".claude", ".codex", ".config"]
    if path.split(separator: "/").contains(where: credentials.contains) {
        throw VulcanusError("Runtime grant overlaps a host credential/configuration directory: \(path)")
    }
}

/// A workspace must be an ordinary folder away from system paths, application state and runtimes.
func validateWorkspace(_ workspace: String, protected: [String], profile: String) throws {
    guard isDirectory(workspace) else { throw VulcanusError("Selected workspace is not a directory") }
    if workspace == "/" || (hostHome.map { isWithin($0, workspace) } ?? false) {
        throw VulcanusError("A workspace must not be the host HOME or one of its ancestors")
    }
    for forbidden in [
        "/System", "/usr", "/bin", "/sbin", "/etc", "/private/etc", "/private/var/db", "/dev", "/Library", "/Applications", "/cores",
    ] where overlaps(workspace, forbidden) {
        throw VulcanusError("Workspace overlaps a protected system path: \(forbidden)")
    }
    if protected.contains(where: { overlaps(workspace, $0) }) || overlaps(workspace, profile) {
        throw VulcanusError("Workspace overlaps application state, a runtime, helper, or private profile")
    }
    do { try validateGrant(workspace) } catch { throw VulcanusError("Unsafe working folder: \(error.userMessage)") }
}

/// A version-manager or Homebrew installation is one immutable runtime, never the manager's
/// HOME (or the rest of the Cellar).
func managedInstallation(_ file: String) -> String? {
    let environment = ProcessInfo.processInfo.environment
    for version in [file] + ancestors(file) {
        guard let parent = parentPath(version) else { continue }
        if let installs = parentPath(parent) {
            if lastComponent(installs) == "installs", let manager = parentPath(installs) {
                // mise/asdf: <manager>/installs/<tool>/<version>
                if ["mise", ".asdf", "asdf"].contains(lastComponent(manager)) || environment["MISE_DATA_DIR"] == manager { return version }
            }
            // Homebrew: <prefix>/Cellar/<formula>/<version> and <prefix>/Caskroom/<cask>/<version>.
            // Casks such as Codex run helpers that ship beside the binary (codex-code-mode-host, rg).
            if ["Cellar", "Caskroom"].contains(lastComponent(installs)) { return version }
            // nvm: ~/.nvm/versions/node/<version>
            if lastComponent(parent) == "node", lastComponent(installs) == "versions", let nvm = parentPath(installs),
                lastComponent(nvm) == ".nvm" || environment["NVM_DIR"] == nvm
            {
                return version
            }
        }
        // fnm: <fnm>/node-versions/<version>/installation
        if lastComponent(version) == "installation", let versions = parentPath(parent), lastComponent(versions) == "node-versions" {
            return parent
        }
    }
    return nil
}

/// Non-system dylibs a Mach-O image links against (only existing ones). Absolute install names
/// are taken as is; `@rpath`, `@loader_path` and `@executable_path` names are resolved against the
/// image's own `LC_RPATH` entries and folder (Xcode debug builds load `<App>.debug.dylib` that way).
func machoDependencies(_ file: String) -> [String] {
    guard let handle = FileHandle(forReadingAtPath: file) else { return [] }
    defer { try? handle.close() }
    func read(_ count: Int) -> [UInt8]? {
        guard let data = try? handle.read(upToCount: count), data.count == count else { return nil }
        return [UInt8](data)
    }
    func be(_ b: [UInt8], _ i: Int) -> UInt32 { UInt32(b[i]) << 24 | UInt32(b[i + 1]) << 16 | UInt32(b[i + 2]) << 8 | UInt32(b[i + 3]) }
    func le(_ b: [UInt8], _ i: Int) -> UInt32 { UInt32(b[i]) | UInt32(b[i + 1]) << 8 | UInt32(b[i + 2]) << 16 | UInt32(b[i + 3]) << 24 }
    #if arch(arm64)
        let host: UInt32 = 0x0100_000c
    #else
        let host: UInt32 = 0x0100_0007
    #endif
    guard let head = read(8) else { return [] }
    var base: UInt64 = 0
    if be(head, 0) == 0xcafe_babe {
        // Universal binary: this machine's slice.
        let count = min(be(head, 4), 16)
        var found: UInt64?
        for _ in 0..<count {
            guard let entry = read(20) else { return [] }
            if be(entry, 0) == host {
                found = UInt64(be(entry, 8))
                break
            }
        }
        guard let found else { return [] }
        base = found
    }
    guard (try? handle.seek(toOffset: base)) != nil, let header = read(32), le(header, 0) == 0xfeed_facf else { return [] }
    let count = le(header, 16)
    let size = Int(le(header, 20))
    guard size <= 1 << 20, let commands = read(size) else { return [] }
    let dylibCommands: Set<UInt32> = [0xc, 0x20, 0x8000_0018, 0x8000_001f, 0x8000_0023]
    let rpathCommand: UInt32 = 0x8000_001c
    var offset = 0
    var names: [String] = []
    var rpaths: [String] = []
    for _ in 0..<count {
        guard offset + 8 <= commands.count else { break }
        let command = le(commands, offset)
        let length = Int(le(commands, offset + 4))
        guard length >= 8, offset + length <= commands.count else { break }
        if (dylibCommands.contains(command) && length > 24) || (command == rpathCommand && length > 12) {
            let nameOffset = Int(le(commands, offset + 8))
            if nameOffset < length {
                let bytes = commands[(offset + nameOffset)..<(offset + length)]
                let end = bytes.firstIndex(of: 0) ?? bytes.endIndex
                if let name = String(bytes: bytes[bytes.startIndex..<end], encoding: .utf8) {
                    if command == rpathCommand { rpaths.append(name) } else { names.append(name) }
                }
            }
        }
        offset += length
    }
    let folder = parentPath(file) ?? "/"
    func expand(_ name: String) -> String {
        for prefix in ["@loader_path", "@executable_path"] {
            if name == prefix { return folder }
            if name.hasPrefix(prefix + "/") { return joinPath(folder, String(name.dropFirst(prefix.count + 1))) }
        }
        return name
    }
    var found: [String] = []
    for name in names {
        var candidates: [String]
        if name.hasPrefix("@rpath/") {
            let rest = String(name.dropFirst("@rpath/".count))
            candidates = rpaths.map { joinPath(expand($0), rest) }
        } else {
            candidates = [expand(name)]
        }
        // Normalized, absolute, existing and outside the dyld shared cache.
        candidates = candidates.compactMap(lexicallyNormalized)
        if let match = candidates.first(where: { FileManager.default.fileExists(atPath: $0) }),
            match.hasPrefix("/"), !match.hasPrefix("/usr/lib/"), !match.hasPrefix("/System/")
        {
            found.append(match)
        }
    }
    return found
}

/// Resolves "." and ".." without touching the filesystem (Foundation's `standardizingPath` also
/// rewrites `/private/var` to `/var`). `nil` for relative paths.
func lexicallyNormalized(_ path: String) -> String? {
    guard path.hasPrefix("/") else { return nil }
    var parts: [Substring] = []
    for part in path.split(separator: "/") {
        if part == "." { continue }
        if part == ".." { _ = parts.popLast() } else { parts.append(part) }
    }
    return "/" + parts.joined(separator: "/")
}

/// The npm package folder containing `file` (`…/node_modules/<name>` or `…/node_modules/@scope/<name>`).
func nodePackage(_ file: String) -> String? {
    let components = file.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
    guard let index = components.lastIndex(of: "node_modules"), index + 1 < components.count else { return nil }
    let end = index + (components[index + 1].hasPrefix("@") ? 3 : 2)
    guard components.count >= end else { return nil }
    return "/" + components[..<end].joined(separator: "/")
}

/// Installed npm dependencies of a package, found with Node's ancestor search, without
/// exposing a whole global node_modules.
func nodeDependencies(_ package: String) throws -> [String] {
    let manifest = joinPath(package, "package.json")
    guard isFile(manifest) else { return [] }
    let metadata: JSONValue
    do {
        metadata = try JSONValue.parse(Data(contentsOf: URL(filePath: manifest)))
    } catch {
        throw VulcanusError("Cannot read installed CLI metadata \(manifest): \(error.userMessage)")
    }
    var dependencies = Set<String>()
    for section in ["dependencies", "optionalDependencies", "peerDependencies"] {
        for name in (metadata[section].object ?? [:]).keys {
            let parts = name.split(separator: "/", omittingEmptySubsequences: false)
            let valid = name.hasPrefix("@") ? parts.count == 2 : parts.count == 1
            if !valid || parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." || $0.contains("\\") }) {
                throw VulcanusError("Unsafe installed npm dependency name: \(name)")
            }
            for ancestor in [package] + ancestors(package) {
                let candidate = joinPath(joinPath(ancestor, "node_modules"), name)
                if isDirectory(candidate) {
                    dependencies.insert(candidate)
                    break
                }
            }
        }
    }
    return dependencies.sorted()
}

/// Creates `path` (mode 0700) without traversing symlinks, and checks it is private to this user.
func privateDirectory(_ path: String) throws {
    guard path.hasPrefix("/") else { throw VulcanusError("Sandbox storage must be absolute") }
    var current = ""
    for part in path.split(separator: "/") {
        if part == "." || part == ".." { throw VulcanusError("Sandbox storage must be normalized") }
        current += "/" + part
        if let info = fileInfo(current, follow: false) {
            if info.isSymlink || !info.isDirectory {
                throw VulcanusError("Sandbox storage must not traverse symlinks or non-directories: \(current)")
            }
        } else if errno == ENOENT {
            if mkdir(current, 0o700) != 0 && errno != EEXIST { throw VulcanusError("\(current): \(String(cString: strerror(errno)))") }
        } else {
            throw VulcanusError("\(current): \(String(cString: strerror(errno)))")
        }
    }
    guard let info = fileInfo(path), info.uid == geteuid(), info.mode & 0o077 == 0 else {
        throw VulcanusError("Private sandbox directory must be owned by this user with mode 0700: \(path)")
    }
}

/// Refuses a symbolic link anywhere between `root` and `path`. The harness can write its own
/// profile, so a link planted there must not redirect what the app, which is not confined, reads
/// or writes.
func refuseLinkedPath(_ path: String, below root: String) throws {
    guard isWithin(path, root), path != root else { throw VulcanusError("Not a sandbox profile path: \(path)") }
    var current = root
    for part in path.dropFirst(root.count).split(separator: "/") {
        current = joinPath(current, String(part))
        if fileInfo(current, follow: false)?.isSymlink == true {
            throw VulcanusError("Refusing a symbolic link in a sandbox profile: \(current)")
        }
    }
}

/// Writes `data` to `path` atomically inside a private folder.
func writePrivateFile(_ path: String, _ data: Data) throws {
    guard let parent = parentPath(path) else { throw VulcanusError("Missing private file parent") }
    try privateDirectory(parent)
    try data.write(to: URL(filePath: path), options: [.atomic])
}

/// Points `HOME/.local/share/vulcanus` at the shared memory directory, replacing anything that shadows it.
func linkMemory(profile: String, memory: String) throws {
    let parent = joinPath(profile, ".local/share")
    try FileManager.default.createDirectory(atPath: parent, withIntermediateDirectories: true)
    let link = joinPath(parent, "vulcanus")
    if let target = try? FileManager.default.destinationOfSymbolicLink(atPath: link) {
        if target == memory { return }
        try FileManager.default.removeItem(atPath: link)
    } else if fileInfo(link, follow: false) != nil {
        // A real file or directory (for example created by an agent) must not shadow the shared memory.
        try FileManager.default.removeItem(atPath: link)
    }
    try FileManager.default.createSymbolicLink(atPath: link, withDestinationPath: memory)
}

// MARK: - OpenCode loopback

/// Providers from the host OpenCode config, copied into the sandbox's private OpenCode config.
/// Those on this computer (a local model server) also get their loopback port opened. Cloud
/// providers, which may carry API keys, are included only when host logins are shared.
struct HostProviders: Equatable {
    var config: JSONValue?
    var localPorts: Set<UInt16> = []

    init(config: JSONValue? = nil, localPorts: Set<UInt16> = []) {
        self.config = config
        self.localPorts = localPorts
    }

    init(host: JSONValue, includeCloud: Bool) {
        var copied: [String: JSONValue] = ["$schema": "https://opencode.ai/config.json"]
        // `provider` is OpenCode 1's key and `providers` OpenCode 2's; a config may use both.
        for (key, address) in [("provider", "options"), ("providers", "settings")] {
            var providers: [String: JSONValue] = [:]
            for (id, provider) in host[key].object ?? [:] {
                let port = provider[address]["baseURL"].string.flatMap(loopbackPort)
                if let port { localPorts.insert(port) }
                if port != nil || includeCloud { providers[id] = provider }
            }
            if !providers.isEmpty { copied[key] = .object(providers) }
        }
        config = copied.count > 1 ? .object(copied) : nil
    }

    static func fromHost(includeCloud: Bool) -> HostProviders {
        let url = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".config/opencode/opencode.json")
        guard let data = try? Data(contentsOf: url), let config = try? JSONValue.parse(data) else { return HostProviders() }
        return HostProviders(host: config, includeCloud: includeCloud)
    }
}

/// The port of an `http(s)` URL that points at this computer; nothing else qualifies.
func loopbackPort(_ url: String) -> UInt16? {
    guard let separator = url.range(of: "://") else { return nil }
    let scheme = url[..<separator.lowerBound]
    let rest = url[separator.upperBound...]
    let authority = rest.prefix { !"/?#".contains($0) }
    if authority.contains("@") { return nil }
    let host: Substring
    let port: Substring?
    if authority.hasPrefix("[") {
        guard let close = authority.firstIndex(of: "]") else { return nil }
        host = authority[authority.index(after: authority.startIndex)..<close]
        let tail = authority[authority.index(after: close)...]
        port = tail.hasPrefix(":") ? tail.dropFirst() : nil
    } else if let colon = authority.lastIndex(of: ":") {
        host = authority[..<colon]
        port = authority[authority.index(after: colon)...]
    } else {
        host = authority
        port = nil
    }
    guard ["127.0.0.1", "localhost", "::1"].contains(host) else { return nil }
    switch (port, scheme) {
    case (.some(let port), "http"), (.some(let port), "https"): return UInt16(port)
    case (nil, "http"): return 80
    case (nil, "https"): return 443
    default: return nil
    }
}

/// Where OpenCode's host background service listens unless `service.json` says otherwise.
let openCodeServicePort: UInt16 = 49374

/// OpenCode's private server needs loopback. Seatbelt cannot name "my own" ports, so that profile
/// (only that one) may use loopback, except every port a host process already listens on and
/// OpenCode's own background-service port. Weaker than the Linux network namespace.
struct Loopback: Equatable {
    var denied: Set<UInt16>

    static func snapshot(harness: String, local: Set<UInt16>) async throws -> Loopback? {
        guard harness == "opencode" else { return nil }
        // `netstat` sees every user's sockets but can return an empty table for ad-hoc signed
        // binaries; `lsof` only sees this user's. At least one must answer.
        func run(_ program: String, _ args: [String]) async -> String? {
            guard let result = try? await capture(Command(program, args), timeout: 10), result.code == 0 else { return nil }
            return result.stdout
        }
        async let netstat = run("/usr/sbin/netstat", ["-an", "-p", "tcp"])
        async let lsof = run("/usr/sbin/lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fn"])
        let (table, listeners) = await (netstat, lsof)
        if table == nil && listeners == nil { throw VulcanusError("Cannot list host network listeners for the OpenCode sandbox") }
        var denied = table.map(listeningPorts) ?? []
        denied.formUnion(listeners.map(lsofPorts) ?? [])
        denied.insert(openCodeServicePort)
        let service = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".config/opencode/service.json")
        if let data = try? Data(contentsOf: service), let port = (try? JSONValue.parse(data))?["port"].int, let value = UInt16(exactly: port) {
            denied.insert(value)
        }
        denied.subtract(local)
        return Loopback(denied: denied)
    }

    var rules: String {
        var text =
            "\n; OpenCode's private server listens on, and its CLI connects to, a random loopback port.\n(allow network-bind (local ip \"localhost:*\"))\n(allow network-inbound (local ip \"localhost:*\"))\n(allow network-outbound (remote ip \"localhost:*\"))\n; ...but never to a service that already runs on the host (later rules win).\n"
        for port in denied.sorted() { text += "(deny network-outbound (remote ip \"localhost:\(port)\"))\n" }
        return text
    }
}

/// Ports with a TCP listener in `netstat -an -p tcp` output: loopback or wildcard, v4 or v6.
func listeningPorts(_ netstat: String) -> Set<UInt16> {
    Set(
        netstat.split(separator: "\n").filter { $0.hasPrefix("tcp") && $0.contains("LISTEN") }
            .compactMap { line -> UInt16? in
                let fields = line.split(whereSeparator: { $0 == " " || $0 == "\t" })
                guard fields.count > 3 else { return nil }
                let local = fields[3]
                guard ["127.", "*.", "::1.", "localhost."].contains(where: { local.hasPrefix($0) }) else { return nil }
                return local.split(separator: ".").last.flatMap { UInt16($0) }
            })
}

/// Ports from `lsof -Fn` output (`n127.0.0.1:8000`, `n*:5000`, `n[::1]:6379`).
func lsofPorts(_ lsof: String) -> Set<UInt16> {
    Set(
        lsof.split(separator: "\n").compactMap { line -> UInt16? in
            guard line.hasPrefix("n") else { return nil }
            let name = line.dropFirst()
            guard !name.contains("->"), ["127.", "*:", "[::1]:", "[::]:", "localhost:"].contains(where: { name.hasPrefix($0) }) else {
                return nil
            }
            return name.split(separator: ":").last.flatMap { UInt16($0) }
        })
}

/// Keeps the sandbox's own OpenCode config in step with the host's local-model providers.
func writeOpenCodeProviders(profile: String, config: JSONValue?) throws {
    let directory = joinPath(profile, ".config/opencode")
    let file = joinPath(directory, "opencode.json")
    try refuseLinkedPath(file, below: profile)
    guard let config else {
        if FileManager.default.fileExists(atPath: file) { try FileManager.default.removeItem(atPath: file) }
        return
    }
    try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
    try config.data(pretty: true).write(to: URL(filePath: file), options: [.atomic])
    chmod(file, 0o600)
}

// MARK: - Host CLI auth sync

/// Copies only the harness's own login credentials from the host into its private sandbox profile,
/// so users who already signed into `codex` or `claude` on their Mac do not have to sign in again.
/// The rest of the host HOME stays inaccessible inside Seatbelt.
enum HostAuth {
    /// Set once the user (or macOS) refuses Keychain access, so a run of the app asks only once.
    /// The lock also keeps concurrent launches from raising two prompts.
    private static let keychainRefused = Locked(false)
    /// A sandbox login this close to expiring is replaced by a fresher one from the host.
    private static let renewalMargin: TimeInterval = 10 * 60

    /// Copies `~/.codex/auth.json` into `<profile>/.codex/auth.json` when missing or newer on the host.
    static func syncCodex(profile: String, hostDirectory: String? = nil) {
        guard let home = hostDirectory ?? hostHome else { return }
        let source = joinPath(home, ".codex/auth.json")
        let destination = joinPath(profile, ".codex/auth.json")
        guard unlinked([destination], below: profile) else { return }
        copyIfNewer(from: source, to: destination)
    }

    /// Syncs Claude Code credentials into `<profile>/.claude/.credentials.json` (and minimal account/onboarding
    /// metadata into `.claude.json`). Inside Seatbelt, macOS Keychain is denied, so Claude Code reads
    /// `$CLAUDE_CONFIG_DIR/.credentials.json` directly.
    ///
    /// The host's access token lasts hours and the host CLI renews it, so the Keychain is read again
    /// whenever the sandbox copy is about to expire. It is only replaced by a login that lasts longer.
    static func syncClaude(
        profile: String, hostDirectory: String? = nil, allowKeychain: Bool = true, now: Date = Date(),
        keychain: () -> Data? = readClaudeKeychainCredentials
    ) {
        guard let home = hostDirectory ?? hostHome else { return }
        let claudeDir = joinPath(profile, ".claude")
        let credentialsDest = joinPath(claudeDir, ".credentials.json")
        let hostCredentialsFile = joinPath(home, ".claude/.credentials.json")
        let metadataDest = joinPath(claudeDir, ".claude.json")
        guard unlinked([credentialsDest, metadataDest], below: profile) else { return }

        if isFile(hostCredentialsFile) {
            copyIfNewer(from: hostCredentialsFile, to: credentialsDest)
        } else if allowKeychain {
            let current = try? Data(contentsOf: URL(filePath: credentialsDest))
            let expiry = current.flatMap(claudeExpiry)
            let stale = current == nil || expiry.map { $0 <= now.addingTimeInterval(renewalMargin) } == true
            if stale, let host = keychain(), current == nil || (claudeExpiry(host) ?? .distantPast) > (expiry ?? .distantPast) {
                writeSecretFile(host, to: credentialsDest)
            }
        }

        if isFile(credentialsDest) {
            syncClaudeOnboarding(from: joinPath(home, ".claude.json"), to: metadataDest)
        }
    }

    private static func unlinked(_ paths: [String], below profile: String) -> Bool {
        do {
            for path in paths { try refuseLinkedPath(path, below: profile) }
            return true
        } catch {
            Log.warning("Not syncing host credentials: \(error.userMessage)")
            return false
        }
    }

    private static func claudeExpiry(_ credentials: Data) -> Date? {
        guard let value = try? JSONValue.parse(credentials), let milliseconds = value["claudeAiOauth"]["expiresAt"].int else { return nil }
        return Date(timeIntervalSince1970: Double(milliseconds) / 1000)
    }

    static func copyIfNewer(from source: String, to destination: String) {
        guard isFile(source) else { return }
        let fm = FileManager.default
        if isFile(destination),
            let srcDate = (try? fm.attributesOfItem(atPath: source))?[.modificationDate] as? Date,
            let dstDate = (try? fm.attributesOfItem(atPath: destination))?[.modificationDate] as? Date,
            srcDate <= dstDate
        {
            return
        }
        guard let data = try? Data(contentsOf: URL(filePath: source)), !data.isEmpty else { return }
        writeSecretFile(data, to: destination)
    }

    private static func writeSecretFile(_ data: Data, to path: String) {
        guard let parent = parentPath(path) else { return }
        try? FileManager.default.createDirectory(atPath: parent, withIntermediateDirectories: true)
        do {
            try data.write(to: URL(filePath: path), options: [.atomic])
            chmod(path, 0o600)
        } catch {
            Log.warning("Could not sync host credentials to \(path): \(error.userMessage)")
        }
    }

    private static func readClaudeKeychainCredentials() -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "Claude Code-credentials",
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = keychainRefused.withLock { refused -> OSStatus in
            if refused { return errSecUserCanceled }
            let status = SecItemCopyMatching(query as CFDictionary, &item)
            refused = status != errSecSuccess && status != errSecItemNotFound
            return status
        }
        guard status == errSecSuccess, let data = item as? Data, !data.isEmpty else { return nil }
        guard (try? JSONValue.parse(data)) != nil else { return nil }
        return data
    }

    /// Merges only `hasCompletedOnboarding` and `oauthAccount` (never host project history or MCP configs).
    static func syncClaudeOnboarding(from hostFile: String, to destination: String) {
        var target = (try? Data(contentsOf: URL(filePath: destination))).flatMap { try? JSONValue.parse($0) }?.object ?? [:]
        var changed = false
        if target["hasCompletedOnboarding"] != true {
            target["hasCompletedOnboarding"] = .bool(true)
            changed = true
        }
        if target["oauthAccount"] == nil, isFile(hostFile),
            let host = (try? Data(contentsOf: URL(filePath: hostFile))).flatMap({ try? JSONValue.parse($0) }),
            host["oauthAccount"].exists
        {
            target["oauthAccount"] = host["oauthAccount"]
            changed = true
        }
        if changed {
            writeSecretFile(JSONValue.object(target).data(pretty: true), to: destination)
        }
    }
}
