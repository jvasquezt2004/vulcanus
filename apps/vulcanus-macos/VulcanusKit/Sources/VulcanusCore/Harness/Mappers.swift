import Foundation

// Translate each harness' own protocol into the normalized `ChatEvent` stream.
// Ported from `apps/vulcanus-ui/src-tauri/src/harness/mappers.rs`; keep behavior identical.

extension JSONValue {
    /// The string member, or "" (like `mappers::text`).
    func text(_ key: String) -> String { self[key].string ?? "" }
    /// The string member, if present (like `mappers::optional`).
    func optional(_ key: String) -> String? { self[key].string }
    /// The array, or empty (like `mappers::array`).
    var items: [JSONValue] { array ?? [] }
}

func effortOption(_ id: String, description: String? = nil) -> EffortOption {
    let label: String
    switch id {
    case "none": label = "None"
    case "minimal": label = "Minimal"
    case "low": label = "Low"
    case "medium": label = "Medium"
    case "high": label = "High"
    case "xhigh": label = "Extra high"
    case "max": label = "Max"
    case "ultra": label = "Ultra"
    default: label = id.prefix(1).uppercased() + id.dropFirst()
    }
    return EffortOption(id: id, label: label, description: description)
}

/// De-duplicates tool calls and results, and turns cumulative text into deltas.
struct EventTracker {
    var calls = Set<String>()
    var streamed = Set<String>()
    var texts: [String: String] = [:]
    var results = Set<String>()
    var complete = Set<String>()

    mutating func call(_ id: String, _ name: String, _ input: JSONValue) -> [ChatEvent] {
        guard calls.insert(id).inserted else { return [] }
        return [.toolCall(id: id, name: name, input: input)]
    }

    mutating func result(_ id: String, _ output: JSONValue, isError: Bool) -> [ChatEvent] {
        guard results.insert(id).inserted else { return [] }
        return [.toolResult(id: id, output: output, isError: isError)]
    }

    /// The part of `value` not seen before for `id`.
    mutating func growth(_ id: String, _ value: String) -> String {
        let previous = texts.updateValue(value, forKey: id) ?? ""
        return value.hasPrefix(previous) ? String(value.dropFirst(previous.count)) : value
    }
}

// MARK: - Claude Code (stream-json)

struct ClaudeMapper {
    private struct Block {
        var kind: String
        var id: String
        var name: String
        var input: String
    }

    private var tracker = EventTracker()
    private var blocks: [Int64: Block] = [:]
    private var message = ""

    mutating func map(_ event: JSONValue) -> [ChatEvent] {
        // Sub-agent traffic is not part of the visible conversation.
        let parent = event["parent_tool_use_id"]
        if parent.exists && parent != false && parent != "" { return [] }
        switch event.text("type") {
        case "system" where event.text("subtype") == "init" && !event.text("session_id").isEmpty:
            return [.session(sessionID: event.text("session_id"))]
        case "stream_event":
            return stream(event["event"])
        case "assistant":
            let message = event["message"]
            let id = message.text("id")
            let streamed = tracker.streamed.contains(id)
            var out: [ChatEvent] = []
            for (index, block) in message["content"].items.enumerated() {
                let fallback = "\(id):\(index)"
                switch block.text("type") {
                case "tool_use":
                    let input = block["input"].exists ? block["input"] : [:]
                    out += tracker.call(block.optional("id") ?? fallback, block.optional("name") ?? "tool", input)
                case "text" where !streamed && !block.text("text").isEmpty:
                    out.append(.textDelta(id: fallback, delta: block.text("text")))
                case "thinking" where !streamed && !block.text("thinking").isEmpty:
                    out.append(.reasoningDelta(id: fallback, delta: block.text("thinking")))
                default:
                    break
                }
            }
            return out
        case "user":
            var out: [ChatEvent] = []
            for block in event["message"]["content"].items {
                let id = block.text("tool_use_id")
                guard block.text("type") == "tool_result", !id.isEmpty else { continue }
                let content = block["content"]
                let output =
                    content.string
                    ?? content.items.compactMap { $0["text"].string }.filter { !$0.isEmpty }.joined(separator: "\n")
                out += tracker.result(id, .string(output), isError: block["is_error"] == true)
            }
            return out
        case "result":
            let subtype = event.text("subtype")
            if event["is_error"] != true && (subtype.isEmpty || subtype == "success") { return [.finish] }
            let detail =
                event.optional("result")
                ?? event["errors"].items.map { $0.string ?? $0.jsonString }.joined(separator: "\n")
            return [.error(message: detail.isEmpty ? "Claude Code ended with \(subtype)" : detail)]
        default:
            return []
        }
    }

