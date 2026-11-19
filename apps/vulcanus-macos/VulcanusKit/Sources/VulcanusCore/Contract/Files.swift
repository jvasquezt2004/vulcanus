import Foundation

// Mirrors `apps/vulcanus-ui/src/shared/files.ts`.

/// How the board and viewer treat a file, decided from its extension.
public enum FileKind: String, Codable, Sendable, Hashable {
    case folder, image, audio, video, pdf, html, text, archive, other
}

public struct DirEntry: Codable, Sendable, Hashable, Identifiable {
    public var name: String
    /// Path relative to the working folder, `/`-separated.
    public var path: String
    public var kind: FileKind
    /// Lowercase extension without the dot ("" for folders and extensionless files).
    public var ext: String
    public var size: Int64
    public var mtimeMs: Int64
    /// Number of entries inside, for folders.
    public var children: Int?

    public var id: String { path }

    public init(name: String, path: String, kind: FileKind, ext: String, size: Int64, mtimeMs: Int64, children: Int? = nil) {
        self.name = name
        self.path = path
        self.kind = kind
        self.ext = ext
        self.size = size
        self.mtimeMs = mtimeMs
        self.children = children
    }

    public var modified: Date { Date(timeIntervalSince1970: TimeInterval(mtimeMs) / 1000) }
}

public struct DirListing: Codable, Sendable, Hashable {
    /// Folder shown, relative to the working folder ("" is the root).
    public var path: String
    public var entries: [DirEntry]
    /// True when the folder holds more than the board will show.
    public var truncated: Bool

    public init(path: String, entries: [DirEntry], truncated: Bool) {
        self.path = path
        self.entries = entries
        self.truncated = truncated
    }
}

/// Archive extensions `extract` can open.
public let archiveExtensions: Set<String> = ["zip", "tar", "gz", "tgz", "bz2", "tbz2", "xz", "txz", "zst", "7z", "rar"]
