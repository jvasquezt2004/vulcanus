import Darwin
import Foundation

// File names, kinds and MIME types. Ported from `workspace/names.rs`.
public enum FileNames {
    /// Name and extension, keeping multi-part archive extensions together (`data` + `.tar.gz`).
    public static func split(_ name: String) -> (stem: String, ext: String) {
        let lower = name.lowercased()
        for suffix in [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"] where lower.hasSuffix(suffix) && name.utf8.count > suffix.utf8.count {
            let index = name.index(name.endIndex, offsetBy: -suffix.count)
            return (String(name[..<index]), String(name[index...]))
        }
        if let dot = name.lastIndex(of: "."), dot > name.startIndex {
            return (String(name[..<dot]), String(name[dot...]))
        }
        return (name, "")
    }

    /// A single file or folder name: no slashes, no surrounding spaces, at most 255 UTF-8 bytes.
    public static func validate(_ name: String) throws {
        if name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { throw VulcanusError("Enter a name.") }
        if name != name.trimmingCharacters(in: .whitespacesAndNewlines) { throw VulcanusError("A name can't start or end with a space.") }
        if name == "." || name == ".." { throw VulcanusError("\"\(name)\" is not a valid name.") }
        if name.contains(where: { $0 == "/" || $0 == "\\" || $0 == "\0" }) { throw VulcanusError("A name can't contain a slash.") }
        if name.utf8.count > 255 { throw VulcanusError("That name is too long.") }
        // Drive-relative names are prefixes on Windows; rejected everywhere so names stay portable.
        let bytes = Array(name.utf8)
        if bytes.count >= 2, (65...90).contains(bytes[0]) || (97...122).contains(bytes[0]), bytes[1] == UInt8(ascii: ":") {
            throw VulcanusError("Enter a single file or folder name.")
        }
    }

    /// `name` in `directory`, or `stem (n)ext` for the first free n. Dangling links count as taken.
    public static func free(in directory: String, _ name: String) throws -> String {
        try validate(name)
        func taken(_ path: String) throws -> Bool {
            var info = stat()
            if lstat(path, &info) == 0 { return true }
            if errno == ENOENT { return false }
            throw VulcanusError(String(cString: strerror(errno)))
        }
        let direct = joinPath(directory, name)
        if try !taken(direct) { return direct }
        let (stem, ext) = split(name)
        for n in 1..<10_000 {
            let candidate = joinPath(directory, "\(stem) (\(n))\(ext)")
            if try !taken(candidate) { return candidate }
        }
        throw VulcanusError("Could not find a free name.")
    }

    /// Lowercase extension without the dot ("" for dotfiles and extensionless names).
    public static func ext(_ name: String) -> String {
        guard let dot = name.lastIndex(of: "."), dot > name.startIndex else { return "" }
        return name[name.index(after: dot)...].lowercased()
    }

    public static func kind(_ name: String, directory: Bool) -> FileKind {
        if directory { return .folder }
        switch ext(name) {
        case "png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "ico": return .image
        case "mp3", "wav", "flac", "ogg", "oga", "opus", "m4a", "aac", "wma", "aiff": return .audio
        case "mp4", "webm", "mov", "mkv", "m4v", "ogv", "avi": return .video
        case "pdf": return .pdf
        case "html", "htm": return .html
        case "zip", "tar", "gz", "tgz", "bz2", "tbz2", "xz", "txz", "zst", "7z", "rar": return .archive
        case "txt", "md", "markdown", "json", "jsonl", "csv", "tsv", "log", "yaml", "yml", "toml", "ini", "xml", "css", "js", "mjs", "ts",
            "tsx", "jsx", "py", "rs", "go", "sh", "sql", "srt", "vtt", "env", "lock":
            return .text
        default: return .other
        }
    }

    public static func mime(_ name: String) -> String {
        switch ext(name) {
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "avif": return "image/avif"
        case "bmp": return "image/bmp"
        case "ico": return "image/x-icon"
        case "mp3": return "audio/mpeg"
        case "wav": return "audio/wav"
        case "flac": return "audio/flac"
        case "ogg", "oga", "opus": return "audio/ogg"
        case "m4a": return "audio/mp4"
        case "aac": return "audio/aac"
        case "aiff": return "audio/aiff"
        case "mp4", "m4v": return "video/mp4"
        case "webm": return "video/webm"
        case "mov": return "video/quicktime"
        case "ogv": return "video/ogg"
        case "mkv": return "video/x-matroska"
        case "pdf": return "application/pdf"
        case "json": return "application/json"
        // HTML is served as a page, but sandboxed: see `Workspace.htmlContentSecurityPolicy`.
        case "html", "htm": return "text/html; charset=utf-8"
        default: return kind(name, directory: false) == .text ? "text/plain; charset=utf-8" : "application/octet-stream"
        }
    }
}
