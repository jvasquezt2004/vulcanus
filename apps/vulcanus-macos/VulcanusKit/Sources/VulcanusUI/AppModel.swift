import AppKit
import Foundation
import Observation
import VulcanusCore

/// A harness's live model list, as reported by the harness itself.
struct Catalog: Equatable {
    enum Status: Equatable {
        case loading
        case ready
        case error(String)
    }

    var status: Status = .loading
    var models: [ModelInfo] = []
}

/// App-wide state shared by every view: settings, harnesses, live model catalogs and the
/// readiness of capabilities and the sandbox. Mirrors `use-harness.ts` in the Tauri app.
@MainActor
@Observable
final class AppModel {
    enum Phase {
        case starting
        case ready(Backend)
        case failed(String)
    }

    private(set) var phase: Phase = .starting
    var settings = AppSettings.default
    /// Detection has finished at least once.
    private(set) var harnessesLoaded = false
    private(set) var harnesses: [HarnessInfo] = []
    private(set) var catalogs: [HarnessID: Catalog] = Dictionary(uniqueKeysWithValues: HarnessID.allCases.map { ($0, Catalog()) })
    private(set) var mcp: MCPStatus?
    /// `nil` until the first check finishes.
    var sandbox: SandboxStatus?
    /// The conversation on screen.
    var chat = ChatSession()
    /// Saved chats, most recently active first.
    var history: [ChatSummary] = []
    /// The working folder as the board shows it.
    let board = BoardModel()

    // Settings window state.
    var settingsTab: SettingsTab = .capabilities
    var capabilities: [Capability] = []
    var skills = SkillCatalog()
    var settingsError: String?
    var sandboxBusy: SandboxActivity?
    var sandboxNotice: String?
    @ObservationIgnored var sandboxCancelled = false
    /// Development aid: the main view opens Settings for a snapshot.
    var snapshotSettings = false

    var backend: Backend? {
        if case .ready(let backend) = phase { return backend }
        return nil
    }

    // MARK: - Derived selection

    var activeHarness: HarnessID { settings.harness }
    var activeInfo: HarnessInfo? { harnesses.first { $0.id == settings.harness } }

    /// The remembered model if the harness still offers it, else its default, else its first.
    var model: ModelInfo? {
        let models = catalogs[settings.harness]?.models ?? []
        let selection = settings.selection(for: settings.harness)
        return models.first { $0.id == selection.model } ?? models.first { $0.isDefault == true } ?? models.first
    }

    /// `nil` lets the harness use its own default effort.
    var effort: EffortOption? {
        let selection = settings.selection(for: settings.harness)
        return model?.efforts.first { $0.id == selection.effort }
    }

    /// Why a turn cannot start, shown in place of the composer's placeholder.
    var disabledReason: String? {
        if !harnessesLoaded { return "Loading…" }
        guard let info = activeInfo, info.installed else { return "\(activeInfo?.name ?? settings.harness.displayName) is not installed" }
        if settings.cwd == nil { return "Choose a working folder to start" }
        if let sandbox, sandbox.preparing == true { return "Preparing the sandbox…" }
        if let sandbox, sandbox.supported, !sandbox.ready { return "Prepare the sandbox in Settings (⌘,) to start" }
        return nil
    }

    var modelsLoading: Bool {
        catalogs[settings.harness]?.status == .loading && model == nil
    }

    // MARK: - Startup

