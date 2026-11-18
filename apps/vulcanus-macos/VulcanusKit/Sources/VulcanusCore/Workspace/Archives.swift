import Darwin
import Foundation

/// Zip creation and archive extraction with the system's libarchive (`/usr/bin/bsdtar`), the tool
/// the Tauri app already relies on for 7z/RAR. Extraction is never in place: a listing pass rejects
/// unsafe or duplicate entries, bsdtar extracts with its secure defaults (no `..`, no writing
/// through links, no absolute paths) into a hidden staging folder, the result is validated, and
/// only then is it renamed into place without replacing anything.
enum Archives {
    static let bsdtar = "/usr/bin/bsdtar"
    static let unzip = "/usr/bin/unzip"

    // MARK: - Compress

    static func compress(_ root: WorkspaceRoot, paths: [String], name: String) throws -> String {
        guard !paths.isEmpty else { throw VulcanusError("Nothing to compress.") }
        let sources = try paths.map { try root.source($0) }
        let parent = parentPath(sources[0]) ?? "/"
        guard sources.allSatisfy({ parentPath($0) == parent }) else {
            throw VulcanusError("Select items from a single folder to compress them together.")
        }
        let name = name.lowercased().hasSuffix(".zip") ? name : name + ".zip"
        try FileNames.validate(name)
        let destination = try FileNames.free(in: parent, name)
        for source in sources { try rejectSpecialFiles(root, source) }
        // Built under a private temporary name: failed compression never leaves a partial archive.
        try root.ensureIdentity()
        let temporary = joinPath(parent, ".vulcanus-compress-\(UUID().uuidString.lowercased()).zip")
        defer { unlink(temporary) }
        // Symlinks are stored as links (never followed); `--` keeps names that start with "-" literal.
        _ = try run(
            Command(bsdtar, ["-c", "--format", "zip", "-f", temporary, "-C", parent, "--"] + sources.map(lastComponent), environment: toolEnvironment))
        try root.ensureIdentity()
        do {
            try renameNoReplace(temporary, destination)
        } catch {
            throw VulcanusError("\"\(lastComponent(destination))\" already exists in this folder.")
        }
        return try root.relative(destination)
    }

    private static func rejectSpecialFiles(_ root: WorkspaceRoot, _ path: String) throws {
        guard let info = fileInfo(path, follow: false) else { throw VulcanusError(String(cString: strerror(errno))) }
        if info.isDirectory {
            try root.check(path)
            for name in try FileManager.default.contentsOfDirectory(atPath: path) {
                try rejectSpecialFiles(root, joinPath(path, name))
            }
        } else if !info.isRegular && !info.isSymlink {
            throw VulcanusError("Special files cannot be compressed.")
        }
    }

    // MARK: - Extract

    static func extract(_ root: WorkspaceRoot, path: String) throws -> String {
        let archive = try root.source(path)
        guard isFile(archive) else { throw VulcanusError("That isn't an archive file.") }
        let parent = parentPath(archive) ?? "/"
        let stem = FileNames.split(lastComponent(archive)).stem
        let destination = try FileNames.free(in: parent, stem.isEmpty ? "extracted" : stem)
        try root.ensureIdentity()

        // 1. Every entry must be an ordinary relative path, and no file may appear twice.
        let listing = try run(Command(bsdtar, ["-tf", "-"], environment: toolEnvironment), stdin: try root.openFile(archive))
        var seen = Set<String>()
        for line in listing.split(separator: "\n", omittingEmptySubsequences: true) {
            let entry = String(line)
            let clean = try safePath(entry)
            if clean.isEmpty || entry.hasSuffix("/") { continue }
            guard seen.insert(clean).inserted else { throw VulcanusError("Archive contains duplicate entries.") }
        }

        // 2. Extract into a hidden staging folder next to the destination.
        let stage = joinPath(parent, ".vulcanus-extract-\(UUID().uuidString.lowercased())")
        guard mkdir(stage, 0o700) == 0 else { throw VulcanusError(String(cString: strerror(errno))) }
        defer { try? FileManager.default.removeItem(atPath: stage) }
        do {
            _ = try run(
                Command(
                    bsdtar,
                    ["-xkf", "-", "-C", stage, "--no-same-owner", "--no-same-permissions", "--no-acls", "--no-xattrs", "--no-fflags"],
                    environment: toolEnvironment), stdin: try root.openFile(archive))
        } catch let error as VulcanusError where error.message.contains("Unsupported ZIP compression method") {
            // libarchive cannot decode some legacy zip methods (Deflate64); Info-ZIP can.
            try FileManager.default.removeItem(atPath: stage)
            guard mkdir(stage, 0o700) == 0 else { throw VulcanusError(String(cString: strerror(errno))) }
            _ = try run(Command(unzip, ["-qn", "/dev/fd/0", "-d", stage], environment: toolEnvironment), stdin: try root.openFile(archive))
        }

        // 3. Links must stay inside the extracted folder; special files are refused.
        try validateTree(stage: stage, directory: stage)
        _ = chmod(stage, 0o755)
        try root.ensureIdentity()
        do {
            try renameNoReplace(stage, destination)
        } catch {
            throw VulcanusError("\"\(lastComponent(destination))\" already exists in this folder.")
        }
        return try root.relative(destination)
    }

