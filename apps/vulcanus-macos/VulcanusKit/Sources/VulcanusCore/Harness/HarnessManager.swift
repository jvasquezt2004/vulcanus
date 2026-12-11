import CryptoKit
import Darwin
import Foundation

/// Owns the native CLI processes, account-reported model catalogs, persisted sessions and runs.
/// Ported from `harness.rs`. The UI supplies requests and receives normalized `ChatEvent`s.
public final class HarnessManager: Sendable {
    public let store: ChatStore
    public let settings: SettingsStore
    public let paths: AppPaths
    public let environment: ShellEnvironment
    public let sandbox: any HarnessSandbox
    public let skills: any SkillLibrary
    public let supervisor: (any HostSupervising)?
    let capabilityFinder: Capabilities

    private let runs = Locked<[String: Task<Void, Never>]>([:])
    private let preparing = Locked<Task<SandboxStatus, Error>?>(nil)
    private let models = ModelCache()
    private let codex = CodexServers()
    private let claudeFlags = Once<ClaudeFlags>()
    let openCodeLoginSharing = SerialOperations()

    public init(
        store: ChatStore, settings: SettingsStore, paths: AppPaths, environment: ShellEnvironment, sandbox: any HarnessSandbox,
        skills: any SkillLibrary, supervisor: (any HostSupervising)?
    ) {
        self.store = store
        self.settings = settings
        self.paths = paths
        self.environment = environment
        self.sandbox = sandbox
        self.skills = skills
        self.supervisor = supervisor
        capabilityFinder = Capabilities(environment: environment, paths: paths, enforced: sandbox.enforced)
        pruneTemporaryFilesWhenIdle()
    }

    /// Clears old temporary files from the sandbox profiles when no run is active (at launch and
    /// after each turn), off the caller's path.
    private func pruneTemporaryFilesWhenIdle() {
        guard runs.withLock({ $0.isEmpty }) else { return }
        let sandbox = self.sandbox
        Task.detached(priority: .background) { sandbox.pruneTemporaryFiles() }
    }

    private var bridge: BridgeCommand? { supervisor?.bridge }

    // MARK: - Sandbox runtime

    public func sandboxStatus() async -> SandboxStatus {
        // Do not probe a half-built runtime; the answer is simply "in progress".
        if sandbox.enforced && preparing.withLock({ $0 != nil }) {
            return SandboxStatus(supported: true, ready: false, preparing: true, reason: "Preparing the private Python runtime…")
        }
        return await sandbox.status(path: await environment.path())
    }

    /// Explicitly provisions the sandbox runtime; may download packages.
    public func prepareSandbox() async throws -> SandboxStatus {
        if runs.withLock({ !$0.isEmpty }) { throw VulcanusError("Stop running turns before preparing the sandbox.") }
        return try await runPreparation(replaceServers: true)
    }

    /// Starts preparing at launch. An already-prepared runtime is only re-verified; failures stay
    /// visible through `sandboxStatus` and are not retried automatically.
    public func autoprepareSandbox() {
        guard sandbox.enforced else { return }
        Task {
            do { _ = try await runPreparation(replaceServers: false) } catch { Log.warning("Sandbox preparation at startup: \(error.userMessage)") }
        }
    }

    /// Returns whether a preparation was running.
    @discardableResult
    public func cancelSandboxPrepare() -> Bool {
        guard let task = preparing.withLock({ $0 }) else { return false }
        task.cancel()
        return true
    }

    /// `replaceServers`: stop persistent harness servers that may hold the runtime being replaced.
    /// Startup preparation has none yet, and must not disturb the first model discovery.
    private func runPreparation(replaceServers: Bool) async throws -> SandboxStatus {
        let task = Task<SandboxStatus, Error> { [self] in
            if replaceServers {
                await codex.shutdownAll()
                await models.clear()
            }
            defer { Task { await models.clear() } }
            return try await sandbox.prepare(path: await environment.path())
        }
        let claimed = preparing.withLock { slot -> Bool in
            if slot != nil { return false }
            slot = task
            return true
        }
        guard claimed else {
            task.cancel()
            throw VulcanusError("Sandbox preparation is already running.")
        }
        defer { preparing.withLock { $0 = nil } }
        let status = try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
        // Discovery during preparation may have cached results from the old runtime.
        await models.clear()
        return status
    }

    // MARK: - Confinement

    func workingFolder() throws -> String? {
        guard let cwd = try settings.load().cwd else { return nil }
        do { return try canonicalPath(cwd) } catch { throw VulcanusError("Working folder unavailable: \(error.userMessage)") }
    }

    func capabilities(cwd: String?) async throws -> [CapabilityServer] {
        let servers = await capabilityFinder.discover(cwd: cwd, settings: try settings.load(), bridge: bridge)
        if let supervisor, let cwd {
            for server in servers {
                if let launch = server.hostLaunch {
                    supervisor.register(server.manifest.id, HostLaunch(command: launch.command, args: launch.args, cwd: cwd, env: launch.env, warm: server.manifest.id == "memory"))
                }
            }
        }
        return servers
    }

