import CoreServices
import Darwin
import Foundation

/// The working folder as the board sees it: listing, change notifications, file operations and
/// validated file access for the viewers. Ported from `workspace.rs`. Every path is relative to
/// the working folder (`""` is the root) and `/`-separated.
public final class Workspace: @unchecked Sendable {
    /// Sent with every HTML page the board renders: `sandbox allow-scripts` without
    /// `allow-same-origin` gives the page an opaque origin (no app, files, storage or network).
    public static let htmlContentSecurityPolicy =
        "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'"

    /// At most this many entries are listed; the listing says when there are more.
    public static let listingLimit = 400

    private let lock = ReadWriteLock()
    private var root: WorkspaceRoot?
    private let generation = Locked<UInt64>(0)
    private let watcher = Locked<DirectoryWatcher?>(nil)
    private let queue = DispatchQueue(label: "dev.vulcanus.workspace", qos: .userInitiated, attributes: .concurrent)

    public init() {}

    /// The canonical working folder, if one is selected and still in place.
    public var rootPath: String? { lock.read { root?.path } }

    /// Selects the working folder. A missing folder simply disables the workspace.
    public func setRoot(_ path: String?) throws {
        unwatch()
        try lock.write {
            generation.withLock { $0 += 1 }
            root = nil
            guard let path, !path.isEmpty, FileManager.default.fileExists(atPath: path) else { return }
            root = try WorkspaceRoot(path: path)
        }
    }

    /// Runs `body` off the cooperative pool, against the folder selected when the call was made.
    private func perform<T: Sendable>(_ changed: String, _ body: @escaping @Sendable (WorkspaceRoot) throws -> T) async throws -> T {
        let expected = generation.withLock { $0 }
        return try await withCheckedThrowingContinuation { continuation in
            queue.async { [self] in
                continuation.resume(
                    with: Result {
                        try lock.read {
                            guard generation.withLock({ $0 }) == expected else { throw VulcanusError(changed) }
                            guard let root else { throw VulcanusError("No working folder is selected.") }
                            return try body(root)
                        }
                    })
            }
        }
    }

    private func operation<T: Sendable>(_ body: @escaping @Sendable (WorkspaceRoot) throws -> T) async throws -> T {
        try await perform("The working folder changed before the operation started.") { root in
            try root.ensureIdentity()
            return try body(root)
        }
    }

    // MARK: - Reading

    public func list(_ path: String) async throws -> DirListing {
        try await perform("The working folder changed before the listing started.") { root in
            let directory = try root.directory(path)
            let visible = try FileManager.default.contentsOfDirectory(atPath: directory).filter { !$0.hasPrefix(".") }.sorted()
            var entries: [DirEntry] = []
            for name in visible.prefix(Self.listingLimit) {
                let full = joinPath(directory, name)
                // No metadata or child names through a link that points outside.
                guard (try? root.check(full)) != nil else { continue }
                var info = stat()
                guard stat(full, &info) == 0 else { continue }
                let isFolder = info.st_mode & S_IFMT == S_IFDIR
                let modified = Int64(info.st_mtimespec.tv_sec) * 1000 + Int64(info.st_mtimespec.tv_nsec) / 1_000_000
                var children: Int?
                if isFolder {
                    children = ((try? FileManager.default.contentsOfDirectory(atPath: full)) ?? []).filter { !$0.hasPrefix(".") }.count
                }
                entries.append(
                    DirEntry(
                        name: name, path: try root.relative(full), kind: FileNames.kind(name, directory: isFolder),
                        ext: isFolder ? "" : FileNames.ext(name), size: isFolder ? 0 : Int64(info.st_size), mtimeMs: modified, children: children))
            }
            try root.ensureIdentity()
            return DirListing(path: path, entries: entries, truncated: visible.count > Self.listingLimit)
        }
    }

    /// The absolute path of an entry inside the working folder (for "open with" and "reveal").
    public func absolute(_ path: String) throws -> URL {
        try lock.read {
            guard let root else { throw VulcanusError("No working folder is selected.") }
            return URL(filePath: try root.resolve(path))
        }
    }

    /// The real location of a regular file inside the working folder, for native viewers.
    public func fileURL(_ path: String) throws -> URL {
        try lock.read {
            guard let root else { throw VulcanusError("No working folder is selected.") }
            let full = try root.resolve(path)
            _ = try root.openFile(full)
            return URL(filePath: try root.check(full))
        }
    }

    /// Reads a regular file inside the working folder, failing beyond `limit` bytes.
    public func read(_ path: String, limit: Int) async throws -> Data {
        try await perform("The working folder changed before the file was read.") { root in
            let handle = try root.openFile(try root.resolve(path))
            let data = try handle.read(upToCount: limit + 1) ?? Data()
            if data.count > limit { throw VulcanusError("This file is too large to show here.") }
            return data
        }
    }

    /// The first `count` bytes of a regular file inside the working folder (excerpts, previews).
    public func read(_ path: String, prefix count: Int) async throws -> Data {
        try await perform("The working folder changed before the file was read.") { root in
            try root.openFile(try root.resolve(path)).read(upToCount: count) ?? Data()
        }
    }

