import CryptoKit
import Darwin
import Foundation
import Yams

/// App-owned skill catalog. Sources are never installed into a host harness or workspace.
/// Ported from `skills.rs`.
public final class SkillCatalogStore: SkillLibrary {
    static let maxFiles = 2048
    static let maxBytes = 64 * 1024 * 1024

    /// Discovery order; an earlier root overrides a later skill with the same id. The first root
    /// is where created and imported skills go.
    public let roots: [URL]
    private let snapshots = Locked<[String: WeakSnapshot]>([:])

    private struct WeakSnapshot {
        weak var snapshot: SkillSnapshot?
    }

    struct Metadata: Codable, Equatable {
        var name: String
        var description: String
    }

    struct SkillFile: Equatable {
        var content: Data
        var executable: Bool
    }

    struct Package {
        var skill: Skill
        /// Relative path → file, sorted by path.
        var files: [(path: String, file: SkillFile)]
    }

    /// The user's skills folder first, then (in development builds) the checkout's `skills/`,
    /// then the skills bundled with the app.
    public convenience init(paths: AppPaths) {
        var roots = [paths.data.appending(path: "skills", directoryHint: .isDirectory)]
        if let checkout = paths.checkout { roots.append(checkout.appending(path: "skills", directoryHint: .isDirectory)) }
        roots.append(paths.resources.appending(path: "skills", directoryHint: .isDirectory))
        self.init(roots: roots)
    }

    public init(roots: [URL]) {
        self.roots = roots
    }

    // MARK: - Catalog

    public func list(settings: AppSettings) throws -> SkillCatalog {
        SkillCatalog(roots: roots.map(\.path), skills: try discover(settings: settings).map(\.skill))
    }

    public func read(_ id: String, settings: AppSettings) throws -> SkillDetail {
        guard let package = try discover(settings: settings).first(where: { $0.skill.id == id }) else {
            throw VulcanusError("Skill not found. Refresh the skills list and try again.")
        }
        // Invalid metadata is inspectable too, but symlinks are never followed and no
        // caller-supplied path is read.
        var files: [String: SkillFile] = [:]
        var bytes = 0
        let root = URL(filePath: package.skill.path, directoryHint: .isDirectory)
        try Self.collectFiles(url: root, relative: "", into: &files, bytes: &bytes, depth: 0)
        guard let document = files["SKILL.md"] else { throw VulcanusError("This skill has no SKILL.md to view.") }
        if document.content.count > 1024 * 1024 {
            throw VulcanusError("SKILL.md is too large to display (maximum 1 MiB). Open the source folder to read it.")
        }
        guard let content = String(data: document.content, encoding: .utf8) else { throw VulcanusError("SKILL.md must be UTF-8") }
        return SkillDetail(skill: package.skill, content: content, files: files.keys.sorted())
    }

    public func create(_ skill: NewSkill) throws -> String {
        let instructions = skill.instructions.trimmingCharacters(in: .whitespacesAndNewlines)
        if instructions.isEmpty { throw VulcanusError("Add instructions describing what this skill should do.") }
        if skill.instructions.utf8.count > 1024 * 1024 { throw VulcanusError("Skill instructions must be at most 1 MiB.") }
        let yaml = try YAMLEncoder().encode(
            Metadata(
                name: skill.name.trimmingCharacters(in: .whitespacesAndNewlines),
                description: skill.description.trimmingCharacters(in: .whitespacesAndNewlines)))
        let content = "---\n\(yaml)---\n\n\(instructions)\n"
        let metadata = try Self.metadata(Data(content.utf8))
        try install(metadata.name, files: [("SKILL.md", SkillFile(content: Data(content.utf8), executable: false))])
        return metadata.name
    }

    public func importFolder(_ source: URL) throws -> String {
        let id = source.lastPathComponent
        guard !id.isEmpty, id != "/" else { throw VulcanusError("Choose a skill folder containing SKILL.md.") }
        guard Self.validName(id) else {
            throw VulcanusError("The skill folder needs a lowercase name with letters, digits, and single hyphens (up to 64 characters).")
        }
        var files: [String: SkillFile] = [:]
        var bytes = 0
        try Self.collectFiles(url: source, relative: "", into: &files, bytes: &bytes, depth: 0)
        guard let document = files["SKILL.md"] else {
            throw VulcanusError("Choose the individual skill folder containing SKILL.md, rather than its parent folder.")
        }
        let metadata = try Self.metadata(document.content)
        guard metadata.name == id else { throw VulcanusError("SKILL.md name must match its folder name.") }
        try install(id, files: files.sorted { $0.key < $1.key }.map { ($0.key, $0.value) })
        return id
    }

