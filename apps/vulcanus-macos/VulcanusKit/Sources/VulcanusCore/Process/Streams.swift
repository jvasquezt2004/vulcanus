import Darwin
import Foundation

extension FileHandle {
    /// Chunks read on a dedicated thread until end of file. Reading stops early if the
    /// consumer goes away.
    public func chunks() -> AsyncStream<Data> {
        let fd = fileDescriptor
        return AsyncStream(bufferingPolicy: .unbounded) { continuation in
            let reader = Thread {
                var buffer = [UInt8](repeating: 0, count: 64 * 1024)
                while true {
                    let count = buffer.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
                    if count > 0 {
                        if case .terminated = continuation.yield(Data(buffer[0..<count])) { break }
                    } else if count == 0 || errno != EINTR {
                        break
                    }
                }
                continuation.finish()
            }
            reader.name = "vulcanus.reader.\(fd)"
            reader.start()
        }
    }

    /// Writes all bytes on a background thread and closes the handle. Errors (a child that
    /// stopped reading) are ignored, as the Rust host does.
    public func writeAllAndClose(_ data: Data) {
        let handle = self
        Thread.detachNewThread {
            try? handle.write(contentsOf: data)
            try? handle.close()
        }
    }
}

/// Splits a byte stream at `\n`, keeping incomplete UTF-8 at chunk boundaries intact.
public struct LineSplitter: Sendable {
    private var pending = Data()

    public init() {}

    /// Complete lines (without the terminator) contained in `chunk`.
    public mutating func push(_ chunk: Data) -> [Data] {
        pending.append(chunk)
        var lines: [Data] = []
        while let newline = pending.firstIndex(of: 0x0A) {
            lines.append(pending[pending.startIndex..<newline])
            pending = Data(pending[pending.index(after: newline)...])
        }
        return lines
    }

    /// The unterminated last line, if any.
    public mutating func finish() -> Data? {
        defer { pending = Data() }
        return pending.isEmpty ? nil : pending
    }
}

/// Newline-delimited JSON objects. Lines that are not objects (banners, logs) are skipped.
public func jsonLines(_ handle: FileHandle) -> AsyncStream<JSONValue> {
    AsyncStream { continuation in
        let task = Task {
            var splitter = LineSplitter()
            for await chunk in handle.chunks() {
                for line in splitter.push(chunk) {
                    if let value = parseJSONLine(line) { continuation.yield(value) }
                }
            }
            if let last = splitter.finish(), let value = parseJSONLine(last) { continuation.yield(value) }
            continuation.finish()
        }
        continuation.onTermination = { _ in task.cancel() }
    }
}

public func parseJSONLine(_ bytes: Data) -> JSONValue? {
    let line = String(decoding: bytes, as: UTF8.self)
    let trimmed = line.drop { $0.isWhitespace }
    guard trimmed.first == "{" else { return nil }
    return try? JSONValue.parse(String(trimmed))
}

/// The last six lines of `value`, the part of a failing CLI's stderr worth showing.
public func tail(_ value: String) -> String {
    let lines = value.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "\n", omittingEmptySubsequences: false)
    return lines.suffix(6).joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
}

/// Reads a whole stream, failing once it exceeds `limit` bytes.
func readBounded(_ handle: FileHandle, limit: Int?) async throws -> Data {
    var out = Data()
    for await chunk in handle.chunks() {
        if let limit, out.count + chunk.count > limit { throw VulcanusError("Context too large") }
        out.append(chunk)
    }
    return out
}

/// The tail of a stream, keeping only the last 4000 bytes while reading.
func stderrTail(_ handle: FileHandle) async -> String {
    var out = Data()
    for await chunk in handle.chunks() {
        out.append(chunk)
        if out.count > 4000 { out = Data(out.suffix(4000)) }
    }
    return tail(String(decoding: out, as: UTF8.self))
}
