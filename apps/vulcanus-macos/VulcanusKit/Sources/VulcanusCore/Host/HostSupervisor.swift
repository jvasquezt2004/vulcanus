import Darwin
import Foundation

/// Host-side supervisor for capabilities. Ported from `host.rs`.
///
/// The harness runs inside Seatbelt, and the kernel extends that policy to every process it
/// spawns, MCP servers and CLIs included, so a sandboxed `uv run` could not use a project's real
/// environment (or extras such as MLX). The app starts each capability itself instead, with the
/// user's environment; the harness only gets a small bridge command that connects to a private
/// Unix socket and forwards stdin/stdout. Agent-written scripts still run in the sandbox.
///
/// The bridge never names a command: it sends a capability id, and the supervisor looks up the
/// launch that discovery registered for that id.
public final class HostSupervisor: HostSupervising {
    /// Set for every host process (and, through the router, its downstream servers). ONNX Runtime, loaded by the
    /// model tools, the gateway's embeddings and image processing, otherwise writes a device ID and an event
    /// database into the user's home; it reads this only when the process starts. Same as the Tauri `HOST_ENV`.
    public static let hostEnvironment = ["ORT_DISABLE_TELEMETRY": "1"]

    /// Hidden subcommand of the app binary used as the stdio command given to harnesses.
    public static let subcommand = "__bridge"

    public let socket: String
    private let executable: String
    private let environment: ShellEnvironment
    private let launches = Locked<[String: HostLaunch]>([:])
    private let children = Locked<[Int: ChildProcess]>([:])
    /// Warm processes (the router, memory) by launch key: kept between turns.
    private let warm = Locked<[String: WarmProcess]>([:])
    private let listener = Locked<Int32?>(nil)
    private let nextConnection = Locked(0)

    /// One socket per running copy of the app (`bridge-<pid>.sock`): copies never take over, or
    /// delete, each other's bridge, and each serves the capabilities it registered itself.
    public static func socketPath(data: URL, pid: Int32 = getpid()) -> String {
        data.appending(path: "bridge/bridge-\(pid).sock").path
    }

    public init(data: URL, environment: ShellEnvironment, executable: URL? = Bundle.main.executableURL) {
        socket = Self.socketPath(data: data)
        self.environment = environment
        self.executable = executable?.path ?? CommandLine.arguments[0]
    }

    public var bridge: BridgeCommand? {
        BridgeCommand(executable: executable, socket: socket, subcommand: Self.subcommand)
    }

    public var socketDirectory: String? { parentPath(socket) }

    public func register(_ id: String, _ launch: HostLaunch) {
        launches.withLock { $0[id] = launch }
    }

