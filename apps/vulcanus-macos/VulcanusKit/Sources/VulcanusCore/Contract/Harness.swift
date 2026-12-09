import Foundation

// Mirrors `apps/vulcanus-ui/src/shared/harness.ts`. Keep both in step.

/// An external coding agent CLI the app drives.
public enum HarnessID: String, Codable, Sendable, CaseIterable, Identifiable {
    case claude
    case codex
    case opencode

    public var id: String { rawValue }

    public var displayName: String {
        switch self {
        case .claude: "Claude Code"
        case .codex: "Codex"
        case .opencode: "OpenCode"
        }
    }
}

public struct HarnessInfo: Codable, Sendable, Hashable, Identifiable {
    public var id: HarnessID
    public var name: String
    /// The CLI was found on this machine.
    public var installed: Bool
    public var version: String?
    /// Why the harness is unusable (not installed, probe failed...).
    public var error: String?

    public init(id: HarnessID, name: String, installed: Bool, version: String? = nil, error: String? = nil) {
        self.id = id
        self.name = name
        self.installed = installed
        self.version = version
        self.error = error
    }
}

public struct EffortOption: Codable, Sendable, Hashable, Identifiable {
    /// Value passed back to the harness (`low`, `high`, an OpenCode variant name...).
    public var id: String
    public var label: String
    public var description: String?

    public init(id: String, label: String, description: String? = nil) {
        self.id = id
        self.label = label
        self.description = description
    }
}

/// A model as reported live by the harness itself. Never hardcoded.
public struct ModelInfo: Codable, Sendable, Hashable, Identifiable {
    /// Value passed back to the harness to select the model.
    public var id: String
    public var label: String
    public var description: String?
    /// Optional heading to group the model under (e.g. the OpenCode provider).
    public var group: String?
    /// Empty when the model has no selectable reasoning effort.
    public var efforts: [EffortOption]
    public var defaultEffort: String?
    public var isDefault: Bool?

    public init(
        id: String, label: String, description: String? = nil, group: String? = nil,
        efforts: [EffortOption] = [], defaultEffort: String? = nil, isDefault: Bool? = nil
    ) {
        self.id = id
        self.label = label
        self.description = description
        self.group = group
        self.efforts = efforts
        self.defaultEffort = defaultEffort
        self.isDefault = isDefault
    }
}

public struct ModelCatalog: Codable, Sendable, Hashable {
    public var harness: HarnessID
    public var models: [ModelInfo]

    public init(harness: HarnessID, models: [ModelInfo]) {
        self.harness = harness
        self.models = models
    }
}

/// Normalized stream emitted by every harness adapter.
public enum ChatEvent: Sendable, Hashable {
    /// The harness' own session id, used to continue the conversation on the next turn.
    case session(sessionID: String)
    case textDelta(id: String, delta: String)
    case reasoningDelta(id: String, delta: String)
    case toolCall(id: String, name: String, input: JSONValue)
    case toolResult(id: String, output: JSONValue, isError: Bool)
    /// Non-fatal status surfaced to the user without ending the turn.
    case warning(message: String)
    case finish
    case error(message: String)

    public var isTerminal: Bool {
        switch self {
        case .finish, .error: true
        default: false
        }
    }
}

extension ChatEvent: Codable {
    private enum Keys: String, CodingKey {
        case type, sessionId, id, delta, name, input, output, isError, message
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        switch try c.decode(String.self, forKey: .type) {
        case "session": self = .session(sessionID: try c.decode(String.self, forKey: .sessionId))
        case "text-delta": self = .textDelta(id: try c.decode(String.self, forKey: .id), delta: try c.decode(String.self, forKey: .delta))
        case "reasoning-delta": self = .reasoningDelta(id: try c.decode(String.self, forKey: .id), delta: try c.decode(String.self, forKey: .delta))
        case "tool-call":
            self = .toolCall(
                id: try c.decode(String.self, forKey: .id), name: try c.decode(String.self, forKey: .name),
                input: try c.decodeIfPresent(JSONValue.self, forKey: .input) ?? .null)
        case "tool-result":
            self = .toolResult(
                id: try c.decode(String.self, forKey: .id), output: try c.decodeIfPresent(JSONValue.self, forKey: .output) ?? .null,
                isError: try c.decodeIfPresent(Bool.self, forKey: .isError) ?? false)
        case "warning": self = .warning(message: try c.decode(String.self, forKey: .message))
        case "finish": self = .finish
        case "error": self = .error(message: try c.decode(String.self, forKey: .message))
        case let other:
            throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "Unknown chat event \(other)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch self {
        case .session(let id):
            try c.encode("session", forKey: .type)
            try c.encode(id, forKey: .sessionId)
        case .textDelta(let id, let delta):
            try c.encode("text-delta", forKey: .type)
            try c.encode(id, forKey: .id)
            try c.encode(delta, forKey: .delta)
        case .reasoningDelta(let id, let delta):
            try c.encode("reasoning-delta", forKey: .type)
            try c.encode(id, forKey: .id)
            try c.encode(delta, forKey: .delta)
        case .toolCall(let id, let name, let input):
            try c.encode("tool-call", forKey: .type)
            try c.encode(id, forKey: .id)
            try c.encode(name, forKey: .name)
            try c.encode(input, forKey: .input)
        case .toolResult(let id, let output, let isError):
            try c.encode("tool-result", forKey: .type)
            try c.encode(id, forKey: .id)
            try c.encode(output, forKey: .output)
            if isError { try c.encode(true, forKey: .isError) }
        case .warning(let message):
            try c.encode("warning", forKey: .type)
            try c.encode(message, forKey: .message)
        case .finish:
            try c.encode("finish", forKey: .type)
        case .error(let message):
            try c.encode("error", forKey: .type)
            try c.encode(message, forKey: .message)
        }
    }
}

