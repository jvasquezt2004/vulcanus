import Foundation

/// The last model and effort chosen for one harness.
public struct ModelSelection: Codable, Sendable, Hashable {
    public var model: String?
    public var effort: String?

    public init(model: String? = nil, effort: String? = nil) {
        self.model = model
        self.effort = effort
    }
}

/// Mirrors `AppSettings` in `shared/harness.ts`; stored as `settings.json` in the data folder.
public struct AppSettings: Codable, Sendable, Hashable {
    public var harness: HarnessID
    /// Working directory the harnesses operate in; `nil` until a folder is picked.
    public var cwd: String?
    /// Last chosen model and effort, remembered per harness (keyed by `HarnessID.rawValue`).
    public var selections: [String: ModelSelection]
    /// Missing entries are enabled by default.
    public var capabilityEnabled: [String: Bool]
    /// Per capability, the environment values set in Settings: [id: [ENV_KEY: value]].
    public var capabilityEnv: [String: [String: String]]
    /// App-owned skills only; missing entries are enabled by default.
    public var skillEnabled: [String: Bool]

    public init(
        harness: HarnessID = .claude, cwd: String? = nil, selections: [String: ModelSelection] = [:],
        capabilityEnabled: [String: Bool] = [:], capabilityEnv: [String: [String: String]] = [:], skillEnabled: [String: Bool] = [:]
    ) {
        self.harness = harness
        self.cwd = cwd
        self.selections = selections
        self.capabilityEnabled = capabilityEnabled
        self.capabilityEnv = capabilityEnv
        self.skillEnabled = skillEnabled
    }

    public static let `default` = AppSettings()

    public func selection(for harness: HarnessID) -> ModelSelection {
        selections[harness.rawValue] ?? ModelSelection()
    }

    public func isCapabilityEnabled(_ id: String) -> Bool { capabilityEnabled[id] ?? true }
    public func isSkillEnabled(_ id: String) -> Bool { skillEnabled[id] ?? true }

    /// Reads sanitized settings JSON. Selections that are not objects of strings are dropped.
    public init(json: JSONValue) {
        harness = json["harness"].string.flatMap(HarnessID.init(rawValue:)) ?? .claude
        cwd = json["cwd"].string
        var selections: [String: ModelSelection] = [:]
        for (key, value) in json["selections"].object ?? [:] {
            selections[key] = ModelSelection(model: value["model"].string, effort: value["effort"].string)
        }
        self.selections = selections
        capabilityEnabled = (json["capabilityEnabled"].object ?? [:]).compactMapValues(\.bool)
        capabilityEnv = (json["capabilityEnv"].object ?? [:]).compactMapValues { values in
            values.object.map { $0.compactMapValues(\.string) }
        }
        skillEnabled = (json["skillEnabled"].object ?? [:]).compactMapValues(\.bool)
    }
}
