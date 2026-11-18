import Foundation
import VulcanusCore

/// Board geometry and formatting, ported from `masonry.ts`, `clipping.tsx` and `files.ts`.
enum BoardLayout {
    /// Column width; clippings vary around it so the board reads pinned by hand, not tiled.
    static let columnWidth: CGFloat = 232
    /// Horizontal space between columns.
    static let gap: CGFloat = 34
    /// Vertical rhythm between clippings.
    static let spacing: CGFloat = 36
    /// Odd columns start lower, so rows never line up like a table.
    static let oddOffset: CGFloat = 30
    /// Height of a live HTML page on the board.
    static let htmlHeight: CGFloat = 520

    static func width(_ kind: FileKind) -> CGFloat {
        switch kind {
        case .folder: 196
        case .text: 208
        case .pdf: 190
        case .audio, .image, .html: 232
        case .video: 224
        case .archive, .other: 188
        }
    }

    /// Rough height of each kind, so columns stay balanced before thumbnails have loaded.
    static func estimate(_ kind: FileKind) -> CGFloat {
        switch kind {
        case .folder: 110
        case .image: 220
        case .audio: 114
        case .video: 176
        case .pdf: 270
        case .text: 156
        case .archive: 104
        case .other: 106
        case .html: 260
        }
    }

    /// Roughly square for the number of entries, but no more than fit the panel at full zoom
    /// (so text stays readable); between 2 and 6.
    static func columnCount(entries: Int, viewportWidth: CGFloat) -> Int {
        let bySquare = Int(ceil(sqrt(Double(entries)) * 1.15))
        let byWidth = viewportWidth > 0 ? Int(floor((viewportWidth - 96 + gap) / (columnWidth + gap))) : bySquare
        return min(max(min(bySquare, byWidth), 2), 6)
    }

    static func boardWidth(columns: Int) -> CGFloat {
        CGFloat(columns) * columnWidth + CGFloat(columns - 1) * gap
    }

    /// Masonry: each entry goes to the shortest column. `placed` remembers each entry's column,
    /// so clippings already on the board keep their place and a new file drops in on top of its
    /// column without shoving the rest around.
    static func distribute(_ entries: [DirEntry], columns count: Int, placed: inout [String: Int]) -> [[DirEntry]] {
        var columns = Array(repeating: [DirEntry](), count: count)
        var heights = Array(repeating: CGFloat(0), count: count)
        var arrivals: [DirEntry] = []
        for entry in entries {
            guard let column = placed[entry.path], column < count else {
                arrivals.append(entry)
                continue
            }
            columns[column].append(entry)
            heights[column] += estimate(entry.kind) + spacing
        }
        for entry in arrivals {
            let target = heights.indices.min { heights[$0] < heights[$1] } ?? 0
            placed[entry.path] = target
            columns[target].insert(entry, at: 0)
            heights[target] += estimate(entry.kind) + spacing
        }
        return columns
    }

    /// Per-name tilt (−2.6° … +2.6°), left nudge (0–19 pt) and paper variant: a file looks the
    /// same every time.
    static func tilt(_ name: String) -> Double { Double(Brand.hash(name) % 521) / 100 - 2.6 }
    static func nudge(_ name: String) -> CGFloat { CGFloat((Brand.hash(name) >> 7) % 20) }
    static func paper(_ name: String) -> Int { Int((Brand.hash(name) >> 3) % 6) }
}

enum Format {
    static func bytes(_ bytes: Int64) -> String {
        if bytes < 1024 { return "\(bytes) B" }
        var value = Double(bytes) / 1024
        var unit = 0
        let units = ["KB", "MB", "GB"]
        while value >= 1024 && unit < units.count - 1 {
            value /= 1024
            unit += 1
        }
        return "\(value >= 100 ? String(format: "%.0f", value) : String(format: "%.1f", value)) \(units[unit])"
    }

    static func duration(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds >= 0 else { return "0:00" }
        let total = Int(seconds)
        return "\(total / 60):\(String(format: "%02d", total % 60))"
    }

    static func ago(_ date: Date, now: Date = Date()) -> String {
        let seconds = max(0, Int(now.timeIntervalSince(date).rounded()))
        if seconds < 10 { return "just now" }
        if seconds < 60 { return "\(seconds)s ago" }
        if seconds < 3600 { return "\(seconds / 60)m ago" }
        if seconds < 86400 { return "\(seconds / 3600)h ago" }
        return date.formatted(.dateTime.month(.abbreviated).day())
    }

    static func meta(_ entry: DirEntry) -> String {
        if entry.kind == .folder {
            let count = entry.children ?? 0
            return "\(count) \(count == 1 ? "item" : "items")"
        }
        return "\(bytes(entry.size)) · \(ago(entry.modified))"
    }
}
