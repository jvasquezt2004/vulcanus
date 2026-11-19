import Foundation
import Synchronization

/// `settings.json` in the app's data folder. Same format and sanitizing as the Tauri app.
public final class SettingsStore: Sendable {
    public let file: URL
    private let gate = Mutex(())

    public init(dataDirectory: URL) {
        file = dataDirectory.appending(path: "settings.json")
    }

    public var dataDirectory: URL { file.deletingLastPathComponent() }

    /// Keeps only known keys with valid types, the way `settings.rs` does.
    static func sanitize(_ raw: JSONValue) -> JSONValue {
        let harness = raw["harness"].string.flatMap(HarnessID.init(rawValue:)) ?? .claude
        let flags = { (value: JSONValue) -> JSONValue in
            .object((value.object ?? [:]).filter { $0.value.bool != nil })
        }
        return [
            "harness": .string(harness.rawValue),
            "cwd": JSONValue(raw["cwd"].string),
            "selections": .object(raw["selections"].object ?? [:]),
            "capabilityEnabled": flags(raw["capabilityEnabled"]),
            "skillEnabled": flags(raw["skillEnabled"]),
        ]
    }

    private func read() throws -> JSONValue {
        let data: Data
        do {
            data = try Data(contentsOf: file)
        } catch CocoaError.fileReadNoSuchFile {
            return Self.sanitize(.null)
        }
        do {
            return Self.sanitize(try JSONValue.parse(data))
        } catch {
            Log.warning("Invalid settings JSON; using defaults: \(error)")
            return Self.sanitize(.null)
        }
    }

    public func loadJSON() throws -> JSONValue {
        try gate.withLock { _ in try read() }
    }

    public func load() throws -> AppSettings {
        AppSettings(json: try loadJSON())
    }

    /// Merges top-level keys of `patch` into the saved settings and writes them atomically.
    @discardableResult
    public func save(_ patch: [String: JSONValue]) throws -> AppSettings {
        try gate.withLock { _ in
            var next = try read()
            for (key, value) in patch { next[key] = value }
            next = Self.sanitize(next)
            try writeJSONAtomically(next, to: file)
            return AppSettings(json: next)
        }
    }

    @discardableResult
    public func save(cwd: String?) throws -> AppSettings {
        try save(["cwd": JSONValue(cwd)])
    }

    @discardableResult
    public func save(harness: HarnessID) throws -> AppSettings {
        try save(["harness": .string(harness.rawValue)])
    }

    @discardableResult
    public func save(selection: ModelSelection, for harness: HarnessID) throws -> AppSettings {
        try gate.withLock { _ in
            var next = try read()
            var selections = next["selections"].object ?? [:]
            var entry: JSONValue = [:]
            if let model = selection.model { entry["model"] = .string(model) }
            if let effort = selection.effort { entry["effort"] = .string(effort) }
            selections[harness.rawValue] = entry
            next["selections"] = .object(selections)
            next = Self.sanitize(next)
            try writeJSONAtomically(next, to: file)
            return AppSettings(json: next)
        }
    }

    @discardableResult
    public func save(capabilityEnabled: [String: Bool]? = nil, skillEnabled: [String: Bool]? = nil) throws -> AppSettings {
        var patch: [String: JSONValue] = [:]
        if let flags = capabilityEnabled { patch["capabilityEnabled"] = .object(flags.mapValues(JSONValue.bool)) }
        if let flags = skillEnabled { patch["skillEnabled"] = .object(flags.mapValues(JSONValue.bool)) }
        return try save(patch)
    }
}

/// Writes pretty JSON through a temporary file in the same folder, then renames it into place.
func writeJSONAtomically(_ value: JSONValue, to url: URL) throws {
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try value.data(pretty: true).write(to: url, options: [.atomic])
}
