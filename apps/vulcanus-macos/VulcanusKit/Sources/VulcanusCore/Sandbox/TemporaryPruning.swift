import Foundation

/// Keeps the harness profiles' private `tmp` folders from growing without bound. Agents write
/// intermediates there (`TMPDIR`), and media work leaves gigabytes behind (a media session left
/// 6.5 GB). Called only while no run is active: entries untouched for `maxAge` go, then the
/// oldest ones until the folder is under `maxBytes`.
public struct TemporaryPruning: Sendable {
    public var maxAge: TimeInterval
    public var maxBytes: Int64

    public static let standard = TemporaryPruning(maxAge: 30 * 60, maxBytes: 2 << 30)

    public init(maxAge: TimeInterval, maxBytes: Int64) {
        self.maxAge = maxAge
        self.maxBytes = maxBytes
    }

    /// Prunes one `tmp` folder; returns the bytes removed. Missing folders are fine.
    @discardableResult
    public func prune(_ folder: URL, now: Date = Date()) -> Int64 {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: folder.path) else { return 0 }
        var entries = names.map { name -> (url: URL, modified: Date, bytes: Int64) in
            let url = folder.appending(path: name)
            let (modified, bytes) = Self.measure(url)
            return (url, modified, bytes)
        }
        var removed: Int64 = 0
        func remove(_ url: URL, _ bytes: Int64) {
            if (try? fm.removeItem(at: url)) != nil { removed += bytes }
        }
        for entry in entries where now.timeIntervalSince(entry.modified) > maxAge { remove(entry.url, entry.bytes) }
        entries.removeAll { !fm.fileExists(atPath: $0.url.path) }
        var total = entries.reduce(Int64(0)) { $0 + $1.bytes }
        for entry in entries.sorted(by: { $0.modified < $1.modified }) where total > maxBytes {
            remove(entry.url, entry.bytes)
            total -= entry.bytes
        }
        return removed
    }

    /// The newest modification time anywhere in an entry, and its size on disk (links not followed).
    static func measure(_ url: URL) -> (Date, Int64) {
        let keys: Set<URLResourceKey> = [.contentModificationDateKey, .totalFileAllocatedSizeKey, .isSymbolicLinkKey]
        let own = try? url.resourceValues(forKeys: keys)
        var newest = own?.contentModificationDate ?? .distantPast
        var bytes = Int64(own?.totalFileAllocatedSize ?? 0)
        if own?.isSymbolicLink != true,
            let walker = FileManager.default.enumerator(at: url, includingPropertiesForKeys: Array(keys), options: [], errorHandler: { _, _ in true })
        {
            for case let child as URL in walker {
                let values = try? child.resourceValues(forKeys: keys)
                if let date = values?.contentModificationDate, date > newest { newest = date }
                bytes += Int64(values?.totalFileAllocatedSize ?? 0)
            }
        }
        return (newest, bytes)
    }
}