    private mutating func stream(_ event: JSONValue) -> [ChatEvent] {
        let index = event["index"].int ?? -1
        switch event.text("type") {
        case "message_start":
            if let id = event["message"].optional("id") { message = id }
            tracker.streamed.insert(message)
            blocks = [:]
        case "content_block_start":
            let block = event["content_block"]
            let kind = block.text("type")
            if ["text", "thinking", "tool_use"].contains(kind) {
                let fallback = "\(message):\(index)"
                blocks[index] = Block(
                    kind: kind, id: kind == "tool_use" ? (block.optional("id") ?? fallback) : fallback,
                    name: block.optional("name") ?? "tool", input: "")
            }
        case "content_block_delta":
            guard var block = blocks[index] else { break }
            let delta = event["delta"]
            switch (block.kind, delta.text("type")) {
            case ("text", "text_delta") where !delta.text("text").isEmpty:
                return [.textDelta(id: block.id, delta: delta.text("text"))]
            case ("thinking", "thinking_delta") where !delta.text("thinking").isEmpty:
                return [.reasoningDelta(id: block.id, delta: delta.text("thinking"))]
            case ("tool_use", "input_json_delta"):
                block.input += delta.text("partial_json")
                blocks[index] = block
            default:
                break
            }
        case "content_block_stop":
            if let block = blocks[index], block.kind == "tool_use" {
                let input: JSONValue =
                    block.input.isEmpty ? [:] : ((try? JSONValue.parse(block.input)) ?? ["raw": .string(block.input)])
                return tracker.call(block.id, block.name, input)
            }
        default:
            break
        }
        return []
    }
}

// MARK: - Codex (app-server notifications)

struct CodexMapper {
    private var tracker = EventTracker()

    mutating func map(_ method: String, _ params: JSONValue) -> [ChatEvent] {
        switch method {
        case "item/agentMessage/delta", "item/reasoning/summaryTextDelta", "item/reasoning/textDelta":
            let id = params.text("itemId")
            let delta = params.text("delta")
            guard !id.isEmpty, !delta.isEmpty else { return [] }
            tracker.streamed.insert(id)
            return [method == "item/agentMessage/delta" ? .textDelta(id: id, delta: delta) : .reasoningDelta(id: id, delta: delta)]
        case "item/started":
            guard let (id, name, input) = codexCall(params["item"]) else { return [] }
            return tracker.call(id, name, input)
        case "item/completed":
            let item = params["item"]
            let id = item.text("id")
            guard !id.isEmpty, tracker.complete.insert(id).inserted else { return [] }
            let kind = item.text("type")
            if kind == "agentMessage" || kind == "reasoning" {
                if tracker.streamed.contains(id) { return [] }
                let value =
                    kind == "agentMessage"
                    ? item.text("text")
                    : (item["summary"].items + item["content"].items).compactMap(\.string).joined(separator: "\n\n")
                if value.isEmpty { return [] }
                return [kind == "agentMessage" ? .textDelta(id: id, delta: value) : .reasoningDelta(id: id, delta: value)]
            }
            guard let (callID, name, input) = codexCall(item) else { return [] }
            let (output, isError) = codexResult(item)
            return tracker.call(callID, name, input) + tracker.result(callID, output, isError: isError)
        case "turn/completed":
            if params["turn"]["status"] == "failed" {
                return [.error(message: params["turn"]["error"].optional("message") ?? "The Codex turn failed")]
            }
            return [.finish]
        default:
            return []
        }
    }
}

private func codexCall(_ item: JSONValue) -> (String, String, JSONValue)? {
    guard let id = item.optional("id") else { return nil }
    let arguments = item["arguments"].exists ? item["arguments"] : [:]
    switch item.text("type") {
    case "commandExecution": return (id, "shell", ["command": item["command"]])
    case "fileChange": return (id, "apply_patch", ["changes": item["changes"]])
    case "mcpToolCall": return (id, "\(item.optional("server") ?? "mcp").\(item.optional("tool") ?? "tool")", arguments)
    case "dynamicToolCall": return (id, item.optional("tool") ?? "tool", arguments)
    case "webSearch": return (id, "web_search", ["query": item["query"]])
    default: return nil
    }
}

private func codexResult(_ item: JSONValue) -> (JSONValue, Bool) {
    let failed = item["status"] == "failed" || item["status"] == "declined"
    switch item.text("type") {
    case "commandExecution":
        let exitCode = item["exitCode"].int
        return (.string(item.text("aggregatedOutput")), failed || (exitCode != nil && exitCode != 0))
    case "mcpToolCall":
        let error = item["error"].optional("message")
        let output = error ?? item["result"]["content"].items.map { $0.optional("text") ?? $0.jsonString }.joined(separator: "\n")
        return (.string(output), error != nil || item["status"] == "failed")
    case "fileChange":
        return (item["changes"].exists ? item["changes"] : "", failed)
    default:
        let output = item["contentItems"].exists ? item["contentItems"] : (item["result"].exists ? item["result"] : "")
        return (output, item["success"] == false || item["status"] == "failed")
    }
}

// MARK: - OpenCode (`run --format json`)

struct OpenCodeMapper {
    /// How `opencode run` reports a form it cancelled (it cannot show one): the run carries on, but
    /// it still exits 1 at the end.
    static let cancelledFormPrefix = "Cancelled a request for input this run cannot answer"

