import Darwin
import Foundation
import Testing
@testable import VulcanusCore

/// A short data folder: Unix socket paths are limited to 104 bytes.
func shortDataDirectory() throws -> URL {
    let path = "/tmp/vb-\(UUID().uuidString.prefix(8).lowercased())"
    try FileManager.default.createDirectory(atPath: path, withIntermediateDirectories: true)
    return URL(filePath: try canonicalPath(path), directoryHint: .isDirectory)
}

/// Sends a handshake over the bridge socket and returns everything the capability wrote.
func talk(to socket: String, id: String, args: [String] = [], input: String = "") throws -> String {
    let fd = try UnixSocket.connect(to: socket)
    defer { close(fd) }
    var handshake = (["id": .string(id), "args": .array(args.map(JSONValue.string))] as JSONValue).data()
    handshake.append(0x0A)
    UnixSocket.writeAll(fd, handshake + Data(input.utf8))
    shutdown(fd, SHUT_WR)
    var output = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while true {
        let count = read(fd, &buffer, buffer.count)
        if count <= 0 { break }
        output.append(contentsOf: buffer[0..<count])
    }
    return String(decoding: output, as: UTF8.self)
}

@Suite(.serialized) struct HostSupervisorTests {
    @Test func runsOnlyRegisteredCommandsAndForwardsStdio() async throws {
        let data = try shortDataDirectory()
        let supervisor = HostSupervisor(data: data, environment: ShellEnvironment(resources: nil, path: "/usr/bin:/bin"))
        try supervisor.start()
        defer { supervisor.stop() }
        supervisor.register("echo", HostLaunch(command: "/bin/echo", args: ["from"], cwd: nil))
        supervisor.register("cat", HostLaunch(command: "/bin/cat", args: [], cwd: nil))
        #expect(try talk(to: supervisor.socket, id: "echo", args: ["host"]) == "from host\n")
        #expect(try talk(to: supervisor.socket, id: "cat", input: "round trip") == "round trip")
        // The bridge names a capability, never a command.
        #expect(try talk(to: supervisor.socket, id: "/bin/sh") == "Unknown capability id\n")
        let mode = try FileManager.default.attributesOfItem(atPath: supervisor.socket)[.posixPermissions] as? Int
        #expect(mode == 0o600)
    }

    @Test func runOnceUsesTheRegisteredLaunch() async throws {
        let supervisor = HostSupervisor(data: try shortDataDirectory(), environment: ShellEnvironment(resources: nil, path: "/usr/bin:/bin"))
        supervisor.register("memory", HostLaunch(command: "/bin/echo", args: ["context"], cwd: "/tmp"))
        #expect(try await supervisor.runOnce("memory", extra: ["--startup-context"], timeout: 5) == "context --startup-context\n")
        await #expect(throws: VulcanusError("No host launch registered for other")) {
            _ = try await supervisor.runOnce("other", extra: [], timeout: 5)
        }
    }

    @Test func stopRemovesTheSocketAndAllowsARestart() throws {
        let supervisor = HostSupervisor(data: try shortDataDirectory(), environment: ShellEnvironment(resources: nil, path: "/usr/bin:/bin"))
        try supervisor.start()
        #expect(FileManager.default.fileExists(atPath: supervisor.socket))
        supervisor.stop()
        #expect(!FileManager.default.fileExists(atPath: supervisor.socket))
        try supervisor.start()
        supervisor.register("echo", HostLaunch(command: "/bin/echo", args: ["again"], cwd: nil))
        #expect(try talk(to: supervisor.socket, id: "echo") == "again\n")
        supervisor.stop()
    }

    @Test func tooLongSocketPathsAreReported() {
        let long = "/tmp/" + String(repeating: "x", count: 120)
        #expect(throws: VulcanusError.self) { _ = try UnixSocket.listen(at: long) }
    }
}

/// The built app binary, when present (`xcodebuild … -derivedDataPath build/DerivedData`).
var builtApp: URL? {
    guard let checkout = AppPaths.developmentCheckout() else { return nil }
    let app = checkout.appending(path: "apps/vulcanus-macos/build/DerivedData/Build/Products/Debug/Vulcanus.app/Contents/MacOS/Vulcanus")
    return FileManager.default.isExecutableFile(atPath: app.path) ? app : nil
}

