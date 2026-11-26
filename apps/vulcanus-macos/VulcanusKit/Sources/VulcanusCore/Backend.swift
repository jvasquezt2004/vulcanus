import Foundation

/// Everything the app's UI talks to, assembled once at launch.
public final class Backend: Sendable {
    public let paths: AppPaths
    public let settings: SettingsStore
    public let chats: ChatStore
    public let harnesses: HarnessManager
    public let supervisor: HostSupervisor
    public let workspace = Workspace()

    /// Imports the Tauri app's data on first launch, opens the stores, starts the host
    /// supervisor and begins preparing the sandbox runtime in the background.
    public init(paths: AppPaths = .standard(), skills: (any SkillLibrary)? = nil) throws {
        self.paths = paths
        do {
            try DataImport.importOnce(into: paths.data, from: AppPaths.applicationSupport.appending(path: AppPaths.tauriIdentifier))
        } catch {
            Log.warning("Importing data from the Tauri app failed: \(error.userMessage)")
        }
        settings = SettingsStore(dataDirectory: paths.data)
        chats = try ChatStore(url: paths.data.appending(path: "vulcanus.db"))
        let environment = ShellEnvironment(resources: paths.resources)
        supervisor = HostSupervisor(data: paths.data, environment: environment)
        do { try supervisor.start() } catch { Log.error("Host capability supervisor: \(error.userMessage)") }
        harnesses = HarnessManager(
            store: chats, settings: settings, paths: paths, environment: environment,
            sandbox: SeatbeltSandbox(data: paths.data, resources: paths.resources, syncHostCredentials: true), skills: skills ?? SkillCatalogStore(paths: paths),
            supervisor: supervisor)
        harnesses.autoprepareSandbox()
        do {
            try workspace.setRoot(try settings.load().cwd)
        } catch {
            Log.warning("Saved working folder unavailable: \(error.userMessage)")
        }
    }

    /// Saves and selects the working folder (`nil` clears it).
    @discardableResult
    public func selectWorkingFolder(_ path: String?) throws -> AppSettings {
        try workspace.setRoot(path)
        return try settings.save(cwd: path)
    }

    /// Stops runs, persistent servers and host capabilities; called when the app quits.
    public func dispose() {
        harnesses.dispose()
        workspace.dispose()
        supervisor.stop()
    }
}
