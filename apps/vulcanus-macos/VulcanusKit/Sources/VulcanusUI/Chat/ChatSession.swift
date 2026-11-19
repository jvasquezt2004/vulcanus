import Foundation
import Observation
import VulcanusCore

/// The conversation on screen. Turns `ChatEvent`s into AI SDK `UIMessage` parts exactly as the
/// Tauri app's `ChunkMapper` and `useChat` do, so transcripts stay interchangeable.
@MainActor
@Observable
final class ChatSession {
    enum Status: Equatable {
        case idle
        /// A turn is running; the id cancels it.
        case running(runID: String)
        /// The last turn failed. The message is shown, not saved.
        case failed(String)
    }

    let id: String
    private(set) var messages: [ChatMessage]
    private(set) var status: Status = .idle

    /// The text or reasoning part currently receiving deltas.
    private var open: (kind: OpenKind, id: String, index: Int)?
    private var warnings = 0

    private enum OpenKind { case text, reasoning }

    init(id: String = UUID().uuidString.lowercased(), messages: [ChatMessage] = []) {
        self.id = id
        self.messages = messages
    }

    var isRunning: Bool {
        if case .running = status { return true }
        return false
    }

    var failure: String? {
        if case .failed(let message) = status { return message }
        return nil
    }

    var runID: String? {
        if case .running(let id) = status { return id }
        return nil
    }

    /// Adds the user's message and an empty assistant reply that the run will fill.
    func begin(prompt: String, runID: String) {
        messages.append(ChatMessage(role: .user, parts: [.text(prompt)]))
        messages.append(ChatMessage(role: .assistant, parts: [.stepStart]))
        open = nil
        warnings = 0
        status = .running(runID: runID)
    }

    /// Applies one event to the reply being streamed.
    func apply(_ event: ChatEvent) {
        guard isRunning, var reply = messages.last, reply.role == .assistant else { return }
        defer { messages[messages.count - 1] = reply }
        switch event {
        case .textDelta(let id, let delta):
            append(.text, id: id, delta: delta, to: &reply)
        case .reasoningDelta(let id, let delta):
            append(.reasoning, id: id, delta: delta, to: &reply)
        case .toolCall(let id, let name, let input):
            close(&reply)
            let part = ToolPart(toolCallID: id, toolName: name, state: .inputAvailable, input: input)
            if let index = toolIndex(id, in: reply) {
                reply.parts[index] = .tool(part)
            } else {
                reply.parts.append(.tool(part))
            }
        case .toolResult(let id, let output, let isError):
            guard let index = toolIndex(id, in: reply), case .tool(var part) = reply.parts[index] else { return }
            if isError {
                part.state = .outputError
                part.errorText = stringify(output)
            } else {
                part.state = .outputAvailable
                part.output = output
            }
            reply.parts[index] = .tool(part)
        case .warning(let message):
            // Each warning is its own text part; a shared id would merge them.
            close(&reply)
            warnings += 1
            reply.parts.append(.text("Warning: \(message)\n\n"))
        case .finish:
            close(&reply)
            status = .idle
        case .error(let message):
            close(&reply)
            status = .failed(message)
        case .session:
            break
        }
    }

    private func append(_ kind: OpenKind, id: String, delta: String, to reply: inout ChatMessage) {
        if let open, open.kind != kind || open.id != id { close(&reply) }
        if let open {
            switch reply.parts[open.index] {
            case .text(let text, _): reply.parts[open.index] = .text(text + delta, streaming: true)
            case .reasoning(let text, _): reply.parts[open.index] = .reasoning(text + delta, streaming: true)
            default: break
            }
        } else {
            reply.parts.append(kind == .text ? .text(delta, streaming: true) : .reasoning(delta, streaming: true))
            open = (kind, id, reply.parts.count - 1)
        }
    }

    private func close(_ reply: inout ChatMessage) {
        guard let open else { return }
        switch reply.parts[open.index] {
        case .text(let text, _): reply.parts[open.index] = .text(text)
        case .reasoning(let text, _): reply.parts[open.index] = .reasoning(text)
        default: break
        }
        self.open = nil
    }

    private func toolIndex(_ id: String, in reply: ChatMessage) -> Int? {
        reply.parts.firstIndex { if case .tool(let part) = $0 { part.toolCallID == id } else { false } }
    }
}

/// Text for a tool's output: strings as they are, anything else as indented JSON.
func stringify(_ value: JSONValue) -> String {
    if case .string(let text) = value { return text }
    if value.isNull { return "" }
    return String(decoding: value.data(pretty: true), as: UTF8.self)
}