    private func runtimePaths(cwd: String?) async throws -> [String] {
        let servers = try await capabilities(cwd: cwd)
        var paths = Capabilities.runtimePaths(servers.filter(\.enabled).compactMap(\.launch))
        if let routing = try? await capabilityFinder.routing(servers: servers, cwd: cwd ?? "", bridge: bridge) {
            paths += routing.runtimePaths
        }
        // The bridge executable comes with the launches; its socket folder must also be reachable.
        if let socket = supervisor?.socketDirectory { paths.append(socket) }
        return Array(Set(paths)).sorted()
    }

    private func confine(_ command: Command, harness: String, cwd: String?) async throws -> Command {
        try await sandbox.wrap(command, harness: harness, workspace: cwd, readOnly: try await runtimePaths(cwd: cwd), skills: nil)
    }

    // MARK: - Discovery

    public func listHarnesses() async -> [HarnessInfo] {
        async let claude = detect(.claude)
        async let codex = detect(.codex)
        async let opencode = detect(.opencode)
        return await [claude, codex, opencode]
    }

    private func detect(_ id: HarnessID) async -> HarnessInfo {
        guard let bin = await environment.which(id.rawValue) else {
            return HarnessInfo(id: id, name: id.displayName, installed: false, error: "`\(id.rawValue)` was not found on PATH")
        }
        var info = HarnessInfo(id: id, name: id.displayName, installed: true)
        do {
            let command = try await confine(await environment.command(bin, ["--version"]), harness: id.rawValue, cwd: try workingFolder())
            if let result = try? await capture(command, timeout: 10), let version = parseVersion(result.stdout) {
                info.version = version
            }
        } catch {
            info.error = error.userMessage
        }
        return info
    }

    /// Asks the harness itself for its models; cached for five minutes unless `refresh`.
    public func listModels(_ harness: HarnessID, refresh: Bool = false) async throws -> ModelCatalog {
        let models = try await self.models.get(harness, refresh: refresh) { [self] in
            switch harness {
            case .claude: try await claudeModels()
            case .codex: try await codexModels()
            case .opencode: try await openCodeModels()
            }
        }
        return ModelCatalog(harness: harness, models: models)
    }

    public func listCapabilities() async throws -> [Capability] {
        try await capabilities(cwd: nil).map(\.capability)
    }

    /// Whether all enabled discovered capabilities can be launched.
    public func mcpStatus() async throws -> MCPStatus {
        let servers = try await capabilities(cwd: nil)
        var missing = servers.filter { $0.enabled && $0.launch == nil }.map { "\($0.manifest.name): \($0.reason ?? "not found")" }
        do {
            _ = try await capabilityFinder.routing(servers: servers, cwd: "", bridge: bridge)
        } catch {
            missing.append("Router: \(error.userMessage)")
        }
        return missing.isEmpty ? MCPStatus(available: true) : MCPStatus(available: false, reason: "Unavailable: \(missing.joined(separator: "; "))")
    }

    // MARK: - Skills

    public func listSkills() throws -> SkillCatalog { try skills.list(settings: try settings.load()) }
    public func readSkill(_ id: String) throws -> SkillDetail { try skills.read(id, settings: try settings.load()) }
    public func createSkill(_ skill: NewSkill) throws -> String { try skills.create(skill) }
    public func importSkill(from folder: URL) throws -> String { try skills.importFolder(folder) }

    // MARK: - Runs

    /// Starts a turn. Events arrive through `emit`, always ending in exactly one `.finish` or `.error`.
    public func startRun(_ request: RunRequest, emit: @escaping @Sendable (ChatEvent) -> Void) throws {
        if request.runID.isEmpty { throw VulcanusError("Run id must not be empty") }
        try runs.withLock { runs in
            if runs[request.runID] != nil { throw VulcanusError("Run already active: \(request.runID)") }
            runs[request.runID] = Task { [self] in await execute(request, emit: emit) }
        }
    }

    public func cancelRun(_ runID: String) {
        runs.withLock { $0[runID] }?.cancel()
    }

    public var hasActiveRuns: Bool { runs.withLock { !$0.isEmpty } }

    /// Stops every run and persistent server; called when the app quits.
    public func dispose() {
        runs.withLock { $0.values.forEach { $0.cancel() } }
        preparing.withLock { $0?.cancel() }
        codex.killAll()
    }

