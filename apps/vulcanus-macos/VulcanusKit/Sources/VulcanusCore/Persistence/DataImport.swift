import Foundation
import GRDB

/// Where the app keeps its own data and finds its bundled resources.
public struct AppPaths: Sendable {
    /// `~/Library/Application Support/dev.vulcanus.macos`.
    public var data: URL
    /// Bundled `skills/`, `mcp-capabilities/` and `sandbox-runtime/`.
    public var resources: URL
    /// The repository checkout, when running a development build from it.
    public var checkout: URL?

    public init(data: URL, resources: URL, checkout: URL? = nil) {
        self.data = data
        self.resources = resources
        self.checkout = checkout
    }

    public static let bundleIdentifier = "dev.vulcanus.macos"
    /// The Tauri build's data folder on macOS; imported once on first launch.
    public static let tauriIdentifier = "dev.vulcanus.ui"

    public static var applicationSupport: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    }

    public static func standard(bundle: Bundle = .main) -> AppPaths {
        AppPaths(
            data: applicationSupport.appending(path: bundleIdentifier, directoryHint: .isDirectory),
            resources: bundle.resourceURL ?? bundle.bundleURL,
            checkout: developmentCheckout())
    }

    /// Development builds consult the checkout (skills, capability sources), like the Tauri debug build.
    /// Set `VULCANUS_CHECKOUT` to point at it explicitly; otherwise the compile-time path is used.
    static func developmentCheckout() -> URL? {
        #if DEBUG
            let fm = FileManager.default
            if let explicit = ProcessInfo.processInfo.environment["VULCANUS_CHECKOUT"], !explicit.isEmpty {
                return URL(filePath: explicit, directoryHint: .isDirectory)
            }
            // …/apps/vulcanus-macos/VulcanusKit/Sources/VulcanusCore/Persistence/DataImport.swift
            var url = URL(filePath: #filePath)
            for _ in 0..<7 { url.deleteLastPathComponent() }
            return fm.fileExists(atPath: url.appending(path: "apps").path) ? url : nil
        #else
            return nil
        #endif
    }
}

/// Copies the Tauri app's data on first launch: chats (via SQLite backup, so live WAL data is
/// included), settings, user capability manifests, created skills and private harness profiles.
/// The original is never modified, and an import marker prevents a second import.
public enum DataImport {
    public static func importOnce(into data: URL, from source: URL) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: data, withIntermediateDirectories: true)
        let marker = data.appending(path: "legacy-import.json")
        if fm.fileExists(atPath: marker.path) { return }
        let hasData = ["vulcanus.db", "settings.json"].contains { fm.fileExists(atPath: source.appending(path: $0).path) }
        guard hasData else { return }

        let database = data.appending(path: "vulcanus.db")
        let sourceDatabase = source.appending(path: "vulcanus.db")
        if !fm.fileExists(atPath: database.path), fm.fileExists(atPath: sourceDatabase.path) {
            var config = Configuration()
            config.readonly = true
            config.busyMode = .timeout(5)
            let original = try DatabaseQueue(path: sourceDatabase.path, configuration: config)
            let staging = data.appending(path: ".import-\(UUID().uuidString).db")
            defer { try? fm.removeItem(at: staging) }
            let target = try DatabaseQueue(path: staging.path)
            try original.backup(to: target)
            try target.close()
            // Never replaces a database that appeared meanwhile.
            try fm.linkItem(at: staging, to: database)
        }

        let settings = data.appending(path: "settings.json")
        if !fm.fileExists(atPath: settings.path), let raw = optionalJSON(source.appending(path: "settings.json")) {
            try writeJSONAtomically(SettingsStore.sanitize(raw), to: settings)
        }

        let capabilities = source.appending(path: "capabilities")
        if let entries = try? fm.contentsOfDirectory(at: capabilities, includingPropertiesForKeys: [.isRegularFileKey]) {
            let destination = data.appending(path: "capabilities")
            try fm.createDirectory(at: destination, withIntermediateDirectories: true)
            for entry in entries where entry.pathExtension == "json" {
                guard (try? entry.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { continue }
                let target = destination.appending(path: entry.lastPathComponent)
                if !fm.fileExists(atPath: target.path), let manifest = optionalJSON(entry) {
                    try writeJSONAtomically(manifest, to: target)
                }
            }
        }

        // Created skills and the private harness profiles (which hold the logins made inside the
        // sandbox, so people do not sign in again). Each entry is copied only if it is not here yet.
        for folder in ["skills", "sandbox/profiles"] {
            let from = source.appending(path: folder)
            let to = data.appending(path: folder)
            guard let entries = try? fm.contentsOfDirectory(at: from, includingPropertiesForKeys: nil) else { continue }
            for entry in entries {
                let target = to.appending(path: entry.lastPathComponent)
                if fm.fileExists(atPath: target.path) { continue }
                do {
                    try fm.createDirectory(at: to, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                    try fm.copyItem(at: entry, to: target)
                } catch {
                    Log.warning("Skipping \(folder)/\(entry.lastPathComponent) from the Tauri app: \(error.userMessage)")
                    try? fm.removeItem(at: target)
                }
            }
        }

        try writeJSONAtomically(["source": .string(source.path), "imported": true], to: marker)
    }

    private static func optionalJSON(_ url: URL) -> JSONValue? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        do {
            return try JSONValue.parse(data)
        } catch {
            Log.warning("Skipping invalid JSON \(url.path): \(error)")
            return nil
        }
    }
}