    /// Opens the backend off the main thread (the first launch imports the Tauri app's data),
    /// then loads settings, harnesses, models and readiness.
    func start() async {
        guard case .starting = phase else { return }
        let result = await Task.detached { Result { try Backend() } }.value
        switch result {
        case .failure(let error):
            phase = .failed(error.userMessage)
        case .success(let backend):
            phase = .ready(backend)
            settings = (try? backend.settings.load()) ?? .default
            #if DEBUG
                // `VULCANUS_SNAPSHOT_CWD=<dir>` shows another folder for this run only (not saved).
                if let folder = ProcessInfo.processInfo.environment["VULCANUS_SNAPSHOT_CWD"], (try? backend.workspace.setRoot(folder)) != nil {
                    settings.cwd = folder
                }
            #endif
            board.attach(backend.workspace, cwd: settings.cwd)
            refreshHistory()
            #if DEBUG
                // Development aid for snapshots: `VULCANUS_SNAPSHOT_CHAT=latest` opens the newest chat.
                if ProcessInfo.processInfo.environment["VULCANUS_SNAPSHOT_CHAT"] == "latest", let latest = history.first { open(latest) }
                if let tab = ProcessInfo.processInfo.environment["VULCANUS_SNAPSHOT_SETTINGS"] {
                    settingsTab = tab == "skills" ? .skills : tab == "sandbox" ? .sandbox : .capabilities
                    snapshotSettings = true
                }
                // Board actions for filmstrips: `up`, `enter:<folder>`, `trash:<path>`,
                // `move:<path>><folder>`, `select:<a>,<b>` and `write:<new file>` (grows for two seconds).
                let actions = BoardActions(board: board, workspace: backend.workspace, cwd: settings.cwd) { _ in }
                let root = settings.cwd
                Snapshot.action = { [board] action in
                    let argument = String(action.drop { $0 != ":" }.dropFirst())
                    switch action.prefix { $0 != ":" } {
                    case "up": if let parent = board.parent { board.enter(parent) }
                    case "enter": board.enter(argument, from: BoardFrames.shared.center(argument))
                    case "select": board.select(argument.split(separator: ",").map(String.init))
                    case "carry":
                        // `carry:<path>@<dx>,<dy>,<velocity>` shows a card held mid-drag.
                        let parts = argument.split(separator: "@").map(String.init)
                        let v = parts.last?.split(separator: ",").compactMap { Double($0) } ?? []
                        if parts.count == 2, v.count == 3 {
                            board.select([parts[0]])
                            board.live = BoardModel.LiveDrag(paths: [parts[0]], translation: CGSize(width: v[0], height: v[1]), velocity: v[2])
                        }
                    case "pin":
                        // `pin:<path>@<x>,<y>` places a card by hand (masonry coordinates).
                        let parts = argument.split(separator: "@").map(String.init)
                        let xy = parts.last?.split(separator: ",").compactMap { Double($0) } ?? []
                        if parts.count == 2, xy.count == 2 { board.place([parts[0]: CGPoint(x: xy[0], y: xy[1])]) }
                    case "trash":
                        board.select([argument])
                        Task { await actions.trash() }
                    case "move":
                        let parts = argument.split(separator: ">").map(String.init)
                        if parts.count == 2 { Task { await actions.move([parts[0]], to: parts[1]) } }
                    case "write":
                        guard let root else { return }
                        let url = URL(filePath: root).appending(path: argument)
                        Task.detached {
                            for line in 0..<8 {
                                let text = "Line \(line) of a file the agent is still writing.\n"
                                if let handle = try? FileHandle(forWritingTo: url) {
                                    handle.seekToEndOfFile()
                                    handle.write(Data(text.utf8))
                                    try? handle.close()
                                } else {
                                    try? Data(text.utf8).write(to: url)
                                }
                                try? await Task.sleep(for: .milliseconds(250))
                            }
                        }
                    default: break
                    }
                }
                // `VULCANUS_SNAPSHOT_VIEW=<path>` opens a file of the working folder in the viewer.
                if let view = ProcessInfo.processInfo.environment["VULCANUS_SNAPSHOT_VIEW"] {
                    Task {
                        try? await Task.sleep(for: .seconds(2))
                        board.viewing = board.entries.first { $0.path == view }
                    }
                }
            #endif
            Task { await self.followSandbox() }
            await loadHarnesses(refresh: false)
        }
    }

    func shutdown() {
        backend?.dispose()
    }

    private func loadHarnesses(refresh: Bool) async {
        guard let backend else { return }
        async let found = backend.harnesses.listHarnesses()
        async let status = try? backend.harnesses.mcpStatus()
        harnesses = await found
        mcp = await status
        harnessesLoaded = true
        await withTaskGroup(of: Void.self) { group in
            for info in harnesses {
                if info.installed {
                    group.addTask { await self.loadModels(info.id, refresh: refresh) }
                } else {
                    catalogs[info.id] = Catalog(status: .error(info.error ?? "Not installed"), models: [])
                }
            }
        }
    }