    private func execute(_ original: RunRequest, emit: @escaping @Sendable (ChatEvent) -> Void) async {
        var request = original
        let sink = EventSink(store: store, chatID: request.chatID, emit: emit)
        var started = false
        var failure: Error?
        do {
            let cwd: String
            do { cwd = try canonicalPath(request.cwd) } catch { throw VulcanusError("Working folder unavailable: \(error.userMessage)") }
            var isDirectory: ObjCBool = false
            guard FileManager.default.fileExists(atPath: cwd, isDirectory: &isDirectory), isDirectory.boolValue else {
                throw VulcanusError("Working folder is not a directory: \(cwd)")
            }
            request.cwd = cwd
            if !Task.isCancelled {
                var session = try store.beginTurn(request)
                started = true
                try await prepareAndRun(&request, session: &session, sink: sink)
            }
        } catch {
            failure = error
        }
        let cancelled = Task.isCancelled
        var terminal = sink.terminal(failure: failure, cancelled: cancelled)
        if started {
            let outcome: ChatStore.Outcome
            var message: String?
            if cancelled {
                outcome = .cancelled
            } else if case .error(let text) = terminal {
                outcome = .error
                message = text
            } else {
                outcome = .finished
            }
            do { try store.endTurn(request.runID, outcome: outcome, failure: message) } catch { terminal = .error(message: error.userMessage) }
        }
        // Remove the handle before delivering the terminal event, allowing an immediate next turn.
        _ = runs.withLock { $0.removeValue(forKey: request.runID) }
        emit(terminal)
        pruneTemporaryFilesWhenIdle()
    }

    private func prepareAndRun(_ request: inout RunRequest, session: inout ChatStore.Session, sink: EventSink) async throws {
        let cwd = request.cwd
        let chat = request.chatID
        // A run never starts without its capabilities: bring the bridge back if anything took it down.
        supervisor?.ensureListening()
        let servers = try await capabilities(cwd: cwd)
        if Task.isCancelled { return }
        let routing = try await capabilityFinder.routing(servers: servers, cwd: cwd, bridge: bridge)
        if let supervisor, let launch = routing.routerHost {
            supervisor.register("vulcanus-router", HostLaunch(command: launch.command, args: launch.args, cwd: cwd, env: launch.env, warm: true))
        }
        var paths = routing.runtimePaths
        paths += Capabilities.runtimePaths(servers.filter { $0.manifest.kind == .cli && $0.enabled }.compactMap(\.launch))
        paths = Array(Set(paths)).sorted()
        let cliNotice = Capabilities.cliNotice(servers)
        // The bridge socket is per app process (`bridge-<pid>.sock`): a relaunch changes every
        // argv without changing what the agent can do, so fingerprints leave it out. The exact
        // notice is hashed separately to tell when a resumed session holds stale prefixes.
        let stable = { (text: String) in Self.withoutSocket(text, socket: self.bridge?.socket) }
        let cliHash = sha256(stable(cliNotice))
        let cliExactHash = sha256(cliNotice)
        let snapshot = try skills.snapshot(in: try sandbox.skillsDirectory(), settings: try settings.load())
        var fingerprint = sandbox.enforced ? "\(sandbox.fingerprint):\(stable(routing.fingerprint))" : stable(routing.fingerprint)
        let harness = request.harness

        func resetSession(_ message: String) throws {
            session = ChatStore.Session()
            try self.store.update(sessionID: nil, chat: chat)
            sink.event(.warning(message: message))
        }
        let stored = session.mcpFingerprint ?? ""
        if session.sessionID?.isEmpty == false, cliFingerprint(stored) != cliHash {
            try resetSession("Available CLI capabilities changed; starting a new harness session. Previous messages remain visible in this chat.")
        }
        if session.sessionID?.isEmpty == false, let previous = skillFingerprint(stored), previous != snapshot.fingerprint {
            try resetSession("Available skills changed; starting a new harness session. Previous messages remain visible in this chat.")
        }
        let resumedWithStalePrefixes = session.sessionID?.isEmpty == false && !cliNotice.isEmpty && cliExactFingerprint(stored) != cliExactHash
        fingerprint = "\(fingerprint):cli-exact-v1:\(cliExactHash):cli-v1:\(cliHash):skills-v1:\(snapshot.fingerprint)"
        if sandbox.enforced, session.sessionID?.isEmpty == false, !stored.hasPrefix("\(sandbox.fingerprint):") {
            try resetSession("Starting a private sandbox session; the previous host session is not imported.")
        }
        if harness == .codex, session.sessionID?.isEmpty == false, withoutExactCLI(stored) != withoutExactCLI(fingerprint) {
            try resetSession("MCP capabilities or skills changed; starting a new Codex session.")
        }
        try store.update(mcpFingerprint: fingerprint, chat: chat)

        if session.sessionID?.isEmpty != false {
            var prompt = request.prompt
            if routing.hasRouter { prompt += toolFirstNotice }
            prompt += cliNotice
            prompt += sandbox.agentNotice
            for server in servers where server.manifest.kind == .mcp && server.manifest.startupContext == true && server.enabled {
                if Task.isCancelled { break }
                let warning = "\(server.manifest.name) startup context could not be retrieved; continuing without it."
                if let supervisor, let real = server.hostLaunch {
                    do {
                        let context = try await supervisor.runOnce(server.manifest.id, extra: real.args + ["--startup-context"], timeout: 5)
                        if !context.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { prompt += Capabilities.untrustedContext(context) }
                    } catch {
                        sink.event(.warning(message: warning))
                    }
                    continue
                }
                guard let launch = server.launch else {
                    sink.event(.warning(message: "\(server.manifest.name) startup context is unavailable; continuing without it."))
                    continue
                }
                var command = await environment.command(launch.command, launch.args + ["--startup-context"])
                command.currentDirectory = cwd
                let confined = try await sandbox.wrap(command, harness: harness.rawValue, workspace: cwd, readOnly: paths, skills: nil)
                do {
                    let context = try await Capabilities.startupContext(confined)
                    if !context.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { prompt += Capabilities.untrustedContext(context) }
                } catch {
                    if Task.isCancelled { break }
                    sink.event(.warning(message: warning))
                }
            }
            request.prompt = prompt
        } else if resumedWithStalePrefixes {
            // Same capabilities, new invocation prefixes (the app restarted): the resumed agent
            // must stop using the ones from its first prompt.
            request.prompt += Capabilities.cliUpdateNotice(servers)
        }
        if Task.isCancelled { return }
        // macOS has no mount namespace, so enabled skills are listed in every prompt.
        request.prompt += snapshot.notice
        let sessionID = session.sessionID.flatMap { $0.isEmpty ? nil : $0 }
        switch harness {
        case .claude:
            let prepared = try routing.prepare(configDirectory: try sandbox.configDirectory())
            try await keepingAlive(prepared.routerConfig) {
                try await runClaude(request, session: sessionID, mcp: prepared.selection, paths: paths, skills: snapshot, sink: sink)
            }
        case .codex:
            try await runCodex(request, session: sessionID, routing: routing, paths: paths, skills: snapshot, sink: sink)
        case .opencode:
            let prepared = try routing.prepare(configDirectory: try sandbox.configDirectory())
            try await keepingAlive(prepared.routerConfig) {
                try await runOpenCode(request, session: sessionID, mcp: prepared.selection, paths: paths, skills: snapshot, sink: sink)
            }
        }
    }