    // MARK: - Watching

    /// Watches one folder (not its subfolders); `onChange` gets its path after changes settle.
    public func watch(_ path: String, onChange: @escaping @Sendable (String) -> Void) {
        unwatch()
        let current = generation.withLock { $0 }
        guard let directory = lock.read({ try? root?.directory(path) }) else { return }
        let watcher = DirectoryWatcher(directory: directory) { [weak self] in
            guard let self, self.generation.withLock({ $0 }) == current else { return }
            onChange(path)
        }
        self.watcher.withLock { $0 = watcher }
    }

    public func unwatch() {
        let old = watcher.withLock { value -> DirectoryWatcher? in
            defer { value = nil }
            return value
        }
        old?.stop()
    }

    public func dispose() {
        unwatch()
        generation.withLock { $0 += 1 }
    }

    // MARK: - Operations

    public func createFolder(in parent: String, named name: String) async throws -> String {
        try await operation { root in
            try FileNames.validate(name)
            let target = try FileNames.free(in: try root.directory(parent), name)
            try root.ensureIdentity()
            guard mkdir(target, 0o777) == 0 else { throw VulcanusError(String(cString: strerror(errno))) }
            return try root.relative(target)
        }
    }

    public func createFile(in parent: String, named name: String, content: String = "") async throws -> String {
        try await operation { root in
            try FileNames.validate(name)
            let target = try FileNames.free(in: try root.directory(parent), name)
            try root.ensureIdentity()
            let fd = open(target, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0o666)
            guard fd >= 0 else { throw VulcanusError(String(cString: strerror(errno))) }
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            try handle.write(contentsOf: Data(content.utf8))
            return try root.relative(target)
        }
    }

    public func rename(_ path: String, to name: String) async throws -> String {
        try await operation { root in
            try FileNames.validate(name)
            let source = try root.source(path)
            if lastComponent(source) == name { return path }
            let target = joinPath(parentPath(source) ?? "/", name)
            try root.ensureIdentity()
            do {
                try renameNoReplace(source, target)
            } catch let error as POSIXError where error.code == .EEXIST {
                throw VulcanusError("\"\(name)\" already exists in this folder.")
            }
            return try root.relative(target)
        }
    }

    /// Moves entries into `destination`; returns their new paths (unchanged when already there).
    public func move(_ paths: [String], to destination: String) async throws -> [String] {
        try await operation { root in try Self.transfer(root, paths, destination, moving: true) }
    }

    /// Copies entries into `destination` under free names; returns the new paths.
    public func copy(_ paths: [String], to destination: String) async throws -> [String] {
        try await operation { root in try Self.transfer(root, paths, destination, moving: false) }
    }

    /// Moves entries to the system Trash, after validating all of them.
    public func trash(_ paths: [String]) async throws {
        try await operation { root in
            let sources = try paths.map { try root.source($0) }
            for source in sources {
                try root.ensureIdentity()
                try root.check(source)
                try FileManager.default.trashItem(at: URL(filePath: source), resultingItemURL: nil)
            }
        }
    }

    public func compress(_ paths: [String], name: String) async throws -> String {
        try await operation { root in try Archives.compress(root, paths: paths, name: name) }
    }

    public func extract(_ path: String) async throws -> String {
        try await operation { root in try Archives.extract(root, path: path) }
    }

    private static func transfer(_ root: WorkspaceRoot, _ paths: [String], _ destination: String, moving: Bool) throws -> [String] {
        let directory = try root.directory(destination)
        let realDestination = try root.check(directory)
        var changed: [String] = []
        for path in paths {
            let source = try root.source(path)
            let realSource = try root.check(source)
            if isWithin(realDestination, realSource) {
                throw VulcanusError("Can't \(moving ? "move" : "copy") \"\(lastComponent(source))\" into itself.")
            }
            if moving, try root.check(parentPath(source) ?? "/") == realDestination {
                changed.append(path)
                continue
            }
            let target = try FileNames.free(in: directory, lastComponent(source))
            if moving {
                try root.ensureIdentity()
                do {
                    try renameNoReplace(source, target)
                } catch let error as POSIXError where error.code == .EXDEV {
                    try copyTree(root, source, target)
                    try root.ensureIdentity()
                    try root.check(source)
                    try FileManager.default.removeItem(atPath: source)
                }
            } else {
                try copyTree(root, source, target)
            }
            changed.append(try root.relative(target))
        }
        return changed
    }

