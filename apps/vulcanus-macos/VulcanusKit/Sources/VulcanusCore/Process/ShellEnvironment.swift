import Foundation

/// The user's login-shell PATH, resolved once. A GUI app launched from the Dock gets a minimal
/// PATH, so the CLIs people installed (Homebrew, npm, mise, …) would otherwise not be found.
public actor ShellEnvironment {
    private let resources: URL?
    private var resolved: String?
    private var resolving: Task<String, Never>?

    public init(resources: URL?) {
        self.resources = resources
    }

    /// An environment with a fixed PATH instead of the login shell's (tests, headless use).
    public init(resources: URL?, path: String) {
        self.resources = resources
        resolved = path
    }

    /// The bundled `uv`, used inside the sandbox.
    public nonisolated var bundledUV: URL? { bundled("uv") }

    /// The app's pinned runtimes (`uv`, `bun`) in its resources, when this build carries them.
    public nonisolated func bundled(_ bin: String) -> URL? {
        guard let bundled = resources?.appending(path: "sandbox-runtime/\(bin)"),
            FileManager.default.isExecutableFile(atPath: bundled.path)
        else { return nil }
        return bundled
    }

    public func path() async -> String {
        if let resolved { return resolved }
        if let resolving { return await resolving.value }
        let task = Task { await Self.loginPath() }
        resolving = task
        let path = await task.value
        resolved = path
        return path
    }

    /// Finds `bin`; `uv` prefers the bundled copy (the sandbox's runtime manager).
    public func which(_ bin: String) async -> URL? {
        if bin == "uv", let bundled = bundledUV { return bundled }
        return await whichHost(bin)
    }

    /// Resolves on the login PATH first. Host-run capabilities need a real `uv` that can sync
    /// their project (and its extras); the bundled one is the fallback for packaged installs.
    public func whichHost(_ bin: String) async -> URL? {
        if let found = Self.which(bin, in: await path()) { return found }
        return bin == "uv" || bin == "bun" ? bundled(bin) : nil
    }

    public func require(_ bin: String) async throws -> URL {
        guard let found = await which(bin) else { throw VulcanusError("`\(bin)` was not found on PATH") }
        return found
    }

    /// A command for `executable` with the login PATH.
    public func command(_ executable: String, _ arguments: [String] = []) async -> Command {
        var command = Command(executable, arguments)
        command.environment["PATH"] = await path()
        return command
    }

    public func command(_ executable: URL, _ arguments: [String] = []) async -> Command {
        await command(executable.path, arguments)
    }

    // MARK: - Resolution

    nonisolated static func which(_ bin: String, in path: String) -> URL? {
        if bin.contains("/") {
            return FileManager.default.isExecutableFile(atPath: bin) ? URL(filePath: bin) : nil
        }
        for directory in path.split(separator: ":") where !directory.isEmpty {
            let candidate = URL(filePath: String(directory)).appending(path: bin)
            var isDirectory: ObjCBool = false
            if FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDirectory), !isDirectory.boolValue,
                FileManager.default.isExecutableFile(atPath: candidate.path)
            {
                return candidate
            }
        }
        return nil
    }

    static func loginPath() async -> String {
        let fallback = ProcessInfo.processInfo.environment["PATH"] ?? ""
        let shell = ProcessInfo.processInfo.environment["SHELL"].flatMap { $0.isEmpty ? nil : $0 } ?? "/bin/sh"
        let command = Command(
            shell, ["-ilc", #"printf "__VPATH__%s__VEND__" "$PATH""#],
            currentDirectory: FileManager.default.homeDirectoryForCurrentUser.path)
        // Generous: a slow profile (nvm, conda, …) must not make every harness look uninstalled.
        guard let result = try? await capture(command, timeout: 15),
            let start = result.stdout.range(of: "__VPATH__"),
            let end = result.stdout.range(of: "__VEND__", range: start.upperBound..<result.stdout.endIndex)
        else {
            return await resolveVersionManagerShims(fallback)
        }
        let path = String(result.stdout[start.upperBound..<end.lowerBound])
        if path.isEmpty { return await resolveVersionManagerShims(fallback) }
        var parts: [String] = []
        for part in (path.split(separator: ":") + fallback.split(separator: ":")).map(String.init) where !part.isEmpty {
            if !parts.contains(part) { parts.append(part) }
        }
        return await resolveVersionManagerShims(parts.joined(separator: ":"))
    }

    /// Resolves mise dispatch shims while the host's tool-manager configuration is available;
    /// the sandboxed harness never needs that configuration or the host HOME.
    static func resolveVersionManagerShims(_ path: String) async -> String {
        var directories: [String] = []
        for bin in ["claude", "codex", "opencode", "node", "bun", "uv"] {
            guard let shim = which(bin, in: path) else { continue }
            let manager = shim.resolvingSymlinksInPath()
            guard manager.lastPathComponent == "mise" else { continue }
            var command = Command(manager.path, ["which", bin], currentDirectory: FileManager.default.homeDirectoryForCurrentUser.path)
            command.environment["PATH"] = path
            guard let result = try? await capture(command, timeout: 5, limit: 16 * 1024), result.code == 0 else { continue }
            let program = result.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
            guard program.hasPrefix("/"), FileManager.default.isExecutableFile(atPath: program) else { continue }
            let directory = URL(filePath: program).deletingLastPathComponent().path
            if !directories.contains(directory) { directories.append(directory) }
        }
        for directory in path.split(separator: ":").map(String.init) where !directory.isEmpty {
            if !directories.contains(directory) { directories.append(directory) }
        }
        return directories.joined(separator: ":")
    }
}