    // MARK: Claude Code

    struct ClaudeFlags: Sendable {
        var partial: Bool
        var thinking: Bool
    }

    private func claudeModels() async throws -> [ModelInfo] {
        let bin = try await environment.require("claude")
        let command = try await confine(
            await environment.command(bin, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]),
            harness: "claude", cwd: try workingFolder())
        let child = try ChildProcess(command, stdin: .pipe, stdout: .pipe, stderr: .null)
        defer { child.killGroup() }
        let request = #"{"type":"control_request","request_id":"models","request":{"subtype":"initialize"}}"# + "\n"
        try child.stdin!.write(contentsOf: Data(request.utf8))
        let stdout = child.stdout!
        let result = await Result {
            try await withDeadline(25, message: "Claude Code model discovery timed out") {
                try await withTaskCancellationHandler {
                    for await event in jsonLines(stdout) {
                        guard event["type"] == "control_response" else { continue }
                        let response = event["response"]
                        if response["subtype"] == "error" {
                            throw VulcanusError(response.optional("error") ?? "Claude Code rejected initialize")
                        }
                        let models = VulcanusCore.claudeModels(response["response"]["models"])
                        if models.isEmpty { throw VulcanusError("Claude Code reported no models") }
                        return models
                    }
                    throw VulcanusError("Claude Code exited before reporting its models")
                } onCancel: {
                    child.killGroup()
                }
            }
        }
        await child.cleanup()
        return try result.get()
    }

    private func claudeFlags() async throws -> ClaudeFlags {
        try await claudeFlags.get { [self] in
            let bin = try await environment.require("claude")
            let cwd = try workingFolder()
            let help = try await confine(await environment.command(bin, ["-p", "--help"]), harness: "claude", cwd: cwd)
            let thinking = try await confine(
                await environment.command(bin, ["-p", "--thinking-display", "__probe__", "x"]), harness: "claude", cwd: cwd)
            async let helpResult = try? capture(help, timeout: 10)
            async let probeResult = try? capture(thinking, timeout: 10)
            let (helpOut, probeOut) = await (helpResult, probeResult)
            try Task.checkCancellation()
            let probe = ((probeOut?.stdout ?? "") + (probeOut?.stderr ?? "")).lowercased()
            return ClaudeFlags(
                partial: helpOut?.stdout.contains("--include-partial-messages") ?? false,
                thinking: !probe.contains("unknown option") && ["summarized", "display", "invalid"].contains { probe.contains($0) })
        }
    }

    private func runClaude(
        _ request: RunRequest, session: String?, mcp: MCPSelection, paths: [String], skills: SkillSnapshot, sink: EventSink
    ) async throws {
        let flags = try await claudeFlags()
        let bin = try await environment.require("claude")
        var command = await environment.command(bin, [
            "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--permission-mode", "bypassPermissions",
            "--strict-mcp-config", "--mcp-config", mcp.claude.jsonString,
        ])
        command.currentDirectory = request.cwd
        if flags.partial { command.arguments.append("--include-partial-messages") }
        if flags.thinking { command.arguments += ["--thinking-display", "summarized"] }
        if let model = request.model, !model.isEmpty, model != "default" { command.arguments += ["--model", model] }
        if let effort = request.effort, !effort.isEmpty { command.arguments += ["--effort", effort] }
        if let session { command.arguments += ["--resume", session] }
        let input: JSONValue = ["type": "user", "message": ["role": "user", "content": [["type": "text", "text": .string(request.prompt)]]]]
        let confined = try await sandbox.wrap(command, harness: "claude", workspace: request.cwd, readOnly: paths, skills: skills.directory)
        let mapper = Locked(ClaudeMapper())
        try await keepingAlive(skills) {
            try await stream(
                confined, input: input.jsonString + "\n", map: { line in mapper.withLock { $0.map(line) } }, emit: { sink.event($0) })
        }
    }

    // MARK: OpenCode

    private func openCodeModels() async throws -> [ModelInfo] {
        let bin = try await environment.require("opencode")
        let cwd = try workingFolder()
        _ = await shareOpenCodeLogins(bin: bin)
        // OpenCode v2.4+ boots its standalone server before providers finish loading asynchronously,
        // so `opencode api --standalone model.list` can return an empty list before `model.updated` fires.
        // Start a short-lived private server with an ephemeral password and poll `/api/model` briefly.
        if let models = try? await openCodeModelsViaServer(bin: bin, cwd: cwd), !models.isEmpty {
            return models
        }
        // Fallback for older OpenCode versions: query the standalone CLI API directly.
        let api = ["api", "--standalone"]
        let list = try await confine(await environment.command(bin, api + ["model.list"]), harness: "opencode", cwd: cwd)
        let defaultModel = try await confine(await environment.command(bin, api + ["model.default"]), harness: "opencode", cwd: cwd)
        async let listResult = capture(list, timeout: 30)
        async let defaultResult = try? capture(defaultModel, timeout: 15)
        let listed = try await listResult
        let fallback = await defaultResult
        var preferred: String?
        if let fallback, fallback.code == 0, let value = try? JSONValue.parse(fallback.stdout),
            let provider = value["data"]["providerID"].string, let model = value["data"]["modelID"].string
        {
            preferred = "\(provider)/\(model)"
        }
        if listed.code == 0 {
            let models = VulcanusCore.openCodeModels((try? JSONValue.parse(listed.stdout)) ?? .null, default: preferred)
            if !models.isEmpty { return models }
        }
        // Final fallback: `opencode models --standalone` waits for provider boot and prints `provider/model` lines.
        let plain = try await confine(await environment.command(bin, ["models", "--standalone"]), harness: "opencode", cwd: cwd)
        let plainOut = try await capture(plain, timeout: 30)
        if plainOut.code == 0 {
            let models = VulcanusCore.openCodeModels(lines: plainOut.stdout, default: preferred)
            if !models.isEmpty { return models }
        }
        if listed.code != 0 {
            let detail = listed.stderr.trimmingCharacters(in: .whitespacesAndNewlines)
            throw VulcanusError(detail.isEmpty ? "`opencode api model.list` failed" : detail)
        }
        throw VulcanusError("OpenCode has no enabled models. Connect a provider with `opencode auth`.")
    }

    private func openCodeModelsViaServer(bin: URL, cwd: String?) async throws -> [ModelInfo] {
        try await OpenCodeServer.with(
            bin: bin, environment: environment, directory: nil, timeout: 25,
            prepare: { try await confine($0, harness: "opencode", cwd: cwd) }
        ) { server in
            func fetch(_ path: String) async throws -> JSONValue {
                let (status, body) = try await server.send("GET", path)
                guard (200..<300).contains(status) else { throw VulcanusError("OpenCode API returned an error for \(path)") }
                return body
            }
            // Providers arrive in steps (signed-in cloud ones before configured local ones), so
            // wait until the list has stopped changing, not just until it has something.
            var payload: JSONValue = .null
            var unchanged = 0
            for _ in 0..<40 where unchanged < 4 {
                if let fetched = try? await fetch("/api/model"), !fetched["data"].items.isEmpty {
                    unchanged = fetched["data"].items.count == payload["data"].items.count ? unchanged + 1 : 0
                    payload = fetched
                }
                try await Task.sleep(for: .milliseconds(150))
            }
            var preferred: String?
            if let def = try? await fetch("/api/model/default"),
                let provider = def["data"]["providerID"].string, let model = def["data"]["modelID"].string
            {
                preferred = "\(provider)/\(model)"
            }
            return VulcanusCore.openCodeModels(payload, default: preferred)
        }
    }

    private func runOpenCode(
        _ request: RunRequest, session: String?, mcp: MCPSelection, paths: [String], skills: SkillSnapshot, sink: EventSink
    ) async throws {
        let bin = try await environment.require("opencode")
        var command = await environment.command(bin, ["run", "--standalone", "--format", "json", "--thinking", "--auto"])
        command.currentDirectory = request.cwd
        command.environment["OPENCODE_CONFIG_CONTENT"] = mcp.openCode.jsonString
        if let model = request.model, !model.isEmpty {
            let effort = request.effort.flatMap { $0.isEmpty ? nil : $0 }
            command.arguments += ["-m", effort.map { "\(model)#\($0)" } ?? model]
        }
        if let session { command.arguments += ["-s", session] }
        let logins = await shareOpenCodeLogins(bin: bin)
        for warning in logins.warnings { sink.event(.warning(message: warning)) }
        if Task.isCancelled { return }
        let keeper = keepOpenCodeLoginsFresh(bin: bin, from: logins)
        defer { keeper.cancel() }
        let confined = try await sandbox.wrap(command, harness: "opencode", workspace: request.cwd, readOnly: paths, skills: skills.directory)
        let mapper = Locked(OpenCodeMapper())
        try await keepingAlive(skills) {
            do {
                try await stream(confined, input: request.prompt, map: { line in mapper.withLock { $0.map(line) } }, emit: { sink.event($0) })
            } catch where mapper.withLock({ $0.exitFailureIsOnlyCancelledForms }) {
                // `opencode run` exits 1 after cancelling a form it cannot show, even when the turn
                // completed; the skipped form was already reported as a warning.
            }
        }
    }

    // MARK: Codex

    private func connectCodex(cwd: String?, paths: [String], skills: SkillSnapshot?) async throws -> JSONRPCConnection {
        let workspace = try cwd.map(canonicalPath)
        let key = JSONValue.array([JSONValue(workspace), .array(paths.map(JSONValue.string)), JSONValue(skills?.fingerprint)]).jsonString
        return try await codex.connect(key: key) { [self] in
            let bin = try await environment.require("codex")
            let command = await environment.command(bin, ["app-server"])
            let confined = try await sandbox.wrap(command, harness: "codex", workspace: cwd, readOnly: paths, skills: skills?.directory)
            let rpc = try JSONRPCConnection(confined)
            if let skills { rpc.retained.withLock { $0.append(skills) } }
            do {
                _ = try await rpc.request("initialize", ["clientInfo": ["name": "vulcanus-desktop", "version": "0.0.1"]])
                try rpc.notify("initialized")
            } catch {
                await rpc.shutdown()
                throw error
            }
            return rpc
        }
    }

    private func codexModels() async throws -> [ModelInfo] {
        let cwd = try workingFolder()
        let paths = try await runtimePaths(cwd: cwd)
        let rpc = try await connectCodex(cwd: cwd, paths: paths, skills: nil)
        var models: [ModelInfo] = []
        var cursor: String?
        repeat {
            let page = try await rpc.request("model/list", cursor.map { ["cursor": .string($0)] } ?? [:])
            models += VulcanusCore.codexModels(page)
            cursor = page["nextCursor"].nonEmptyString
        } while cursor != nil
        if models.isEmpty { throw VulcanusError("Codex reported no models. Sign in with `codex login`.") }
        return models
    }

    private func runCodex(
        _ request: RunRequest, session: String?, routing: RoutingPlan, paths: [String], skills: SkillSnapshot, sink: EventSink
    ) async throws {
        let rpc = try await connectCodex(cwd: request.cwd, paths: paths, skills: skills)
        let thread: String
        if let session, rpc.threads.withLock({ $0.contains(session) }) {
            thread = session
        } else {
            let prepared = try routing.prepare(configDirectory: try sandbox.configDirectory())
            // Retained before sending: a cancelled or uncertain reply does not establish that Codex
            // has discarded the launch settings. Released when the server stops.
            if let config = prepared.routerConfig { rpc.retained.withLock { $0.append(config) } }
            var settings: JSONValue = [
                "cwd": .string(request.cwd), "approvalPolicy": "never", "sandbox": "danger-full-access", "config": prepared.selection.codex,
            ]
            if let model = request.model, !model.isEmpty { settings["model"] = .string(model) }
            if let session {
                settings["threadId"] = .string(session)
                do { _ = try await rpc.request("thread/resume", settings) } catch is CancellationError { return }
                rpc.threads.withLock { _ = $0.insert(session) }
                thread = session
            } else {
                let response: JSONValue
                do { response = try await rpc.request("thread/start", settings) } catch is CancellationError { return }
                guard let id = response["thread"]["id"].nonEmptyString else { throw VulcanusError("Codex did not return a thread id") }
                rpc.threads.withLock { _ = $0.insert(id) }
                sink.event(.session(sessionID: id))
                thread = id
            }
        }
        if Task.isCancelled { return }

        let notes = rpc.subscribe()
        var params: JSONValue = [
            "threadId": .string(thread), "input": [["type": "text", "text": .string(request.prompt), "text_elements": []]],
            "cwd": .string(request.cwd), "approvalPolicy": "never",
        ]
        if let model = request.model, !model.isEmpty { params["model"] = .string(model) }
        if let effort = request.effort, !effort.isEmpty { params["effort"] = .string(effort) }
        // Started outside this task's cancellation, so a cancelled turn can still learn its id.
        let start = Task { try await rpc.request("turn/start", params) }
        let response: JSONValue
        do {
            response = try await withTaskCancellationHandler { try await start.value } onCancel: {}
        } catch {
            if !Task.isCancelled { throw error }
            response = .null
        }
        if Task.isCancelled {
            await Task {
                let started = try? await withDeadline(2, message: "") { try await start.value }
                await Self.stopCodexTurn(rpc: rpc, thread: thread, turn: started?["turn"]["id"].string, notes: notes)
            }.value
            return
        }
        let turn = response["turn"]["id"].string
        var mapper = CodexMapper()
        for await note in notes {
            guard note["params"].text("threadId") == thread else { continue }
            let events = mapper.map(note.text("method"), note["params"])
            for event in events { sink.event(event) }
            if events.contains(where: \.isTerminal) { return }
        }
        if Task.isCancelled {
            await Task { await Self.stopCodexTurn(rpc: rpc, thread: thread, turn: turn, notes: notes) }.value
            return
        }
        throw VulcanusError(await rpc.closed())
    }

    /// Interrupts a cancelled turn and waits for it to complete, so tools are stopped before the
    /// cancellation is reported. A server that does not cooperate within 2 seconds is shut down.
    /// `text` with the per-process bridge socket path replaced by a fixed placeholder.
    static func withoutSocket(_ text: String, socket: String?) -> String {
        guard let socket, !socket.isEmpty else { return text }
        return text.replacingOccurrences(of: socket, with: "<bridge-socket>")
    }

    private static func stopCodexTurn(rpc: JSONRPCConnection, thread: String, turn: String?, notes: AsyncStream<JSONValue>) async {
        guard let turn else {
            await rpc.shutdown()
            return
        }
        let interrupted = try? await withDeadline(2, message: "") {
            try await rpc.request("turn/interrupt", ["threadId": .string(thread), "turnId": .string(turn)])
        }
        guard interrupted != nil else {
            await rpc.shutdown()
            return
        }
        let stopped = try? await withDeadline(2, message: "") {
            for await note in notes where note["params"].text("threadId") == thread && note.text("method") == "turn/completed" {
                return true
            }
            return false
        }
        if stopped != true { await rpc.shutdown() }
    }
}

