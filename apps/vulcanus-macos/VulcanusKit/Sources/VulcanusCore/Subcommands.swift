import Foundation

/// Hidden command-line entry points of the app binary (as in the Tauri build):
/// `__bridge <socket> <capability> [args…]` is what sandboxed harnesses start for host capabilities;
/// `sandbox [--cwd PATH] <prepare|status|claude|codex|opencode|python> [args…]` gives headless
/// access to the same private runtime, including the harness login commands.
public enum Subcommands {
    /// Runs a subcommand and returns its exit code, or `nil` to start the app.
    public static func run(_ arguments: [String]) -> Int32? {
        guard arguments.count > 1 else { return nil }
        switch arguments[1] {
        case HostSupervisor.subcommand:
            let rest = Array(arguments.dropFirst(2))
            guard rest.count >= 2 else {
                FileHandle.standardError.write(Data("Usage: Vulcanus __bridge <socket> <capability> [args...]\n".utf8))
                return 1
            }
            do {
                return try HostSupervisor.bridge(socket: rest[0], id: rest[1], arguments: Array(rest.dropFirst(2)))
            } catch {
                FileHandle.standardError.write(Data("Host bridge: \(error.userMessage)\n".utf8))
                return 1
            }
        case "sandbox":
            return blocking { await sandboxCLI(Array(arguments.dropFirst(2)), paths: .standard()) }
        default:
            return nil
        }
    }

    static let usage = "Usage: Vulcanus sandbox [--cwd PATH] <prepare|status|claude|codex|opencode|python> [ARGS...]"

    static func sandboxCLI(_ arguments: [String], paths: AppPaths) async -> Int32 {
        do {
            return try await sandboxCommand(arguments, paths: paths)
        } catch {
            FileHandle.standardError.write(Data("Sandbox: \(error.userMessage)\n".utf8))
            return 1
        }
    }

    private static func sandboxCommand(_ arguments: [String], paths: AppPaths) async throws -> Int32 {
        var rest = arguments[...]
        guard var action = rest.popFirst() else { throw VulcanusError(usage) }
        if action == "--help" || action == "help" {
            print(usage)
            return 0
        }
        let cwd: String?
        if action == "--cwd" {
            guard let directory = rest.popFirst() else { throw VulcanusError("--cwd requires a directory") }
            guard let next = rest.popFirst() else { throw VulcanusError(usage) }
            cwd = directory
            action = next
        } else {
            cwd = try SettingsStore(dataDirectory: paths.data).load().cwd
        }
        try? DataImport.importOnce(into: paths.data, from: AppPaths.applicationSupport.appending(path: AppPaths.tauriIdentifier))
        let environment = ShellEnvironment(resources: paths.resources)
        let sandbox = SeatbeltSandbox(data: paths.data, resources: paths.resources, syncHostCredentials: true)
        if action == "prepare" || action == "status" {
            guard rest.isEmpty else { throw VulcanusError("\(action) does not accept extra arguments") }
            let path = await environment.path()
            let status = action == "prepare" ? try await sandbox.prepare(path: path) : await sandbox.status(path: path)
            print(try JSONValue(encoding: status).data(pretty: true).string)
            return status.ready ? 0 : 1
        }
        var command: Command
        if action == "python" {
            command = await environment.command("python")
        } else {
            guard let harness = HarnessID(rawValue: action) else { throw VulcanusError("Unknown harness: \(action)") }
            command = await environment.command(try await environment.require(harness.rawValue))
        }
        command.arguments = Array(rest)
        command.currentDirectory = cwd
        let wrapped = try await sandbox.wrap(command, harness: action, workspace: cwd, readOnly: [], skills: nil)
        let child = try ChildProcess(wrapped, stdin: .inherit, stdout: .inherit, stderr: .inherit, ownProcessGroup: false)
        let status = await child.wait()
        return status.code ?? 128 + (status.signal ?? 0)
    }

    /// Runs async work from the synchronous `main` before any UI exists.
    static func blocking(_ work: @escaping @Sendable () async -> Int32) -> Int32 {
        let result = Locked<Int32>(1)
        let done = DispatchSemaphore(value: 0)
        Task.detached {
            let code = await work()
            result.withLock { $0 = code }
            done.signal()
        }
        done.wait()
        return result.withLock { $0 }
    }
}

extension Data {
    var string: String { String(decoding: self, as: UTF8.self) }
}
