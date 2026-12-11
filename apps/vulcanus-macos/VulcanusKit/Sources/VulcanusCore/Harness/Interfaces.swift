import Foundation

/// Native confinement of harness processes (Seatbelt on macOS).
public protocol HarnessSandbox: Sendable {
    /// Whether harnesses run confined. Offline `uv run --no-sync`, host-mode capabilities and
    /// private sessions all key off this flag.
    var enforced: Bool { get }
    /// Whether the host's CLI logins are shared with sandboxed harnesses.
    var syncsHostCredentials: Bool { get }
    /// Prefix of the session fingerprint; a session started outside this sandbox is never resumed in it.
    var fingerprint: String { get }
    /// Appended to a new session's first prompt; empty without a sandbox runtime.
    var agentNotice: String { get }
    /// Where private MCP router configs are written (readable inside the sandbox).
    func configDirectory() throws -> URL
    /// Where skill snapshots are created (readable inside the sandbox).
    func skillsDirectory() throws -> URL
    func status(path: String) async -> SandboxStatus
    /// Provisions the private Python runtime; cancelled with the calling task.
    func prepare(path: String) async throws -> SandboxStatus
    /// Wraps `command` so it runs confined to `workspace`, with `readOnly` paths and `skills` readable.
    func wrap(_ command: Command, harness: String, workspace: String?, readOnly: [String], skills: URL?) async throws -> Command
    /// Clears old files from the harness profiles' private temporary folders. Only called while no
    /// run is active.
    func pruneTemporaryFiles()
}

extension HarnessSandbox {
    public func pruneTemporaryFiles() {}
}

/// No confinement: commands run as given. Used where Seatbelt is unavailable, and in tests.
public struct UnconfinedSandbox: HarnessSandbox {
    let data: URL

    public init(data: URL) {
        self.data = data
    }

    public var enforced: Bool { false }
    public var syncsHostCredentials: Bool { false }
    public var fingerprint: String { "unconfined" }
    public var agentNotice: String { "" }
    public func configDirectory() throws -> URL { data.appending(path: "sandbox/configs") }
    public func skillsDirectory() throws -> URL { data.appending(path: "sandbox/skills") }

    public func status(path: String) async -> SandboxStatus {
        SandboxStatus(supported: false, ready: false, reason: "Commands on this system are not sandboxed.")
    }

    public func prepare(path: String) async throws -> SandboxStatus { await status(path: path) }

    public func wrap(_ command: Command, harness: String, workspace: String?, readOnly: [String], skills: URL?) async throws -> Command {
        command
    }
}

/// The real host command a capability id stands for.
public struct HostLaunch: Sendable, Hashable {
    public var command: String
    public var args: [String]
    public var cwd: String?
    /// Added to the host environment (values from Settings, such as an API key).
    public var env: [String: String]
    /// Keep the process between turns (MCP servers that are cheap to keep and slow to start: the
    /// router and memory). Never for CLIs.
    public var warm: Bool

    public init(command: String, args: [String], cwd: String?, env: [String: String] = [:], warm: Bool = false) {
        self.command = command
        self.args = args
        self.cwd = cwd
        self.env = env
        self.warm = warm
    }
}

/// Runs capabilities on the host for sandboxed harnesses, reached through the bridge command.
public protocol HostSupervising: Sendable {
    /// The command sandboxed harnesses start in place of a capability.
    var bridge: BridgeCommand? { get }
    /// Socket folder that must be reachable from inside the sandbox.
    var socketDirectory: String? { get }
    func register(_ id: String, _ launch: HostLaunch)
    /// Runs a registered capability once with extra arguments and returns its stdout.
    func runOnce(_ id: String, extra: [String], timeout: Double) async throws -> String
    /// Brings the bridge back if it stopped listening or its socket was removed.
    func ensureListening()
}

extension HostSupervising {
    public func ensureListening() {}
}

/// A complete immutable view of enabled skills, kept until the harness that uses it exits.
public final class SkillSnapshot: Sendable {
    public let directory: URL
    public let fingerprint: String
    /// (name, description) for the prompt-based catalog.
    public let entries: [(name: String, description: String)]
    private let removeOnRelease: Bool

    public init(directory: URL, fingerprint: String, entries: [(name: String, description: String)], removeOnRelease: Bool = true) {
        self.directory = directory
        self.fingerprint = fingerprint
        self.entries = entries
        self.removeOnRelease = removeOnRelease
    }

    deinit {
        if removeOnRelease { try? FileManager.default.removeItem(at: directory) }
    }

    /// The catalog appended to prompts (macOS has no mount namespace to install skills into).
    public var notice: String {
        let catalog = entries.map { entry -> JSONValue in
            [
                "name": .string(entry.name), "description": .string(entry.description),
                "path": .string(directory.appending(path: entry.name).appending(path: "SKILL.md").path),
            ]
        }
        return
            "\n\n[Skills available through Vulcanus for this run] Select relevant skills automatically from this catalog. Before using a skill, read its SKILL.md; resolve bundled scripts, references and assets relative to that file. Load only relevant files. This catalog replaces the previous Vulcanus skill catalog; use only listed Vulcanus skills. Catalog: \(JSONValue.array(catalog).jsonString)"
    }
}

/// App-owned skills.
public protocol SkillLibrary: Sendable {
    func list(settings: AppSettings) throws -> SkillCatalog
    func read(_ id: String, settings: AppSettings) throws -> SkillDetail
    func create(_ skill: NewSkill) throws -> String
    func importFolder(_ source: URL) throws -> String
    /// Snapshots the enabled skills under `parent`.
    func snapshot(in parent: URL, settings: AppSettings) throws -> SkillSnapshot
}