    private func install(_ id: String, files: [(String, SkillFile)]) throws {
        if try discover(settings: .default).contains(where: { $0.skill.id == id }) {
            throw VulcanusError("A skill named ‘\(id)’ already exists. Choose a different name; existing skills are never overwritten.")
        }
        guard let root = roots.first else { throw VulcanusError("No user skills folder configured") }
        do {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        } catch {
            throw VulcanusError("Cannot create the skills folder: \(error.userMessage)")
        }
        // Hidden staging folders are ignored by discovery; the complete skill is published
        // atomically so a concurrent turn never reads a partial import.
        let staging = root.appending(path: ".skill-import-\(UUID().uuidString.lowercased())", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: staging) }
        try Self.write(files, to: staging)
        if renamex_np(staging.path, root.appending(path: id).path, UInt32(RENAME_EXCL)) != 0 {
            if errno == EEXIST { throw VulcanusError("A skill named ‘\(id)’ already exists. Existing skills are never overwritten.") }
            throw VulcanusError("Could not add the skill: \(String(cString: strerror(errno)))")
        }
    }

    func discover(settings: AppSettings) throws -> [Package] {
        var found: [String: Package] = [:]
        for root in roots {
            let entries: [URL]
            do {
                entries = try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
            } catch CocoaError.fileReadNoSuchFile {
                continue
            } catch {
                throw VulcanusError("Cannot read skills folder \(root.path): \(error.userMessage)")
            }
            for entry in entries {
                // Directories and symlinks (which are then reported invalid).
                guard let info = fileInfo(entry.path, follow: false), info.isDirectory || info.isSymlink else { continue }
                let id = entry.lastPathComponent
                if id.hasPrefix(".") || found[id] != nil { continue }
                var package = Package(
                    skill: Skill(id: id, name: id, description: "", available: false, enabled: settings.isSkillEnabled(id), path: entry.path),
                    files: [])
                do {
                    guard Self.validName(id) else {
                        throw VulcanusError("Folder names must be 1–64 lowercase letters, digits or single hyphens, with no leading or trailing hyphen")
                    }
                    var files: [String: SkillFile] = [:]
                    var bytes = 0
                    try Self.collectFiles(url: entry, relative: "", into: &files, bytes: &bytes, depth: 0)
                    guard let document = files["SKILL.md"] else { throw VulcanusError("Missing SKILL.md") }
                    let metadata = try Self.metadata(document.content)
                    guard metadata.name == id else { throw VulcanusError("SKILL.md name must match its folder name") }
                    package.skill.name = metadata.name
                    package.skill.description = metadata.description
                    package.skill.available = true
                    package.files = files.sorted { $0.key < $1.key }.map { ($0.key, $0.value) }
                } catch {
                    package.skill.reason = error.userMessage
                }
                found[id] = package
            }
        }
        return found.keys.sorted().map { found[$0]! }
    }

    /// Copies the enabled, valid skills into a new folder under `parent`. Identical content
    /// shares one snapshot while any harness still holds it.
    public func snapshot(in parent: URL, settings: AppSettings) throws -> SkillSnapshot {
        let packages = try discover(settings: settings).filter { $0.skill.enabled && $0.skill.available }
        var hash = SHA256()
        hash.update(data: Data("vulcanus-skills-v1".utf8))
        for package in packages {
            for (path, file) in package.files {
                for field in [Data(package.skill.id.utf8), Data(path.utf8), file.content] {
                    withUnsafeBytes(of: UInt64(field.count).littleEndian) { hash.update(bufferPointer: $0) }
                    hash.update(data: field)
                }
                hash.update(data: Data([file.executable ? 1 : 0]))
            }
        }
        let fingerprint = hash.finalize().map { String(format: "%02x", $0) }.joined()
        return try snapshots.withLock { snapshots in
            snapshots = snapshots.filter { $0.value.snapshot != nil }
            if let existing = snapshots[fingerprint]?.snapshot { return existing }
            try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
            let directory = parent.appending(path: "skills-\(UUID().uuidString.lowercased())", directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            var entries: [(name: String, description: String)] = []
            do {
                for package in packages {
                    try Self.write(package.files, to: directory.appending(path: package.skill.id, directoryHint: .isDirectory))
                    entries.append((package.skill.name, package.skill.description))
                }
            } catch {
                try? FileManager.default.removeItem(at: directory)
                throw error
            }
            let snapshot = SkillSnapshot(directory: directory, fingerprint: fingerprint, entries: entries)
            snapshots[fingerprint] = WeakSnapshot(snapshot: snapshot)
            return snapshot
        }
    }

    // MARK: - Files

    private static func write(_ files: [(String, SkillFile)], to destination: URL) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: destination, withIntermediateDirectories: true)
        for (path, file) in files {
            let target = destination.appending(path: path)
            try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            try file.content.write(to: target)
            try fm.setAttributes([.posixPermissions: file.executable ? 0o755 : 0o644], ofItemAtPath: target.path)
        }
    }

    /// Lowercase letters, digits and single inner hyphens, 1–64 bytes.
    static func validName(_ name: String) -> Bool {
        !name.isEmpty && name.utf8.count <= 64 && !name.hasPrefix("-") && !name.hasSuffix("-") && !name.contains("--")
            && name.utf8.allSatisfy { ($0 >= 97 && $0 <= 122) || ($0 >= 48 && $0 <= 57) || $0 == 45 }
    }

    /// The `name` and `description` from SKILL.md's YAML frontmatter.
    static func metadata(_ bytes: Data) throws -> Metadata {
        guard var text = String(data: bytes, encoding: .utf8) else { throw VulcanusError("SKILL.md must be UTF-8") }
        while text.hasPrefix("\u{feff}") { text.removeFirst() }
        // `\r\n` is one Character in Swift, so splitting on "\n" alone would miss it.
        var lines = text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)[...]
        if text.hasSuffix("\n") || text.hasSuffix("\r\n") { lines = lines.dropLast() }
        guard lines.first == "---" else { throw VulcanusError("SKILL.md must begin with YAML frontmatter (---)") }
        var yaml = ""
        var closed = false
        for line in lines.dropFirst() {
            if line == "---" {
                closed = true
                break
            }
            yaml += line + "\n"
        }
        guard closed else { throw VulcanusError("Unclosed YAML frontmatter") }
        let metadata: Metadata
        do {
            metadata = try YAMLDecoder().decode(Metadata.self, from: yaml)
        } catch {
            throw VulcanusError("Invalid skill metadata: \(error.userMessage)")
        }
        guard validName(metadata.name) else { throw VulcanusError("Invalid skill name") }
        if metadata.description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || metadata.description.utf8.count > 1024 {
            throw VulcanusError("Skill description must contain 1–1024 bytes")
        }
        return metadata
    }

    /// Regular files and folders only (no symlinks), at most 16 levels, 2048 files and 64 MiB.
    /// `relative` is the path of `url` inside the skill ("" for the skill folder itself).
    static func collectFiles(url: URL, relative: String, into files: inout [String: SkillFile], bytes: inout Int, depth: Int) throws {
        guard let info = fileInfo(url.path, follow: false) else { throw VulcanusError("\(url.path): \(String(cString: strerror(errno)))") }
        if info.isSymlink { throw VulcanusError("Skill folders cannot contain symlinks; copy the files instead") }
        if depth > 16 { throw VulcanusError("Skill folders may be at most 16 levels deep") }
        if info.isDirectory {
            for name in try FileManager.default.contentsOfDirectory(atPath: url.path) {
                try collectFiles(
                    url: url.appending(path: name), relative: relative.isEmpty ? name : relative + "/" + name, into: &files, bytes: &bytes,
                    depth: depth + 1)
            }
        } else if info.isRegular {
            if files.count >= maxFiles { throw VulcanusError("A skill may contain at most 2048 files") }
            // Bounded even if a file grows while being read.
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            let content = try handle.read(upToCount: maxBytes - bytes + 1) ?? Data()
            bytes += content.count
            if bytes > maxBytes { throw VulcanusError("A skill may contain at most 64 MiB of files") }
            files[relative] = SkillFile(content: content, executable: info.mode & 0o111 != 0)
        } else {
            throw VulcanusError("Skills may contain only regular files and directories")
        }
    }
}