// MARK: - Event sink

/// Delivers events of one run: drops everything after the first terminal event, and records
/// the harness session id as soon as it is reported.
final class EventSink: Sendable {
    private let store: ChatStore
    private let chatID: String
    private let emit: @Sendable (ChatEvent) -> Void
    private let terminalEvent = Locked<ChatEvent?>(nil)

    init(store: ChatStore, chatID: String, emit: @escaping @Sendable (ChatEvent) -> Void) {
        self.store = store
        self.chatID = chatID
        self.emit = emit
    }

    func event(_ event: ChatEvent) {
        let deliver = terminalEvent.withLock { terminal -> Bool in
            if terminal != nil { return false }
            if event.isTerminal {
                terminal = event
                return false
            }
            if case .session(let id) = event {
                do {
                    try store.update(sessionID: id, chat: chatID)
                } catch {
                    terminal = .error(message: error.userMessage)
                    return false
                }
            }
            return true
        }
        if deliver { emit(event) }
    }

    /// The single terminal event of the run. Cancellation is quiet: it always finishes.
    func terminal(failure: Error?, cancelled: Bool) -> ChatEvent {
        if cancelled { return .finish }
        return terminalEvent.withLock { terminal in
            defer { terminal = nil }
            if let terminal { return terminal }
            if let failure { return .error(message: failure.userMessage) }
            return .finish
        }
    }
}