    /// Starts accepting bridge connections. The socket exists before the first turn, so the
    /// sandbox profile can grant its exact path.
    public func start() throws {
        if listener.withLock({ $0 != nil }) { return }
        guard let directory = socketDirectory else { throw VulcanusError("Bridge socket has no parent directory") }
        do {
            try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory)
        } catch {
            throw VulcanusError("Cannot create host bridge directory: \(error.userMessage)")
        }
        Self.removeStaleSockets(in: directory)
        unlink(socket)
        let fd = try UnixSocket.listen(at: socket)
        // Only this user may connect; the sandbox profile grants this exact path.
        chmod(socket, 0o600)
        listener.withLock { $0 = fd }
        // The accept thread owns the descriptor; `stop()` wakes it with a dummy connection.
        let thread = Thread { [weak self, listener] in
            defer { Darwin.close(fd) }
            while true {
                let client = accept(fd, nil, nil)
                if client < 0 {
                    if errno == EINTR || errno == ECONNABORTED { continue }
                    return
                }
                guard let self, listener.withLock({ $0 == fd }) else {
                    Darwin.close(client)
                    return
                }
                let id = nextConnection.withLock { value -> Int in
                    value += 1
                    return value
                }
                Thread.detachNewThread { self.serve(client, id: id) }
            }
        }
        thread.name = "vulcanus.bridge.accept"
        thread.start()
    }

    /// Restarts the bridge when it is not listening or its socket is gone (something removed it),
    /// so a run never starts without its capabilities.
    public func ensureListening() {
        let listening = listener.withLock { $0 != nil }
        if listening && FileManager.default.fileExists(atPath: socket) { return }
        Log.warning("Host bridge was not listening; restarting it.")
        stop()
        do { try start() } catch { Log.error("Host bridge could not restart: \(error.userMessage)") }
    }

    /// Sockets left by copies of the app that are no longer running (and the old shared one).
    static func removeStaleSockets(in directory: String) {
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: directory) else { return }
        for name in names {
            let path = (directory as NSString).appendingPathComponent(name)
            if name == "bridge.sock" {
                unlink(path)
                continue
            }
            guard name.hasPrefix("bridge-"), name.hasSuffix(".sock"),
                let pid = Int32(name.dropFirst("bridge-".count).dropLast(".sock".count)), pid != getpid()
            else { continue }
            if kill(pid, 0) != 0 && errno == ESRCH { unlink(path) }
        }
    }

    /// Stops listening, kills running capabilities and removes the socket.
    public func stop() {
        let listening = listener.withLock { value -> Bool in
            defer { value = nil }
            return value != nil
        }
        if listening, let wake = try? UnixSocket.connect(to: socket) { Darwin.close(wake) }
        let running = children.withLock { children in
            defer { children = [:] }
            return Array(children.values)
        }
        running.forEach { $0.killGroup() }
        let kept = warm.withLock { warm in
            defer { warm = [:] }
            return Array(warm.values)
        }
        kept.forEach { $0.kill() }
        if listening { unlink(socket) }
    }

    deinit {
        stop()
    }

    private func serve(_ client: Int32, id: Int) {
        defer { Darwin.close(client) }
        guard let handshake = Self.readHandshake(client), let capability = handshake["id"].string else { return }
        let arguments = handshake["args"].array?.compactMap(\.string) ?? []
        // Framed connections (every bridge of this app) get stderr and the exit status too.
        let framed = handshake["framed"].bool == true
        func fail(_ message: String) {
            if framed {
                UnixSocket.writeAll(client, BridgeFrame.encode(BridgeFrame.stderr, Data((message + "\n").utf8)) + BridgeFrame.status(1))
            } else {
                UnixSocket.writeAll(client, Data((message + "\n").utf8))
            }
        }
        guard let launch = launches.withLock({ $0[capability] }) else {
            fail("Unknown capability id")
            return
        }
        // Deliberately not cleared: this is the host process with the user's real environment
        // (HOME, credentials, uv config and installed extras), plus their login PATH.
        var command = Command(launch.command, launch.args + arguments, currentDirectory: launch.cwd)
        command.environment["PATH"] = Self.blockingPath(environment)
        for (key, value) in Self.hostEnvironment { command.environment[key] = value }
        for (key, value) in launch.env { command.environment[key] = value }
        if launch.warm && warmSeconds() > 0 {
            do {
                if let (process, session) = try attachWarm(capability, launch, arguments: arguments, command: command, client: client, framed: framed) {
                    process.serve(client, session: session)
                    return
                }
                // Busy with another turn: this connection gets a process of its own.
            } catch {
                Log.warning("Host bridge cannot start \(launch.command): \(error.userMessage)")
                fail("Cannot start capability: \(error.userMessage)")
                return
            }
        }
        let child: ChildProcess
        do {
            child = try ChildProcess(command, stdin: .pipe, stdout: .pipe, stderr: framed ? .pipe : .inherit)
        } catch {
            Log.warning("Host bridge cannot start \(launch.command): \(error.userMessage)")
            fail("Cannot start capability: \(error.userMessage)")
            return
        }
        children.withLock { $0[id] = child }
        let input = child.stdin!
        Thread.detachNewThread {
            UnixSocket.copy(from: client, to: input.fileDescriptor)
            try? input.close()
        }
        if framed {
            let sink = FramedSink(client)
            let errors = DispatchSemaphore(value: 0)
            let stderr = child.stderr!.fileDescriptor
            Thread.detachNewThread {
                sink.pump(from: stderr, channel: BridgeFrame.stderr)
                errors.signal()
            }
            sink.pump(from: child.stdout!.fileDescriptor, channel: BridgeFrame.stdout)
            errors.wait()
            // Both outputs are closed: the process has ended (or closed them, which a CLI never does).
            let status = Locked<Int32>(0)
            let reaped = DispatchSemaphore(value: 0)
            Task.detached {
                let exit = await child.wait()
                status.withLock { $0 = exit.code ?? 128 + (exit.signal ?? 0) }
                reaped.signal()
            }
            reaped.wait()
            sink.send(BridgeFrame.status(status.withLock { $0 }))
        } else {
            UnixSocket.copy(from: child.stdout!.fileDescriptor, to: client)
        }
        shutdown(client, SHUT_RDWR)
        _ = children.withLock { $0.removeValue(forKey: id) }
        child.killGroup()
    }

    /// Attaches a connection to the warm process for this launch, starting one if there is none.
    /// `nil` when it is busy with another connection.
    private func attachWarm(_ id: String, _ launch: HostLaunch, arguments: [String], command: Command, client: Int32, framed: Bool) throws -> (WarmProcess, Int)? {
        let key = warmKey(id, launch, extra: arguments)
        if let existing = warm.withLock({ $0[key] }), !existing.exited {
            return existing.attach(client, framed: framed).map { (existing, $0) }
        }
        let child = try ChildProcess(command, stdin: .pipe, stdout: .pipe, stderr: .inherit)
        let process = WarmProcess(capability: id, child: child)
        // One warm process per capability: a changed launch (settings, enabled tools) replaces it.
        let replaced = warm.withLock { table -> [WarmProcess] in
            let stale = table.filter { $0.key != key && $0.value.capability == id }.map(\.key)
            var replaced = stale.compactMap { table.removeValue(forKey: $0) }
            if let previous = table.updateValue(process, forKey: key) { replaced.append(previous) }
            return replaced
        }
        replaced.filter { !$0.attached }.forEach { $0.kill() }
        return process.attach(client, framed: framed).map { (process, $0) }
    }

    /// One-shot host execution for a capability's startup context.
    public func runOnce(_ id: String, extra: [String], timeout: Double) async throws -> String {
        guard let launch = launches.withLock({ $0[id] }) else { throw VulcanusError("No host launch registered for \(id)") }
        var command = Command(launch.command, launch.args + extra, currentDirectory: launch.cwd)
        command.environment["PATH"] = await environment.path()
        for (key, value) in Self.hostEnvironment { command.environment[key] = value }
        for (key, value) in launch.env { command.environment[key] = value }
        do {
            return try await capture(command, timeout: timeout).stdout
        } catch let error as VulcanusError where error.message == "Timed out" {
            throw VulcanusError("\(id) startup context timed out")
        } catch let error as VulcanusError {
            throw VulcanusError("Cannot run \(id) on the host: \(error.message)")
        }
    }

    /// The login PATH from a plain thread (the environment resolves it once, asynchronously).
    private static func blockingPath(_ environment: ShellEnvironment) -> String {
        let result = Locked<String?>(nil)
        let done = DispatchSemaphore(value: 0)
        Task {
            let path = await environment.path()
            result.withLock { $0 = path }
            done.signal()
        }
        done.wait()
        return result.withLock { $0 } ?? (ProcessInfo.processInfo.environment["PATH"] ?? "/usr/bin:/bin")
    }

    /// The JSON handshake line (`{"id":…,"args":[…]}`), at most 64 KiB.
    static func readHandshake(_ fd: Int32) -> JSONValue? {
        var line = Data()
        var byte: UInt8 = 0
        while line.count < 64 * 1024 {
            let count = read(fd, &byte, 1)
            if count < 0 && errno == EINTR { continue }
            guard count == 1 else { return nil }
            if byte == 0x0A { break }
            line.append(byte)
        }
        return try? JSONValue.parse(line)
    }

    // MARK: - Bridge client

    /// The process the harness starts inside the sandbox: connect, send the handshake, proxy stdio.
    public static func bridge(socket: String, id: String, arguments: [String]) throws -> Int32 {
        let fd = try UnixSocket.connect(to: socket)
        defer { Darwin.close(fd) }
        var handshake = (["id": .string(id), "args": .array(arguments.map(JSONValue.string)), "framed": true] as JSONValue).data()
        handshake.append(0x0A)
        guard UnixSocket.writeAll(fd, handshake) else { throw VulcanusError("Cannot send the bridge handshake") }
        Thread.detachNewThread {
            UnixSocket.copy(from: STDIN_FILENO, to: fd)
            shutdown(fd, SHUT_WR)
        }
        var reader = BridgeFrame.Reader(fd: fd)
        while let (channel, payload) = reader.next() {
            switch channel {
            case BridgeFrame.stdout: UnixSocket.writeAll(STDOUT_FILENO, payload)
            case BridgeFrame.stderr: UnixSocket.writeAll(STDERR_FILENO, payload)
            case BridgeFrame.exit where payload.count == 4:
                return payload.withUnsafeBytes { Int32(bigEndian: $0.loadUnaligned(as: Int32.self)) }
            default: continue
            }
        }
        // An MCP server's connection ends without a status.
        return 0
    }
}

