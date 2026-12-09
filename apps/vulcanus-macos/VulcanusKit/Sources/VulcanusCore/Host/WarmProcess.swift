import Darwin
import Foundation

/// Seconds an unattached warm process is kept (`VULCANUS_WARM_SECONDS`, default 600; 0 turns warm
/// processes off).
func warmSeconds(_ environment: [String: String] = ProcessInfo.processInfo.environment) -> Double {
    environment["VULCANUS_WARM_SECONDS"].flatMap { Double($0.trimmingCharacters(in: .whitespaces)) }.map { max(0, $0) } ?? 600
}

/// What makes two launches the same process: everything that reaches it. A `--config` file is
/// compared by content, because the router's config is written to a new path every turn.
func warmKey(_ id: String, _ launch: HostLaunch, extra: [String]) -> String {
    var args: [String] = []
    var all = (launch.args + extra).makeIterator()
    while let arg = all.next() {
        args.append(arg)
        if arg == "--config", let path = all.next() {
            args.append((try? String(contentsOfFile: path, encoding: .utf8)) ?? path)
        }
    }
    let env = launch.env.sorted { $0.key < $1.key }.map { JSONValue.array([.string($0.key), .string($0.value)]) }
    let key: JSONValue = [
        .string(id), .string(launch.command), .array(args.map(JSONValue.string)), JSONValue(launch.cwd), .array(env),
    ]
    return key.jsonString
}

/// A kept MCP server process and the one connection attached to it (mirrors `Warm` in host.rs).
///
/// Messages are framed by line (MCP stdio is newline-delimited JSON), so a client that disconnects
/// mid-message never leaves half a line in the server. Request ids from each connection are
/// rewritten to `w<session>:<original id>`, so a late answer to a connection that has gone is dropped
/// rather than delivered to the next one; requests still pending when a connection goes are cancelled.
final class WarmProcess: Sendable {
    let capability: String
    private let child: ChildProcess
    private let input: Int32
    private let writing = Locked(())
    private let state = Locked(State())

    private struct State {
        var session = 0
        /// The attached client socket. Written only while holding the lock, so a detached socket is
        /// never written to after its connection closes it.
        var client: Int32?
        /// The attached connection takes bridge frames (`BridgeFrame`) rather than raw lines.
        var framed = false
        var pending = Set<String>()
        var exited = false
    }

    init(capability: String, child: ChildProcess) {
        self.capability = capability
        self.child = child
        input = child.stdin!.fileDescriptor
        _ = fcntl(input, F_SETNOSIGPIPE, 1)
        let output = child.stdout!.fileDescriptor
        let thread = Thread { [self] in pump(output) }
        thread.name = "vulcanus.bridge.warm"
        thread.start()
    }

    var exited: Bool { state.withLock { $0.exited } }
    var attached: Bool { state.withLock { $0.client != nil } }

    /// Claims the process for a connection; `nil` while another one holds it.
    func attach(_ client: Int32, framed: Bool = false) -> Int? {
        state.withLock { state in
            guard state.client == nil, !state.exited else { return nil }
            _ = fcntl(client, F_SETNOSIGPIPE, 1)
            state.session += 1
            state.client = client
            state.framed = framed
            state.pending = []
            return state.session
        }
    }

    /// Serves an attached connection until it closes, then lets the process idle.
    func serve(_ client: Int32, session: Int) {
        var reader = LineReader(fd: client)
        while let line = reader.next() {
            guard send(line, session: session) else { break }
        }
        detach(session)
    }

    func kill() {
        state.withLock { $0.exited = true }
        child.killGroup()
    }

    private func write(_ data: Data) -> Bool {
        writing.withLock { _ in UnixSocket.writeAll(input, data) }
    }

    /// Forwards one client line to the server, rewriting request ids.
    private func send(_ line: Data, session: Int) -> Bool {
        var out = line
        if var message = try? JSONValue.parse(line), let object = message.object {
            if object["method"] != nil {
                if let id = object["id"] {
                    let tagged = "w\(session):\(id.jsonString)"
                    state.withLock { _ = $0.pending.insert(tagged) }
                    message["id"] = .string(tagged)
                }
                if object["method"]?.string == "notifications/cancelled", let id = message["params"].object?["requestId"] {
                    message["params"]["requestId"] = .string("w\(session):\(id.jsonString)")
                }
            }
            out = message.data()
        }
        if out.last != 0x0A { out.append(0x0A) }
        return write(out)
    }