/// Machine-level checks against real components. Run with `VULCANUS_LIVE=1 swift test`.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["VULCANUS_LIVE"] == "1"))
struct LiveSandboxTests {
    /// Kernel-enforced proof that the sandbox can reach the host bridge, with the real app binary
    /// running its hidden bridge command inside Seatbelt.
    @Test(.enabled(if: builtApp != nil)) func sandboxedAppBinaryReachesTheHostSupervisor() async throws {
        let app = try #require(builtApp)
        let data = try shortDataDirectory()
        let resources = data.appending(path: "resources")
        // The workspace must not overlap application state, so it lives outside the data folder.
        let workspace = try shortDataDirectory()
        for directory in [resources, workspace] { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) }
        let supervisor = HostSupervisor(data: data, environment: ShellEnvironment(resources: nil, path: "/usr/bin:/bin"), executable: app)
        try supervisor.start()
        defer { supervisor.stop() }
        supervisor.register("echo", HostLaunch(command: "/bin/echo", args: ["from"], cwd: nil))
        let sandbox = SeatbeltSandbox(data: data, resources: resources, executable: app)
        let bridge = try #require(supervisor.bridge)
        let input = Command(app.path, [bridge.subcommand, bridge.socket, "echo", "host"], environment: ["PATH": "/usr/bin:/bin"])
        let command = try await sandbox.command(
            input, harness: "python", workspace: workspace.path, readOnly: [supervisor.socketDirectory!], skills: nil)
        let output = try await SeatbeltSandbox.run(command, timeout: 30)
        #expect(output.stdout.trimmingCharacters(in: .whitespacesAndNewlines) == "from host")
    }

    /// Downloads CPython and the locked wheels (about 60 MB) into a temporary data folder, then
    /// runs the confinement self-check inside the real profile.
    @Test func preparesTheRuntimeAndPassesTheSelfCheck() async throws {
        // Private storage refuses to traverse symlinks such as /var, so use the real path.
        let data = URL(filePath: try canonicalPath(try temporaryDirectory().path), directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: data.appending(path: "resources"), withIntermediateDirectories: true)
        let sandbox = SeatbeltSandbox(data: data, resources: data.appending(path: "resources"))
        let path = await ShellEnvironment(resources: nil).path()
        let status = try await sandbox.prepare(path: path)
        print("LIVE sandbox status: \(status)")
        #expect(status.ready)
        #expect(status.python?.version == SeatbeltSandbox.python)
        #expect(status.python?.numpy == SeatbeltSandbox.numpy)
        // A second status is a cheap re-verification against the same profile.
        #expect(await sandbox.status(path: path).ready)
        let wrapped = try await sandbox.wrap(
            await ShellEnvironment(resources: nil).command("python", ["-c", "import pandas; print(pandas.__version__)"]), harness: "python",
            workspace: nil, readOnly: [], skills: nil)
        #expect(try await SeatbeltSandbox.run(wrapped, timeout: 60).stdout.trimmingCharacters(in: .whitespacesAndNewlines) == SeatbeltSandbox.pandas)
        try? FileManager.default.removeItem(at: data)
    }
}

/// The installed harnesses started inside the Swift sandbox, with capabilities in host mode.
/// Uses a temporary data folder (no logins), so it only lists models and never runs a turn.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["VULCANUS_LIVE"] == "1"))
struct LiveConfinedHarnessTests {
    @Test(.enabled(if: builtApp != nil)) func installedHarnessesStartInsideTheSandbox() async throws {
        let app = try #require(builtApp)
        let data = try shortDataDirectory()
        let resources = data.appending(path: "resources")
        try FileManager.default.createDirectory(at: resources, withIntermediateDirectories: true)
        let workspace = try shortDataDirectory()
        let paths = AppPaths(data: data, resources: resources, checkout: AppPaths.developmentCheckout())
        let settings = SettingsStore(dataDirectory: data)
        try settings.save(cwd: workspace.path)
        let environment = ShellEnvironment(resources: resources)
        let supervisor = HostSupervisor(data: data, environment: environment, executable: app)
        try supervisor.start()
        let sandbox = SeatbeltSandbox(data: data, resources: resources, executable: app)
        let manager = HarnessManager(
            store: try ChatStore(url: nil), settings: settings, paths: paths, environment: environment, sandbox: sandbox, skills: NoSkills(),
            supervisor: supervisor)
        defer {
            manager.dispose()
            supervisor.stop()
        }
        let status = try await manager.prepareSandbox()
        #expect(status.ready, "\(status.reason ?? "")")
        print("LIVE capabilities: \(try await manager.listCapabilities().map { "\($0.id) available=\($0.available) \($0.reason ?? "")" })")
        print("LIVE mcp: \(try await manager.mcpStatus())")
        for info in await manager.listHarnesses() where info.installed {
            print("LIVE confined \(info.id.rawValue): version=\(info.version ?? "-") error=\(info.error ?? "-")")
            do {
                let models = try await manager.listModels(info.id).models
                print("LIVE confined \(info.id.rawValue) models: \(models.prefix(4).map(\.id))")
            } catch {
                print("LIVE confined \(info.id.rawValue) models failed: \(error.userMessage)")
            }
        }
    }
}

@Suite struct HostBridgeCopiesTests {
    @Test func eachCopyOfTheAppHasItsOwnSocket() {
        let data = URL(filePath: "/tmp/vb-x", directoryHint: .isDirectory)
        #expect(HostSupervisor.socketPath(data: data, pid: 41) != HostSupervisor.socketPath(data: data, pid: 42))
        #expect(HostSupervisor.socketPath(data: data).hasSuffix("bridge/bridge-\(getpid()).sock"))
    }

    @Test func startingClearsSocketsOfCopiesThatAreGoneButNotOfLiveOnes() throws {
        let data = try shortDataDirectory()
        defer { try? FileManager.default.removeItem(at: data) }
        let directory = data.appending(path: "bridge").path
        try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
        // A pid that cannot be running, the old shared socket, and a live process (launchd, pid 1).
        for name in ["bridge-999999.sock", "bridge.sock", "bridge-1.sock"] {
            FileManager.default.createFile(atPath: "\(directory)/\(name)", contents: Data())
        }
        HostSupervisor.removeStaleSockets(in: directory)
        let left = try FileManager.default.contentsOfDirectory(atPath: directory).sorted()
        #expect(left == ["bridge-1.sock"])
    }

    @Test func aRemovedSocketComesBackBeforeTheNextRun() throws {
        let data = try shortDataDirectory()
        defer { try? FileManager.default.removeItem(at: data) }
        let supervisor = HostSupervisor(data: data, environment: ShellEnvironment(resources: nil, path: "/usr/bin:/bin"))
        try supervisor.start()
        defer { supervisor.stop() }
        unlink(supervisor.socket)
        supervisor.ensureListening()
        #expect(FileManager.default.fileExists(atPath: supervisor.socket))
        supervisor.register("echo", HostLaunch(command: "/bin/echo", args: ["back"], cwd: nil))
        #expect(try talk(to: supervisor.socket, id: "echo") == "back\n")
    }
}