/// The bridge's framing (handshake `"framed": true`), so a CLI's errors and exit status reach the
/// agent: `[channel][UInt32 big-endian length][payload]`, channel 1 stdout, 2 stderr and 3 the exit
/// status (an Int32, big-endian), sent last. Mirrors `host.rs`.
enum BridgeFrame {
    static let stdout: UInt8 = 1
    static let stderr: UInt8 = 2
    static let exit: UInt8 = 3

    static func encode(_ channel: UInt8, _ payload: Data) -> Data {
        var data = Data([channel])
        withUnsafeBytes(of: UInt32(payload.count).bigEndian) { data.append(contentsOf: $0) }
        data.append(payload)
        return data
    }

    static func status(_ code: Int32) -> Data {
        encode(exit, withUnsafeBytes(of: code.bigEndian) { Data($0) })
    }

    /// Complete frames from a blocking descriptor; `nil` once it ends.
    struct Reader {
        let fd: Int32

        mutating func next() -> (UInt8, Data)? {
            guard let header = read(5) else { return nil }
            let length = header[1...4].reduce(0) { $0 << 8 | Int($1) }
            guard let payload = read(length) else { return nil }
            return (header[0], payload)
        }

        private func read(_ count: Int) -> Data? {
            var data = Data(count: count)
            var done = 0
            while done < count {
                let got = data.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress! + done, count - done) }
                if got < 0 && errno == EINTR { continue }
                guard got > 0 else { return nil }
                done += got
            }
            return data
        }
    }
}