    /// Copies a tree, never overwriting. Links are recreated pointing at their real target, which
    /// must be inside the working folder; files are cloned (APFS) or streamed.
    private static func copyTree(_ root: WorkspaceRoot, _ source: String, _ target: String) throws {
        try root.ensureIdentity()
        guard let info = fileInfo(source, follow: false) else { throw VulcanusError(String(cString: strerror(errno))) }
        if info.isSymlink {
            // Preserve the link's meaning even when a relative link is copied elsewhere.
            let real = try root.check(source)
            try FileManager.default.createSymbolicLink(atPath: target, withDestinationPath: real)
        } else if info.isDirectory {
            try root.check(source)
            guard mkdir(target, 0o700) == 0 else { throw VulcanusError(String(cString: strerror(errno))) }
            for name in try FileManager.default.contentsOfDirectory(atPath: source) {
                try copyTree(root, joinPath(source, name), joinPath(target, name))
            }
            chmod(target, info.mode & 0o7777)
        } else if info.isRegular {
            let input = try root.openFile(source)
            // clonefile never replaces an existing target; it fails across volumes, then stream.
            if fclonefileat(input.fileDescriptor, AT_FDCWD, target, 0) != 0 {
                guard errno == ENOTSUP || errno == EXDEV else { throw VulcanusError(String(cString: strerror(errno))) }
                let fd = open(target, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0o600)
                guard fd >= 0 else { throw VulcanusError(String(cString: strerror(errno))) }
                let output = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
                while let chunk = try input.read(upToCount: 1 << 20), !chunk.isEmpty { try output.write(contentsOf: chunk) }
                fchmod(fd, info.mode & 0o7777)
            }
        } else {
            throw VulcanusError("Special files cannot be copied.")
        }
    }
}

/// FSEvents on one folder (direct children only), debounced by 150 ms.
final class DirectoryWatcher: @unchecked Sendable {
    private var stream: FSEventStreamRef?
    private let queue = DispatchQueue(label: "dev.vulcanus.workspace.watch")
    private static let onQueue = DispatchSpecificKey<Bool>()
    private let directory: String
    private let onChange: @Sendable () -> Void
    private var pending: DispatchWorkItem?
    private var stopped = false

    init(directory: String, onChange: @escaping @Sendable () -> Void) {
        self.directory = (try? canonicalPath(directory)) ?? directory
        self.onChange = onChange
        queue.setSpecific(key: Self.onQueue, value: true)
        var context = FSEventStreamContext(
            version: 0, info: Unmanaged.passUnretained(self).toOpaque(), retain: nil, release: nil, copyDescription: nil)
        let callback: FSEventStreamCallback = { _, info, count, paths, _, _ in
            guard let info else { return }
            let watcher = Unmanaged<DirectoryWatcher>.fromOpaque(info).takeUnretainedValue()
            let paths = Unmanaged<CFArray>.fromOpaque(paths).takeUnretainedValue() as? [String] ?? []
            watcher.received(paths.prefix(count))
        }
        let flags = FSEventStreamCreateFlags(kFSEventStreamCreateFlagFileEvents | kFSEventStreamCreateFlagUseCFTypes | kFSEventStreamCreateFlagNoDefer)
        stream = FSEventStreamCreate(
            nil, callback, &context, [self.directory] as CFArray, FSEventStreamEventId(kFSEventStreamEventIdSinceNow), 0.03, flags)
        if let stream {
            FSEventStreamSetDispatchQueue(stream, queue)
            FSEventStreamStart(stream)
        }
    }

    /// Runs on `queue`.
    private func received(_ paths: ArraySlice<String>) {
        guard !stopped else { return }
        // Non-recursive: the folder itself or its direct children.
        let relevant = paths.contains { path in
            let real = path.hasSuffix("/") ? String(path.dropLast()) : path
            return real == directory || parentPath(real) == directory
        }
        guard relevant else { return }
        pending?.cancel()
        let item = DispatchWorkItem { [weak self] in
            guard let self, !self.stopped else { return }
            self.onChange()
        }
        pending = item
        queue.asyncAfter(deadline: .now() + 0.15, execute: item)
    }

    func stop() {
        // A callback may stop its own watcher; it already runs on the queue.
        if DispatchQueue.getSpecific(key: Self.onQueue) == true { return stopOnQueue() }
        queue.sync { stopOnQueue() }
    }

    private func stopOnQueue() {
        do {
            stopped = true
            pending?.cancel()
            if let stream {
                FSEventStreamStop(stream)
                FSEventStreamInvalidate(stream)
                FSEventStreamRelease(stream)
            }
            stream = nil
        }
    }

    deinit {
        if let stream {
            FSEventStreamStop(stream)
            FSEventStreamInvalidate(stream)
            FSEventStreamRelease(stream)
        }
    }
}

/// A `pthread_rwlock`: many readers (listings, operations) or one writer (selecting a folder).
final class ReadWriteLock: @unchecked Sendable {
    private var lock = pthread_rwlock_t()

    init() { pthread_rwlock_init(&lock, nil) }
    deinit { pthread_rwlock_destroy(&lock) }

    func read<T>(_ body: () throws -> T) rethrows -> T {
        pthread_rwlock_rdlock(&lock)
        defer { pthread_rwlock_unlock(&lock) }
        return try body()
    }

    func write<T>(_ body: () throws -> T) rethrows -> T {
        pthread_rwlock_wrlock(&lock)
        defer { pthread_rwlock_unlock(&lock) }
        return try body()
    }
}
