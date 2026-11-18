import Foundation
import Synchronization

/// A long-lived newline-delimited JSON-RPC peer on a child process's stdio (Codex `app-server`).
/// Server requests are refused (the app never grants approvals); notifications go to subscribers.
public final class JSONRPCConnection: Sendable {
    private struct State {
        var nextID: Int64 = 1
        var pending: [Int64: CheckedContinuation<JSONValue, Error>] = [:]
        var listeners: [Int: AsyncStream<JSONValue>.Continuation] = [:]
        var nextListener = 1
        var closedReason: String?
        var closedWaiters: [CheckedContinuation<String, Never>] = []
        var exitReason: String?
        var stopped = false
    }

    private let child: ChildProcess
    private let state = Locked(State())
    private let writer = Locked(())

    /// Codex thread ids this server has started or resumed.
    public let threads = Locked(Set<String>())
    /// Resources that must outlive the server process (MCP configs it may reload, a skills
    /// snapshot it mounted). Released once the process group has stopped.
    public let retained = Locked<[any Sendable]>([])

    public init(_ command: Command) throws {
        child = try ChildProcess(command, stdin: .pipe, stdout: .pipe, stderr: .pipe)
        let stdout = child.stdout!
        let stderr = child.stderr!
        Task { [self] in
            async let detail = stderrTail(stderr)
            let exit = Task { [child, state] in
                let status = await child.wait()
                state.withLock { $0.exitReason = $0.exitReason ?? "Process exited (\(status))" }
                child.killGroup()
            }
            for await message in jsonLines(stdout) {
                await handle(message)
            }
            child.killGroup()
            await child.cleanup()
            _ = await exit.value
            let reason = state.withLock { state -> String in
                if state.stopped { return "Process stopped" }
                return state.exitReason ?? "Process closed stdout"
            }
            let tail = await detail
            close(reason: tail.isEmpty ? reason : tail)
        }
    }

    deinit {
        child.killGroup()
    }

    private func handle(_ message: JSONValue) async {
        if let method = message["method"].string {
            if message["id"].exists {
                try? send([
                    "id": message["id"],
                    "error": ["code": -32601, "message": .string("Unsupported request: \(method)")],
                ])
            } else {
                let listeners = state.withLock { Array($0.listeners.values) }
                for listener in listeners { listener.yield(message) }
            }
        } else if let id = message["id"].int {
            let waiter = state.withLock { $0.pending.removeValue(forKey: id) }
            if message["error"].exists {
                waiter?.resume(throwing: VulcanusError(message["error"]["message"].string ?? "Request failed"))
            } else {
                waiter?.resume(returning: message["result"].exists ? message["result"] : [:])
            }
        }
    }

    private func close(reason: String) {
        let (pending, listeners, waiters) = state.withLock { state in
            state.closedReason = reason
            defer {
                state.pending = [:]
                state.listeners = [:]
                state.closedWaiters = []
            }
            return (Array(state.pending.values), Array(state.listeners.values), state.closedWaiters)
        }
        retained.withLock { $0 = [] }
        pending.forEach { $0.resume(throwing: VulcanusError(reason)) }
        listeners.forEach { $0.finish() }
        waiters.forEach { $0.resume(returning: reason) }
    }

    public var isClosed: Bool { state.withLock { $0.closedReason != nil || $0.stopped } }

    /// Stops the process group; `closed()` resolves once it has stopped.
    public func kill() {
        state.withLock { $0.stopped = true }
        child.killGroup()
    }

    public func shutdown() async {
        kill()
        _ = await closed()
    }

    /// Why the connection ended, once it has.
    public func closed() async -> String {
        await withCheckedContinuation { continuation in
            let reason = state.withLock { state -> String? in
                if let reason = state.closedReason { return reason }
                state.closedWaiters.append(continuation)
                return nil
            }
            if let reason { continuation.resume(returning: reason) }
        }
    }

    private func send(_ message: JSONValue) throws {
        if let reason = state.withLock({ $0.closedReason }) { throw VulcanusError(reason) }
        var bytes = message.data()
        bytes.append(0x0A)
        try writer.withLock { _ in try child.stdin!.write(contentsOf: bytes) }
    }

    public func notify(_ method: String, _ params: JSONValue? = nil) throws {
        var message: JSONValue = ["method": .string(method)]
        if let params { message["params"] = params }
        try send(message)
    }

    /// Sends a request and waits up to 30 seconds for its result. Cancelling the calling task
    /// abandons the request.
    public func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        if isClosed { throw VulcanusError(await closed()) }
        let id = state.withLock { state -> Int64 in
            defer { state.nextID += 1 }
            return state.nextID
        }
        let abandon: @Sendable (Error) -> Void = { [state] error in
            state.withLock { $0.pending.removeValue(forKey: id) }?.resume(throwing: error)
        }
        return try await withDeadline(30, message: "Request timed out: \(method)") { [self] in
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { continuation in
                    let reason = state.withLock { state -> String? in
                        if let reason = state.closedReason { return reason }
                        state.pending[id] = continuation
                        return nil
                    }
                    if let reason {
                        continuation.resume(throwing: VulcanusError(reason))
                        return
                    }
                    do {
                        try send(["id": .int(id), "method": .string(method), "params": params])
                    } catch {
                        abandon(error)
                    }
                }
            } onCancel: {
                abandon(CancellationError())
            }
        }
    }

    /// Notifications received from now on, until the subscription is released or the
    /// connection closes.
    public func subscribe() -> AsyncStream<JSONValue> {
        let (stream, continuation) = AsyncStream<JSONValue>.makeStream()
        let id = state.withLock { state -> Int? in
            if state.closedReason != nil { return nil }
            defer { state.nextListener += 1 }
            state.listeners[state.nextListener] = continuation
            return state.nextListener
        }
        guard let id else {
            continuation.finish()
            return stream
        }
        continuation.onTermination = { [weak self] _ in
            _ = self?.state.withLock { $0.listeners.removeValue(forKey: id) }
        }
        return stream
    }
}