/// Frames written to one bridge connection from several threads, never interleaved.
final class FramedSink: Sendable {
    private let fd: Int32
    private let lock = Locked(())

    init(_ fd: Int32) {
        self.fd = fd
        _ = fcntl(fd, F_SETNOSIGPIPE, 1)
    }

    @discardableResult
    func send(_ frame: Data) -> Bool {
        lock.withLock { _ in UnixSocket.writeAll(fd, frame) }
    }

    /// Copies a descriptor to the connection as frames of one channel until it ends.
    func pump(from source: Int32, channel: UInt8) {
        var buffer = [UInt8](repeating: 0, count: 64 * 1024)
        while true {
            let count = buffer.withUnsafeMutableBytes { Darwin.read(source, $0.baseAddress, $0.count) }
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { return }
            guard send(BridgeFrame.encode(channel, Data(buffer[0..<count]))) else { return }
        }
    }
}

/// Blocking Unix-domain socket helpers.
enum UnixSocket {
    static func address(_ path: String) throws -> sockaddr_un {
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        let capacity = MemoryLayout.size(ofValue: address.sun_path)
        guard bytes.count < capacity else { throw VulcanusError("Socket path is too long (\(bytes.count) bytes): \(path)") }
        withUnsafeMutableBytes(of: &address.sun_path) { buffer in
            buffer.copyBytes(from: bytes)
            buffer[bytes.count] = 0
        }
        return address
    }

    static func listen(at path: String) throws -> Int32 {
        var address = try address(path)
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw VulcanusError("Cannot create the bridge socket: \(String(cString: strerror(errno)))") }
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        let length = socklen_t(MemoryLayout<sockaddr_un>.size)
        let bound = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, length) } }
        guard bound == 0, Darwin.listen(fd, 64) == 0 else {
            let reason = String(cString: strerror(errno))
            Darwin.close(fd)
            throw VulcanusError("Host bridge cannot listen on \(path): \(reason)")
        }
        return fd
    }

    static func connect(to path: String) throws -> Int32 {
        var address = try address(path)
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw VulcanusError(String(cString: strerror(errno))) }
        _ = fcntl(fd, F_SETNOSIGPIPE, 1)
        let length = socklen_t(MemoryLayout<sockaddr_un>.size)
        let connected = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, length) } }
        guard connected == 0 else {
            let reason = String(cString: strerror(errno))
            Darwin.close(fd)
            throw VulcanusError("Cannot reach the host bridge at \(path): \(reason)")
        }
        return fd
    }

    @discardableResult
    static func writeAll(_ fd: Int32, _ data: Data) -> Bool {
        data.withUnsafeBytes { buffer in
            var offset = 0
            while offset < buffer.count {
                let written = write(fd, buffer.baseAddress! + offset, buffer.count - offset)
                if written < 0 {
                    if errno == EINTR { continue }
                    return false
                }
                offset += written
            }
            return true
        }
    }

    /// Copies until end of file or an error on either side.
    static func copy(from source: Int32, to destination: Int32) {
        _ = fcntl(destination, F_SETNOSIGPIPE, 1)
        var buffer = [UInt8](repeating: 0, count: 64 * 1024)
        while true {
            let count = buffer.withUnsafeMutableBytes { read(source, $0.baseAddress, $0.count) }
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { return }
            guard writeAll(destination, Data(buffer[0..<count])) else { return }
        }
    }
}
