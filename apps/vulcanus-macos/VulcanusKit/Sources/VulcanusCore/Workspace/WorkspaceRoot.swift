import Darwin
import Foundation

/// The selected working folder, pinned by an open descriptor so a folder that was moved or
/// replaced after selection is detected before every read and write. Ported from `workspace.rs`.
final class WorkspaceRoot: @unchecked Sendable {
    /// Canonical path of the folder.
    let path: String
    /// Kept open for the lifetime of the selection; identity is compared against it.
    private let descriptor: Int32

    static let moved = "The working folder has moved or been replaced. Select it again."
    static let outside = "Folder is outside the working folder or does not exist"

    init(path: String) throws {
        let real = try canonicalPath(path)
        guard isDirectory(real) else { throw VulcanusError("The working folder must be a directory.") }
        let fd = open(real, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard fd >= 0 else { throw VulcanusError(String(cString: strerror(errno))) }
        self.path = real
        descriptor = fd
    }

    deinit {
        close(descriptor)
    }

    func ensureIdentity() throws {
        let current = open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard current >= 0 else { throw VulcanusError(Self.moved) }
        defer { close(current) }
        var original = stat()
        var now = stat()
        guard fstat(descriptor, &original) == 0, fstat(current, &now) == 0 else { throw VulcanusError(String(cString: strerror(errno))) }
        guard now.st_mode & S_IFMT == S_IFDIR, original.st_dev == now.st_dev, original.st_ino == now.st_ino else {
            throw VulcanusError(Self.moved)
        }
    }

    /// `relative` joined to the root after lexical normalization; the real target must stay inside.
    func resolve(_ relative: String) throws -> String {
        if relative.hasPrefix("/") { throw VulcanusError(Self.outside) }
        var parts: [Substring] = []
        for part in relative.split(separator: "/", omittingEmptySubsequences: true) {
            if part == "." { continue }
            if part == ".." {
                guard parts.popLast() != nil else { throw VulcanusError(Self.outside) }
                continue
            }
            parts.append(part)
        }
        let target = parts.isEmpty ? path : joinPath(path, parts.joined(separator: "/"))
        _ = try check(target)
        return target
    }

    /// The real path of `path`, which must exist inside the root.
    @discardableResult
    func check(_ path: String) throws -> String {
        try ensureIdentity()
        let real: String
        do { real = try canonicalPath(path) } catch { throw VulcanusError(error.userMessage) }
        try ensureIdentity()
        guard isWithin(real, self.path) else { throw VulcanusError(Self.outside) }
        return real
    }

    /// An entry that may be changed: anything inside the root except the root itself.
    func source(_ relative: String) throws -> String {
        let source = try resolve(relative)
        if try check(source) == path {
            throw VulcanusError("\"\(relative.isEmpty ? "The working folder" : relative)\" can't be changed.")
        }
        return source
    }

    func directory(_ relative: String) throws -> String {
        let directory = try resolve(relative)
        guard isDirectory(directory) else { throw VulcanusError("That folder is outside the working folder or no longer exists.") }
        return directory
    }

    /// `/`-separated path relative to the root.
    func relative(_ full: String) throws -> String {
        if full == path { return "" }
        guard full.hasPrefix(path + "/") else { throw VulcanusError(Self.outside) }
        return String(full.dropFirst(path.count + 1))
    }

    /// Opens a regular file inside the root for reading.
    func openFile(_ path: String) throws -> FileHandle {
        let real = try check(path)
        let fd = open(real, O_RDONLY | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { throw VulcanusError(String(cString: strerror(errno))) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        _ = try check(real)
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG else { throw VulcanusError("Not a regular file.") }
        // Reads block normally once the file is known to be regular.
        _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) & ~O_NONBLOCK)
        return handle
    }
}

/// Renames without replacing an existing entry (including a dangling link).
func renameNoReplace(_ source: String, _ destination: String) throws {
    if renamex_np(source, destination, UInt32(RENAME_EXCL)) != 0 {
        throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }
}