    private var tracker = EventTracker()
    private var sessionSent = false
    private var parts = 0
    /// Whether the agent wrote any reply text.
    private(set) var answered = false
    /// Errors other than cancelled forms.
    private(set) var failures = 0
    /// Forms OpenCode cancelled (reported as warnings).
    private(set) var cancelledForms = 0

    /// True when the only thing wrong with a non-zero exit is a cancelled form, after a reply.
    var exitFailureIsOnlyCancelledForms: Bool { answered && failures == 0 && cancelledForms > 0 }

    private mutating func nextID(_ prefix: String) -> String {
        defer { parts += 1 }
        return "\(prefix):\(parts)"
    }

    mutating func map(_ event: JSONValue) -> [ChatEvent] {
        var out: [ChatEvent] = []
        let session = event.text("sessionID")
        if !session.isEmpty && !sessionSent {
            sessionSent = true
            out.append(.session(sessionID: session))
        }
        let part = event["part"]
        let kind = event.text("type")
        switch kind {
        case "text", "reasoning":
            let id = part.optional("id") ?? nextID(kind)
            let delta = tracker.growth(id, part.text("text"))
            if !delta.isEmpty {
                if kind == "text" { answered = true }
                out.append(kind == "text" ? .textDelta(id: id, delta: delta) : .reasoningDelta(id: id, delta: delta))
            }
        case "tool_use":
            let id = part.optional("id") ?? part.optional("partID") ?? nextID("tool")
            let state = part["state"]
            out += tracker.call(id, part.optional("tool") ?? "tool", state["input"].exists ? state["input"] : [:])
            if state["status"] == "completed" || state["status"] == "error" {
                let output = state["output"].exists ? state["output"] : (state["error"].exists ? state["error"] : "")
                out += tracker.result(id, output, isError: state["status"] == "error")
            }
        case "error":
            let error = event["error"]
            let message =
                error["data"].optional("message") ?? error.optional("message") ?? error.optional("name") ?? event.optional("message")
                ?? "OpenCode reported an error"
            if message.hasPrefix(Self.cancelledFormPrefix) {
                cancelledForms += 1
                let what = message.dropFirst(Self.cancelledFormPrefix.count).trimmingCharacters(in: CharacterSet(charactersIn: ": "))
                out.append(.warning(message: "OpenCode skipped a request for input it cannot ask during a run\(what.isEmpty ? "" : " (\(what))"); the turn went on without it."))
            } else {
                failures += 1
                out.append(.error(message: message))
            }
        default:
            break
        }
        return out
    }
}

// MARK: - Model catalogs

func claudeModels(_ payload: JSONValue) -> [ModelInfo] {
    payload.items.compactMap { model in
        guard let id = model.optional("value") else { return nil }
        let efforts =
            model["supportsEffort"] == true ? model["supportedEffortLevels"].items.compactMap(\.string).map { effortOption($0) } : []
        return ModelInfo(
            id: id, label: model.optional("displayName") ?? id, description: model.optional("description"), efforts: efforts,
            isDefault: id == "default")
    }
}

func codexModels(_ payload: JSONValue) -> [ModelInfo] {
    payload["data"].items.compactMap { model in
        if model["hidden"] == true { return nil }
        guard let id = model.optional("id") ?? model.optional("model") else { return nil }
        let efforts = model["supportedReasoningEfforts"].items.compactMap { effort -> EffortOption? in
            guard let id = effort["reasoningEffort"].string else { return nil }
            return effortOption(id, description: effort["description"].string)
        }
        return ModelInfo(
            id: id, label: model.optional("displayName") ?? id, description: model.optional("description"), efforts: efforts,
            defaultEffort: model.optional("defaultReasoningEffort"), isDefault: model["isDefault"] == true)
    }
}

func openCodeModels(_ payload: JSONValue, default preferred: String?) -> [ModelInfo] {
    payload["data"].items.compactMap { model in
        guard let provider = model["providerID"].string, let name = model["modelID"].string else { return nil }
        if model["enabled"] == false { return nil }
        if let status = model["status"].string, !status.isEmpty, status != "active" { return nil }
        let id = "\(provider)/\(name)"
        let efforts = model["variants"].items.compactMap { $0["id"].string.map { effortOption($0) } }
        return ModelInfo(id: id, label: model.optional("name") ?? name, group: provider, efforts: efforts, isDefault: preferred == id)
    }
}

func openCodeModels(lines stdout: String, default preferred: String?) -> [ModelInfo] {
    stdout.split(separator: "\n").compactMap { raw in
        let id = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, !id.contains(" "), let slash = id.firstIndex(of: "/") else { return nil }
        let provider = String(id[..<slash])
        let model = String(id[id.index(after: slash)...])
        guard !provider.isEmpty, !model.isEmpty else { return nil }
        return ModelInfo(id: id, label: model, group: provider, efforts: [], isDefault: preferred == id)
    }
}
