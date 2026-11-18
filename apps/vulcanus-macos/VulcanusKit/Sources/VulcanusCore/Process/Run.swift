import Foundation

public struct Capture: Sendable {
    public var stdout: String
    public var stderr: String
    public var code: Int32?
}

/// Runs a command to completion, collecting its output. Throws on timeout or task cancellation;
/// the process group is killed in every case. With a `limit`, stderr is discarded and stdout
/// beyond `limit` bytes is an error.
public func capture(_ command: Command, timeout seconds: Double, limit: Int? = nil) async throws -> Capture {
    let child = try ChildProcess(command, stdin: .null, stdout: .pipe, stderr: .pipe)
    defer { child.killGroup() }
    do {
        let result = try await withDeadline(seconds, message: "Timed out") {
            // Reads block on their pipes; on timeout or cancellation, killing the group closes them.
            try await withTaskCancellationHandler {
                async let out = readBounded(child.stdout!, limit: limit)
                async let err: Data =
                    limit == nil
                    ? readBounded(child.stderr!, limit: nil)
                    : { _ = try? await readBounded(child.stderr!, limit: nil); return Data() }()
                async let status = child.wait()
                do {
                    let capture = Capture(
                        stdout: String(decoding: try await out, as: UTF8.self), stderr: String(decoding: try await err, as: UTF8.self),
                        code: await status.code)
                    try Task.checkCancellation()
                    return capture
                } catch {
                    // The pending reads and wait are awaited when this scope exits; stop the process first.
                    child.killGroup()
                    throw error
                }
            } onCancel: {
                child.killGroup()
            }
        }
        await child.cleanup()
        return result
    } catch {
        await child.cleanup()
        throw error
    }
}

/// Runs `operation`, throwing `VulcanusError(message)` if it does not finish within `seconds`,
/// and `CancellationError` if the calling task is cancelled.
public func withDeadline<T: Sendable>(_ seconds: Double, message: String, _ operation: @escaping @Sendable () async throws -> T) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask { try await operation() }
        group.addTask {
            try await Task.sleep(for: .seconds(seconds))
            throw VulcanusError(message)
        }
        defer { group.cancelAll() }
        guard let first = try await group.next() else { throw CancellationError() }
        return first
    }
}

/// Runs a harness turn: writes `input` to stdin, maps each JSON line of stdout to events and
/// emits them. Task cancellation stops the process quietly (no error). A failing exit reports the
/// tail of stderr when there is one.
public func stream(
    _ command: Command, input: String, map: @escaping @Sendable (JSONValue) -> [ChatEvent], emit: @escaping @Sendable (ChatEvent) -> Void
) async throws {
    let child = try ChildProcess(command, stdin: .pipe, stdout: .pipe, stderr: .pipe)
    child.stdin!.writeAllAndClose(Data(input.utf8))
    async let detail = stderrTail(child.stderr!)
    // When the CLI exits, children that outlive it (and may hold stdout open) are stopped,
    // so reading reaches end of file.
    let exit = Task {
        let status = await child.wait()
        child.killGroup()
        return status
    }
    let outcome: Result<Void, Error> = await withTaskCancellationHandler {
        for await line in jsonLines(child.stdout!) {
            if Task.isCancelled { return .success(()) }
            for event in map(line) { emit(event) }
        }
        if Task.isCancelled { return .success(()) }
        let status = await exit.value
        if status.success { return .success(()) }
        let code = status.code.map(String.init) ?? "signal"
        return .failure(VulcanusError("Process exited with code \(code)"))
    } onCancel: {
        child.killGroup()
    }
    await child.cleanup()
    let stderr = await detail
    if case .failure(let error) = outcome {
        throw stderr.isEmpty ? error : VulcanusError(stderr)
    }
}