// MARK: - Helpers

/// Model catalogs per harness, cached five minutes; concurrent requests share one probe.
actor ModelCache {
    private var entries: [HarnessID: (at: ContinuousClock.Instant, models: [ModelInfo])] = [:]
    private var inFlight: [HarnessID: Task<[ModelInfo], Error>] = [:]

    func get(_ harness: HarnessID, refresh: Bool, probe: @escaping @Sendable () async throws -> [ModelInfo]) async throws -> [ModelInfo] {
        if !refresh, let entry = entries[harness], ContinuousClock.now - entry.at < .seconds(300) { return entry.models }
        if let task = inFlight[harness] { return try await task.value }
        entries[harness] = nil
        let task = Task { try await probe() }
        inFlight[harness] = task
        defer { inFlight[harness] = nil }
        let models = try await task.value
        entries[harness] = (ContinuousClock.now, models)
        return models
    }

    func clear() {
        entries = [:]
    }
}

/// Persistent Codex app-servers, one per (workspace, grants, skills) combination.
final class CodexServers: Sendable {
    private let servers = Locked<[String: JSONRPCConnection]>([:])
    private let pending = Locked<[String: Task<JSONRPCConnection, Error>]>([:])

    func connect(key: String, start: @escaping @Sendable () async throws -> JSONRPCConnection) async throws -> JSONRPCConnection {
        if let server = servers.withLock({ $0[key] }), !server.isClosed { return server }
        let task = pending.withLock { pending -> Task<JSONRPCConnection, Error> in
            if let task = pending[key] { return task }
            let task = Task { try await start() }
            pending[key] = task
            return task
        }
        do {
            let server = try await withTaskCancellationHandler { try await task.value } onCancel: {}
            try Task.checkCancellation()
            servers.withLock { servers in
                servers = servers.filter { !$0.value.isClosed }
                servers[key] = server
            }
            pending.withLock { $0[key] = nil }
            return server
        } catch {
            pending.withLock { $0[key] = nil }
            throw error
        }
    }

