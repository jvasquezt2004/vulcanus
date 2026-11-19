import Foundation

// Mirrors `apps/vulcanus-ui/src/shared/chats.ts`.

/// A saved conversation, as listed in the chat history.
public struct ChatSummary: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    /// The first line of the first prompt.
    public var title: String
    public var harness: HarnessID
    public var cwd: String
    /// The model and effort of the latest turn; `nil` means the harness default.
    public var model: String?
    public var effort: String?
    /// Epoch milliseconds.
    public var createdAt: Int64
    public var updatedAt: Int64

    public init(
        id: String, title: String, harness: HarnessID, cwd: String, model: String? = nil, effort: String? = nil,
        createdAt: Int64, updatedAt: Int64
    ) {
        self.id = id
        self.title = title
        self.harness = harness
        self.cwd = cwd
        self.model = model
        self.effort = effort
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    public var updatedDate: Date { Date(timeIntervalSince1970: TimeInterval(updatedAt) / 1000) }
}

public enum MessageRole: String, Codable, Sendable, Hashable {
    case system
    case user
    case assistant
}

/// A tool call as the AI SDK stores it in a `dynamic-tool` part.
public struct ToolPart: Sendable, Hashable {
    public enum State: String, Sendable, Hashable {
        case inputStreaming = "input-streaming"
        case inputAvailable = "input-available"
        case outputAvailable = "output-available"
        case outputError = "output-error"
    }

    public var toolCallID: String
    public var toolName: String
    public var state: State
    public var input: JSONValue
    public var output: JSONValue
    public var errorText: String?

    public init(
        toolCallID: String, toolName: String, state: State, input: JSONValue = .null, output: JSONValue = .null,
        errorText: String? = nil
    ) {
        self.toolCallID = toolCallID
        self.toolName = toolName
        self.state = state
        self.input = input
        self.output = output
        self.errorText = errorText
    }

    public var isFinished: Bool { state == .outputAvailable || state == .outputError }
}

/// One part of a message, in the AI SDK `UIMessage` shape so transcripts stay interchangeable
/// with the Tauri app. Parts this app does not use are kept verbatim.
public enum MessagePart: Sendable, Hashable {
    case stepStart
    /// `streaming` is true while the text is still being received.
    case text(String, streaming: Bool = false)
    case reasoning(String, streaming: Bool = false)
    case tool(ToolPart)
    case other(JSONValue)

    public init(json: JSONValue) {
        let streaming = json["state"].string == "streaming"
        switch json["type"].string {
        case "step-start":
            self = .stepStart
        case "text":
            self = .text(json["text"].string ?? "", streaming: streaming)
        case "reasoning":
            self = .reasoning(json["text"].string ?? "", streaming: streaming)
        case "dynamic-tool":
            guard let id = json["toolCallId"].string, let name = json["toolName"].string,
                let state = json["state"].string.flatMap(ToolPart.State.init(rawValue:))
            else {
                self = .other(json)
                return
            }
            self = .tool(
                ToolPart(
                    toolCallID: id, toolName: name, state: state, input: json["input"], output: json["output"],
                    errorText: json["errorText"].string))
        default:
            self = .other(json)
        }
    }

    public var json: JSONValue {
        switch self {
        case .stepStart:
            return ["type": "step-start"]
        case .text(let text, let streaming):
            return ["type": "text", "text": .string(text), "state": streaming ? "streaming" : "done"]
        case .reasoning(let text, let streaming):
            return ["type": "reasoning", "text": .string(text), "state": streaming ? "streaming" : "done"]
        case .tool(let tool):
            var value: JSONValue = [
                "type": "dynamic-tool", "toolCallId": .string(tool.toolCallID), "toolName": .string(tool.toolName),
                "state": .string(tool.state.rawValue), "input": tool.input,
            ]
            if tool.state == .outputAvailable { value["output"] = tool.output }
            if let error = tool.errorText { value["errorText"] = .string(error) }
            return value
        case .other(let json):
            return json
        }
    }
}

/// A message as the chat shows it. The store keeps it as-is (as an AI SDK `UIMessage`).
public struct ChatMessage: Sendable, Hashable, Identifiable {
    public var id: String
    public var role: MessageRole
    public var parts: [MessagePart]
    public var metadata: JSONValue

    public init(id: String = UUID().uuidString.lowercased(), role: MessageRole, parts: [MessagePart], metadata: JSONValue = .null) {
        self.id = id
        self.role = role
        self.parts = parts
        self.metadata = metadata
    }

    public init(json: JSONValue) throws {
        guard let id = json["id"].string, let role = json["role"].string.flatMap(MessageRole.init(rawValue:)) else {
            throw VulcanusError("A saved message is missing its id or role")
        }
        self.id = id
        self.role = role
        parts = (json["parts"].array ?? []).map(MessagePart.init(json:))
        metadata = json["metadata"]
    }

    public var json: JSONValue {
        var value: JSONValue = ["id": .string(id), "role": .string(role.rawValue), "parts": .array(parts.map(\.json))]
        if metadata.exists { value["metadata"] = metadata }
        return value
    }

    /// The text parts joined, as the transport sends a user message to the harness.
    public var plainText: String {
        parts.compactMap { if case .text(let text, _) = $0 { text } else { nil } }.joined(separator: "\n")
    }
}

/// A saved chat with its transcript.
public struct SavedChat: Sendable, Hashable {
    public var chat: ChatSummary
    public var messages: [ChatMessage]
}

/// Files the person selected on the board, attached to a message as context. They travel with
/// the prompt as a short labelled list after the person's own words, so the agent reads exactly
/// which files "these" means; the apps split it off again to show the files as chips. The Tauri
/// app uses the same format (`src/shared/selected-files.ts`), so a chat reads the same in both.
public enum SelectedFiles {
    public static let marker = "[Files I selected on the board, relative to the working folder]"

    /// The prompt for `text` with `paths` attached (just `text` when there are none).
    public static func compose(_ text: String, paths: [String]) -> String {
        guard !paths.isEmpty else { return text }
        return text + "\n\n" + marker + "\n" + paths.map { "- " + $0 }.joined(separator: "\n")
    }

    /// A sent prompt split back into the person's words and the attached paths.
    public static func split(_ prompt: String) -> (text: String, paths: [String]) {
        guard let range = prompt.range(of: "\n\n" + marker + "\n", options: .backwards) else { return (prompt, []) }
        let paths = prompt[range.upperBound...].split(separator: "\n").compactMap { line -> String? in
            line.hasPrefix("- ") ? String(line.dropFirst(2)) : nil
        }
        return (String(prompt[..<range.lowerBound]), paths)
    }
}