    /// Routes one server line to the attached connection, restoring its request id.
    private func deliver(_ line: Data) {
        state.withLock { state in
            guard let client = state.client else { return }
            var out = line
            if var message = try? JSONValue.parse(line), let object = message.object {
                let prefix = "w\(state.session):"
                if object["method"] == nil {
                    // A response: only to the connection whose request it answers.
                    guard let tagged = object["id"]?.string, tagged.hasPrefix(prefix),
                        let original = try? JSONValue.parse(Data(tagged.dropFirst(prefix.count).utf8))
                    else { return }
                    state.pending.remove(tagged)
                    message["id"] = original
                    guard restoreSubscriptionID(&message, in: "result", prefix: prefix) != nil else { return }
                    out = message.data()
                    out.append(0x0A)
                } else {
                    // Notifications on a `subscriptions/listen` stream name the listen request by id.
                    switch restoreSubscriptionID(&message, in: "params", prefix: prefix) {
                    case nil: return
                    case true?:
                        out = message.data()
                        out.append(0x0A)
                    case false?: break
                    }
                }
            }
            UnixSocket.writeAll(client, state.framed ? BridgeFrame.encode(BridgeFrame.stdout, out) : out)
        }
    }

    private func detach(_ session: Int) {
        let pending: [String]? = state.withLock { state in
            guard state.session == session else { return nil }
            state.client = nil
            defer { state.pending = [] }
            return Array(state.pending)
        }
        guard let pending else { return }
        for id in pending {
            let cancel: JSONValue = [
                "jsonrpc": "2.0", "method": "notifications/cancelled",
                "params": ["requestId": .string(id), "reason": "The client disconnected"],
            ]
            var data = cancel.data()
            data.append(0x0A)
            guard write(data) else { break }
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + warmSeconds()) { [self] in
            let idle = state.withLock { $0.session == session && $0.client == nil }
            if idle { kill() }
        }
    }

    /// Reads the server's stdout for its whole life.
    private func pump(_ output: Int32) {
        var reader = LineReader(fd: output)
        while let line = reader.next() { deliver(line) }
        state.withLock { state in
            state.exited = true
            // End the attached connection: its read returns and it detaches.
            if let client = state.client { shutdown(client, SHUT_RDWR) }
            state.client = nil
        }
    }
}

/// The `_meta` key with which a server stamps the `subscriptions/listen` request (MCP 2026-07-28)
/// on its acknowledgement, the notifications of that stream and its closing result.
let subscriptionIDKey = "io.modelcontextprotocol/subscriptionId"

/// Gives a server message's subscription stamp back the client's own request id: `true` when it
/// was restored, `false` when there is none, `nil` when it names an earlier connection's request
/// (the message must be dropped, like a late response).
func restoreSubscriptionID(_ message: inout JSONValue, in container: String, prefix: String) -> Bool? {
    guard let tagged = message[container]["_meta"][subscriptionIDKey].string, isWarmTag(tagged) else { return false }
    guard tagged.hasPrefix(prefix), let original = try? JSONValue.parse(Data(tagged.dropFirst(prefix.count).utf8)) else { return nil }
    message[container]["_meta"][subscriptionIDKey] = original
    return true
}

/// `w<session>:<original id>`, as `send` rewrites request ids.
func isWarmTag(_ value: String) -> Bool {
    guard value.first == "w", let colon = value.firstIndex(of: ":") else { return false }
    let digits = value[value.index(after: value.startIndex)..<colon]
    return !digits.isEmpty && digits.allSatisfy { $0.isASCII && $0.isNumber }
}

/// Complete lines (with their newline) from a blocking descriptor; a final unterminated line is dropped.
struct LineReader {
    let fd: Int32
    private var buffer = Data()
    private var chunk = [UInt8](repeating: 0, count: 64 * 1024)

    init(fd: Int32) { self.fd = fd }

    mutating func next() -> Data? {
        while true {
            if let newline = buffer.firstIndex(of: 0x0A) {
                let line = buffer[buffer.startIndex...newline]
                buffer = Data(buffer[(newline + 1)...])
                return Data(line)
            }
            let count = chunk.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { return nil }
            buffer.append(contentsOf: chunk[0..<count])
        }
    }
}