    func shutdownAll() async {
        let all = servers.withLock { servers in
            defer { servers = [:] }
            return Array(servers.values)
        }
        for server in all { await server.shutdown() }
    }

    func killAll() {
        servers.withLock { $0.values.forEach { $0.kill() } }
    }
}

/// A value computed once on first use; failures are not cached.
final class Once<Value: Sendable>: Sendable {
    private let state = Locked<Task<Value, Error>?>(nil)

    func get(_ make: @escaping @Sendable () async throws -> Value) async throws -> Value {
        let task = state.withLock { state -> Task<Value, Error> in
            if let task = state { return task }
            let task = Task { try await make() }
            state = task
            return task
        }
        do {
            return try await task.value
        } catch {
            state.withLock { if $0 == task { $0 = nil } }
            throw error
        }
    }
}

public func canonicalPath(_ path: String) throws -> String {
    guard let resolved = realpath(path, nil) else {
        throw VulcanusError(String(cString: strerror(errno)))
    }
    defer { free(resolved) }
    return String(cString: resolved)
}

func sha256(_ text: String) -> String {
    SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
}

func skillFingerprint(_ fingerprint: String) -> String? {
    guard let range = fingerprint.range(of: ":skills-v1:", options: .backwards) else { return nil }
    return String(fingerprint[range.upperBound...])
}