    /// A UTF-8 locale so names are listed as stored rather than escaped.
    static let toolEnvironment = ["PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8", "LC_ALL": "en_US.UTF-8"]

    /// Runs a tool to completion; a failure reports the last lines of its stderr.
    private static func run(_ command: Command, stdin: FileHandle? = nil) throws -> String {
        let result = Locked<Result<Capture, Error>?>(nil)
        let done = DispatchSemaphore(value: 0)
        Task.detached {
            let outcome: Result<Capture, Error>
            do {
                let child = try ChildProcess(command, stdin: stdin.map(StandardStream.file) ?? .null, stdout: .pipe, stderr: .pipe)
                async let out = readBounded(child.stdout!, limit: nil)
                async let err = readBounded(child.stderr!, limit: nil)
                let status = await child.wait()
                outcome = .success(
                    Capture(stdout: String(decoding: try await out, as: UTF8.self), stderr: String(decoding: try await err, as: UTF8.self), code: status.code))
            } catch {
                outcome = .failure(error)
            }
            result.withLock { $0 = outcome }
            done.signal()
        }
        done.wait()
        let capture = try result.withLock { $0 }!.get()
        // unzip exits 1 for warnings only (for example a stripped absolute path).
        let allowed: Set<Int32> = command.executable == unzip ? [0, 1] : [0]
        guard let code = capture.code, allowed.contains(code) else {
            let lines = capture.stderr.split(separator: "\n").suffix(3).joined(separator: "\n")
            throw VulcanusError(lines.isEmpty ? "\(lastComponent(command.executable)) exited with \(capture.code.map(String.init) ?? "a signal")" : lines)
        }
        return capture.stdout
    }

    /// An ordinary relative archive path ("./" removed), regardless of the platform's path syntax.
    static func safePath(_ path: String) throws -> String {
        let bytes = Array(path.utf8)
        if path.contains("\\") || path.contains("\0") || (bytes.count > 1 && bytes[1] == UInt8(ascii: ":")) || path.hasPrefix("/") {
            throw VulcanusError("Archive contains an unsafe path.")
        }
        var clean: [Substring] = []
        for part in path.split(separator: "/", omittingEmptySubsequences: true) {
            if part == "." { continue }
            if part == ".." { throw VulcanusError("Archive contains an unsafe path.") }
            clean.append(part)
        }
        return clean.joined(separator: "/")
    }

    /// Where a link at `entry` pointing to `target` lands, relative to the extraction folder.
    static func linkPath(entry: String, target: String) throws -> String {
        let bytes = Array(target.utf8)
        if target.hasPrefix("/") || target.contains("\\") || (bytes.count > 1 && bytes[1] == UInt8(ascii: ":")) {
            throw VulcanusError("Archive link escapes the extraction folder.")
        }
        var result = entry.split(separator: "/").dropLast().map(String.init)
        for part in target.split(separator: "/", omittingEmptySubsequences: true) {
            if part == "." { continue }
            if part == ".." {
                guard result.popLast() != nil else { throw VulcanusError("Archive link escapes the extraction folder.") }
                continue
            }
            result.append(String(part))
        }
        return result.joined(separator: "/")
    }

    static func validateTree(stage: String, directory: String) throws {
        for name in try FileManager.default.contentsOfDirectory(atPath: directory) {
            let path = joinPath(directory, name)
            guard let info = fileInfo(path, follow: false) else { throw VulcanusError(String(cString: strerror(errno))) }
            if info.isSymlink {
                let relative = String(path.dropFirst(stage.count + 1))
                let target = try FileManager.default.destinationOfSymbolicLink(atPath: path)
                _ = try linkPath(entry: relative, target: target)
                // Transitive links too; broken links stay harmless but must be lexically safe.
                if let real = try? canonicalPath(path), !isWithin(real, (try? canonicalPath(stage)) ?? stage) {
                    throw VulcanusError("Archive link escapes the extraction folder.")
                }
            } else if info.isDirectory {
                try validateTree(stage: stage, directory: path)
            } else if !info.isRegular {
                throw VulcanusError("Archive contains a special file.")
            }
        }
    }
}
