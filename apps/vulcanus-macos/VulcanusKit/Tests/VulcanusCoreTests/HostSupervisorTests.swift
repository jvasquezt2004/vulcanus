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
/// A framed bridge exchange (what the app's own bridge does): stdout, stderr and the exit status.
func talkFramed(to socket: String, id: String, args: [String] = [], input: String = "") throws -> (stdout: String, stderr: String, status: Int32?) {
    let fd = try UnixSocket.connect(to: socket)
    defer { close(fd) }
    var handshake = (["id": .string(id), "args": .array(args.map(JSONValue.string)), "framed": true] as JSONValue).data()
    handshake.append(0x0A)
    UnixSocket.writeAll(fd, handshake + Data(input.utf8))
    shutdown(fd, SHUT_WR)
    var out = Data(), err = Data()
    var status: Int32?
    var reader = BridgeFrame.Reader(fd: fd)
    while let (channel, payload) = reader.next() {
        switch channel {
        case BridgeFrame.stdout: out.append(payload)
        case BridgeFrame.stderr: err.append(payload)
        case BridgeFrame.exit: status = payload.withUnsafeBytes { Int32(bigEndian: $0.loadUnaligned(as: Int32.self)) }
        default: break
        }
    }
    return (String(decoding: out, as: UTF8.self), String(decoding: err, as: UTF8.self), status)
}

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

    /// A line-echoing stand-in for an MCP server: answers every request with its own pid, `late`
    /// after 300 ms, and acknowledges `subscriptions/listen` stamped with its id (same as host.rs).
    static let fakeServer = #"""
        while IFS= read -r line; do
          id=$(printf '%s' "$line" | sed -nE 's/.*"id":("[^"]*"|[0-9]+).*/\1/p')
          [ -z "$id" ] && continue
          case "$line" in
            *'"late"'*) (sleep 0.3; echo "{\"jsonrpc\":\"2.0\",\"id\":$id,\"result\":{\"late\":true}}") & ;;
            *'"subscriptions/listen"'*) echo "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/subscriptions/acknowledged\",\"params\":{\"_meta\":{\"io.modelcontextprotocol/subscriptionId\":$id}}}" ;;
            *) echo "{\"jsonrpc\":\"2.0\",\"id\":$id,\"result\":{\"pid\":$$}}" ;;
          esac
        done
        """#

    /// One bridge connection that stays open, for request/answer exchanges.
    final class Connection {
        let fd: Int32
        var reader: LineReader
        init(_ socket: String, id: String) throws {
            fd = try UnixSocket.connect(to: socket)
            var timeout = timeval(tv_sec: 0, tv_usec: 700_000)
            setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
            reader = LineReader(fd: fd)
            var handshake = (["id": .string(id), "args": []] as JSONValue).data()
            handshake.append(0x0A)
            UnixSocket.writeAll(fd, handshake)
        }
        func request(_ id: Int, _ method: String) {
            UnixSocket.writeAll(fd, Data(#"{"jsonrpc":"2.0","id":\#(id),"method":"\#(method)"}"#.utf8 + [0x0A]))
        }
        func reply() -> JSONValue? { reader.next().flatMap { try? JSONValue.parse($0) } }
        func close() { Darwin.close(fd) }
    }

    @Test func warmProcessesOutliveAConnectionAndNeverLeakAnswersBetweenThem() async throws {
        let supervisor = HostSupervisor(data: try shortDataDirectory(), environment: ShellEnvironment(resources: nil, path: "/usr/bin:/bin"))
        try supervisor.start()
        defer { supervisor.stop() }
        supervisor.register("memory", HostLaunch(command: "/bin/sh", args: ["-c", Self.fakeServer], cwd: nil, warm: true))

        let first = try Connection(supervisor.socket, id: "memory")
        first.request(1, "ping")
        let answer = try #require(first.reply())
        #expect(answer["id"] == 1, "the client sees its own id, not the rewritten one")
        let pid = answer["result"]["pid"]
        first.request(2, "late")
        first.close()  // gone before the late answer

        let second = try Connection(supervisor.socket, id: "memory")
        defer { second.close() }
        second.request(2, "ping")
        let again = try #require(second.reply())
        #expect(again["id"] == 2)
        #expect(again["result"]["pid"] == pid, "the same process served the second connection")
        #expect(second.reply() == nil, "the first connection's late answer is dropped")

        // Busy: a concurrent connection gets a process of its own.
        let third = try Connection(supervisor.socket, id: "memory")
        defer { third.close() }
        third.request(1, "ping")
        #expect(try #require(third.reply())["result"]["pid"] != pid)
    }

    /// MCP 2026-07-28 stamps a listen stream's notifications with the listen request's id: the
    /// client must get its own id back, or it never sees the acknowledgement (OpenCode then drops
    /// the server's tools).
    @Test func warmProcessesRestoreTheSubscriptionIdOnListenNotifications() async throws {
        let supervisor = HostSupervisor(data: try shortDataDirectory(), environment: ShellEnvironment(resources: nil, path: "/usr/bin:/bin"))
        try supervisor.start()
        defer { supervisor.stop() }
        supervisor.register("memory", HostLaunch(command: "/bin/sh", args: ["-c", Self.fakeServer], cwd: nil, warm: true))
        let connection = try Connection(supervisor.socket, id: "memory")
        defer { connection.close() }
        connection.request(7, "subscriptions/listen")
        let ack = try #require(connection.reply())
        #expect(ack["method"] == "notifications/subscriptions/acknowledged")
        #expect(ack["params"]["_meta"]["io.modelcontextprotocol/subscriptionId"] == 7)
    }

    @Test func subscriptionStampsOfEarlierConnectionsAreDropped() throws {
        func stamped(_ id: JSONValue) -> JSONValue { ["method": "notifications/tools/list_changed", "params": ["_meta": [.init(stringLiteral: subscriptionIDKey): id]]] }
        var mine = stamped("w2:\"abc\"")
        #expect(restoreSubscriptionID(&mine, in: "params", prefix: "w2:") == true)
        #expect(mine["params"]["_meta"][subscriptionIDKey] == "abc")
        var earlier = stamped("w1:5")
        #expect(restoreSubscriptionID(&earlier, in: "params", prefix: "w2:") == nil)
        var plain = stamped("weekly")
        #expect(restoreSubscriptionID(&plain, in: "params", prefix: "w2:") == false)
        var none: JSONValue = ["method": "notifications/message", "params": ["level": "info"]]
        #expect(restoreSubscriptionID(&none, in: "params", prefix: "w2:") == false)
    }

    /// Agents must see a CLI's errors and exit status, not only its stdout.
    @Test func framedConnectionsCarryStderrAndTheExitStatus() async throws {
        let supervisor = HostSupervisor(data: try shortDataDirectory(), environment: ShellEnvironment(resources: nil, path: "/usr/bin:/bin"))
        try supervisor.start()
        defer { supervisor.stop() }
        supervisor.register("cli", HostLaunch(command: "/bin/sh", args: ["-c", "cat; echo out; echo err >&2; exit 3"], cwd: nil))
        let result = try talkFramed(to: supervisor.socket, id: "cli", input: "in\n")
        #expect(result.stdout == "in\nout\n")
        #expect(result.stderr == "err\n")
        #expect(result.status == 3)
        let unknown = try talkFramed(to: supervisor.socket, id: "nope")
        #expect(unknown.stderr == "Unknown capability id\n")
        #expect(unknown.status == 1)
        // A warm MCP server answers in stdout frames.
        supervisor.register("memory", HostLaunch(command: "/bin/sh", args: ["-c", Self.fakeServer], cwd: nil, warm: true))
        let fd = try UnixSocket.connect(to: supervisor.socket)
        defer { close(fd) }
        var handshake = (["id": "memory", "args": [], "framed": true] as JSONValue).data()
        handshake.append(0x0A)
        UnixSocket.writeAll(fd, handshake + Data(#"{"jsonrpc":"2.0","id":4,"method":"ping"}"#.utf8 + [0x0A]))
        var reader = BridgeFrame.Reader(fd: fd)
        let frame = reader.next()
        let (channel, payload) = try #require(frame)
        #expect(channel == BridgeFrame.stdout)
        #expect(try JSONValue.parse(payload)["id"] == 4)
    }

    @Test func warmKeysCompareTheConfigByContent() throws {
        let dir = try temporaryDirectory()
        let (a, b, c) = (dir.appending(path: "a.json").path, dir.appending(path: "b.json").path, dir.appending(path: "c.json").path)
        try #"{"mcpServers":{}}"#.write(toFile: a, atomically: true, encoding: .utf8)
        try #"{"mcpServers":{}}"#.write(toFile: b, atomically: true, encoding: .utf8)
        try #"{"mcpServers":{"x":{}}}"#.write(toFile: c, atomically: true, encoding: .utf8)
        func launch(_ path: String, env: [String: String] = [:]) -> HostLaunch {
            HostLaunch(command: "/bin/gateway", args: ["--config", path], cwd: nil, env: env, warm: true)
        }
        #expect(warmKey("r", launch(a), extra: []) == warmKey("r", launch(b), extra: []))
        #expect(warmKey("r", launch(a), extra: []) != warmKey("r", launch(c), extra: []))
        #expect(warmKey("r", launch(a), extra: []) != warmKey("r", launch(a, env: ["DESERT_ANT_API_KEY": "k"]), extra: []))
        #expect(warmSeconds(["VULCANUS_WARM_SECONDS": "0"]) == 0)
        #expect(warmSeconds([:]) == 600)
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