    func loadModels(_ harness: HarnessID, refresh: Bool) async {
        guard let backend else { return }
        catalogs[harness] = Catalog(status: .loading, models: catalogs[harness]?.models ?? [])
        do {
            let catalog = try await backend.harnesses.listModels(harness, refresh: refresh)
            catalogs[harness] = Catalog(status: .ready, models: catalog.models)
        } catch {
            catalogs[harness] = Catalog(status: .error(error.userMessage), models: [])
        }
    }

    /// Re-detects harnesses and models, for example after the sandbox runtime became ready.
    func refreshRuntime() async {
        await loadHarnesses(refresh: true)
    }

    func refreshCapabilities() async {
        mcp = try? await backend?.harnesses.mcpStatus()
    }

    /// The host prepares the sandbox at launch; follow it, then reload harnesses and models.
    private func followSandbox() async {
        guard let backend else { return }
        sandbox = await backend.harnesses.sandboxStatus()
        guard sandbox?.preparing == true else { return }
        while true {
            try? await Task.sleep(for: .seconds(1.5))
            let status = await backend.harnesses.sandboxStatus()
            if status.preparing == true { continue }
            sandbox = status
            if status.supported && status.ready { await refreshRuntime() }
            return
        }
    }

    // MARK: - Choices

    private func persist(_ change: (Backend) throws -> AppSettings) {
        guard let backend else { return }
        do {
            settings = try change(backend)
        } catch {
            Log.error("Cannot save settings: \(error.userMessage)")
        }
    }

    /// Picks a model, switching harness when it belongs to another one. A new model may not
    /// offer the previous effort level, so the effort resets with it.
    func selectModel(_ harness: HarnessID, _ model: String) {
        persist { backend in
            try backend.settings.save(selection: ModelSelection(model: model), for: harness)
            return try backend.settings.save(harness: harness)
        }
    }

    func setEffort(_ effort: String?) {
        let harness = settings.harness
        let current = settings.selection(for: harness)
        persist { try $0.settings.save(selection: ModelSelection(model: current.model, effort: effort), for: harness) }
    }

    /// Selects the working folder; the workspace follows it.
    func setWorkingFolder(_ path: String) {
        persist { try $0.selectWorkingFolder(path) }
        if let backend { board.attach(backend.workspace, cwd: settings.cwd) }
    }

    /// Switches to a saved chat's harness, folder, model and effort.
    func restore(_ chat: ChatSummary) {
        persist { backend in
            if backend.workspace.rootPath != chat.cwd { _ = try backend.selectWorkingFolder(chat.cwd) }
            try backend.settings.save(selection: ModelSelection(model: chat.model, effort: chat.effort), for: chat.harness)
            return try backend.settings.save(harness: chat.harness)
        }
        if let backend { board.attach(backend.workspace, cwd: settings.cwd) }
    }

    // MARK: - Status text

    var mcpLabel: String { mcp?.available == true ? "MCP" : "MCP incomplete" }

    var mcpHint: String {
        guard let mcp else { return "Checking…" }
        return mcp.available ? "Enabled MCP commands and routing are configured." : (mcp.reason ?? "Some capabilities are unavailable.")
    }

    var sandboxLabel: String {
        guard let sandbox else { return "Sandbox…" }
        if sandbox.preparing == true { return "Preparing sandbox…" }
        if !sandbox.supported { return "Not sandboxed" }
        return sandbox.ready ? "Sandbox" : "Sandbox not ready"
    }

    var sandboxHint: String {
        guard let sandbox else { return "Checking the macOS sandbox…" }
        if sandbox.preparing == true {
            return "Preparing Python, NumPy and pandas in the background. Agents can start once it is ready."
        }
        if !sandbox.supported { return "Agents on this system run unconfined." }
        if sandbox.ready { return "Agents run in the macOS sandbox with Python, NumPy and pandas." }
        return "\(sandbox.reason ?? "The sandbox is not ready.") Open Capability settings to prepare it; agents cannot start until then."
    }

    var sandboxHealthy: Bool { sandbox?.ready == true }
}