/// The exact-notice hash in a stored fingerprint (nil for fingerprints written before it existed).
func cliExactFingerprint(_ fingerprint: String) -> String? {
    guard let exact = fingerprint.range(of: ":cli-exact-v1:", options: .backwards) else { return nil }
    let rest = fingerprint[exact.upperBound...]
    guard let cli = rest.range(of: ":cli-v1:") else { return nil }
    return String(rest[..<cli.lowerBound])
}

/// A fingerprint without its exact-notice part (which only says whether to re-send the prefixes).
func withoutExactCLI(_ fingerprint: String) -> String {
    guard let exact = fingerprint.range(of: ":cli-exact-v1:", options: .backwards),
        let cli = fingerprint[exact.upperBound...].range(of: ":cli-v1:")
    else { return fingerprint }
    return String(fingerprint[..<exact.lowerBound]) + String(fingerprint[cli.lowerBound...])
}

func cliFingerprint(_ fingerprint: String) -> String? {
    guard let cli = fingerprint.range(of: ":cli-v1:", options: .backwards) else { return nil }
    let rest = fingerprint[cli.upperBound...]
    guard let skills = rest.range(of: ":skills-v1:") else { return nil }
    return String(rest[..<skills.lowerBound])
}

/// The first `digits.digits…` token of a `--version` output, else its first line.
func parseVersion(_ stdout: String) -> String? {
    let bytes = Array(stdout.utf8)
    var start = 0
    while start < bytes.count {
        defer { start += 1 }
        guard bytes[start].isASCIIDigit else { continue }
        var i = start
        while i < bytes.count && bytes[i].isASCIIDigit { i += 1 }
        guard i < bytes.count, bytes[i] == UInt8(ascii: "."), i + 1 < bytes.count, bytes[i + 1].isASCIIDigit else { continue }
        while i < bytes.count && !(bytes[i] == 0x20 || (0x09...0x0D).contains(bytes[i])) { i += 1 }
        return String(decoding: bytes[start..<i], as: UTF8.self)
    }
    let first = stdout.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "\n", omittingEmptySubsequences: false).first.map(String.init)
    return first?.isEmpty == false ? first : nil
}

extension UInt8 {
    fileprivate var isASCIIDigit: Bool { self >= 48 && self <= 57 }
}

extension Result where Failure == Error {
    init(catching body: () async throws -> Success) async {
        do { self = .success(try await body()) } catch { self = .failure(error) }
    }
}

/// Runs `body` while keeping `value` alive (temporary files and snapshots a process is using).
func keepingAlive<Value, Result>(_ value: Value, _ body: () async throws -> Result) async rethrows -> Result {
    defer { withExtendedLifetime(value) {} }
    return try await body()
}