public struct RunRequest: Codable, Sendable, Hashable {
    /// Unique per submitted turn; correlates streamed events and cancellation.
    public var runID: String
    /// Stable per conversation; lets the host continue the harness' session.
    public var chatID: String
    public var harness: HarnessID
    public var prompt: String
    public var cwd: String
    /// `nil` lets the harness pick its own default.
    public var model: String?
    public var effort: String?

    enum CodingKeys: String, CodingKey {
        case runID = "runId", chatID = "chatId", harness, prompt, cwd, model, effort
    }

    public init(
        runID: String = UUID().uuidString.lowercased(), chatID: String, harness: HarnessID, prompt: String, cwd: String,
        model: String? = nil, effort: String? = nil
    ) {
        self.runID = runID
        self.chatID = chatID
        self.harness = harness
        self.prompt = prompt
        self.cwd = cwd
        self.model = model
        self.effort = effort
    }
}

public enum CapabilityKind: String, Codable, Sendable, Hashable {
    case mcp
    case cli
}

public struct Capability: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var kind: CapabilityKind?
    public var name: String
    public var description: String
    public var available: Bool
    public var reason: String?
    public var enabled: Bool
    /// Values the capability reads from Settings (an API key, ...).
    public var settings: [CapabilitySetting]?

    public init(
        id: String, kind: CapabilityKind? = nil, name: String, description: String, available: Bool,
        reason: String? = nil, enabled: Bool, settings: [CapabilitySetting]? = nil
    ) {
        self.id = id
        self.kind = kind
        self.name = name
        self.description = description
        self.available = available
        self.reason = reason
        self.enabled = enabled
        self.settings = settings
    }
}

public struct Skill: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var description: String
    public var available: Bool
    public var reason: String?
    public var enabled: Bool
    /// Source folder, for diagnosing invalid or unavailable skills.
    public var path: String

    public init(id: String, name: String, description: String, available: Bool, reason: String? = nil, enabled: Bool, path: String) {
        self.id = id
        self.name = name
        self.description = description
        self.available = available
        self.reason = reason
        self.enabled = enabled
        self.path = path
    }
}

public struct SkillCatalog: Codable, Sendable, Hashable {
    /// Discovery order; an earlier folder overrides a later skill with the same ID.
    public var roots: [String]
    public var skills: [Skill]

    public init(roots: [String] = [], skills: [Skill] = []) {
        self.roots = roots
        self.skills = skills
    }
}

public struct SkillDetail: Codable, Sendable, Hashable {
    public var skill: Skill
    /// Original SKILL.md, including its metadata.
    public var content: String
    /// Bundled file paths relative to the skill folder.
    public var files: [String]
}

public struct NewSkill: Codable, Sendable, Hashable {
    public var name: String
    public var description: String
    public var instructions: String

    public init(name: String, description: String, instructions: String) {
        self.name = name
        self.description = description
        self.instructions = instructions
    }
}

public struct SandboxStatus: Codable, Sendable, Hashable {
    public struct Python: Codable, Sendable, Hashable {
        public var version: String
        public var numpy: String
        public var pandas: String
    }

    public var supported: Bool
    public var ready: Bool
    /// The host is provisioning the runtime (at launch or on request); poll until it clears.
    public var preparing: Bool?
    public var reason: String?
    public var python: Python?
    public var profileRoot: String?
    public var loginCommands: [String: String]?

    public init(
        supported: Bool, ready: Bool, preparing: Bool? = nil, reason: String? = nil, python: Python? = nil,
        profileRoot: String? = nil, loginCommands: [String: String]? = nil
    ) {
        self.supported = supported
        self.ready = ready
        self.preparing = preparing
        self.reason = reason
        self.python = python
        self.profileRoot = profileRoot
        self.loginCommands = loginCommands
    }
}

/// Whether the enabled capabilities can be launched.
public struct MCPStatus: Codable, Sendable, Hashable {
    public var available: Bool
    public var reason: String?

    public init(available: Bool, reason: String? = nil) {
        self.available = available
        self.reason = reason
    }
}
