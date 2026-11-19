import SwiftUI
import VulcanusCore

/// How much each clipping shows: Large is the full clipping (thumbnail, excerpt, details),
/// Medium the same at about three quarters, Small a Finder-like tile (thumbnail and name).
enum BoardDensity: String, CaseIterable, Identifiable, Sendable {
    case large, medium, small

    var id: Self { self }
    var title: String {
        switch self {
        case .large: "Large"
        case .medium: "Medium"
        case .small: "Small"
        }
    }
    var symbol: String {
        switch self {
        case .large: "square.grid.2x2"
        case .medium: "square.grid.3x3"
        case .small: "square.grid.4x3.fill"
        }
    }
    /// ⌘1, ⌘2, ⌘3, like Finder's view keys.
    var key: Character {
        switch self {
        case .large: "1"
        case .medium: "2"
        case .small: "3"
        }
    }
    /// Column width; clippings vary around it so the board reads pinned by hand, not tiled.
    var columnWidth: CGFloat { self == .large ? 232 : self == .medium ? 176 : 124 }
    /// Horizontal space between columns.
    var gap: CGFloat { self == .large ? 34 : self == .medium ? 26 : 20 }
    /// Vertical rhythm between clippings.
    var spacing: CGFloat { self == .large ? 36 : self == .medium ? 28 : 24 }
    /// Odd columns start lower, so rows never line up like a table.
    var oddOffset: CGFloat { self == .large ? 30 : self == .medium ? 22 : 14 }
    var maxColumns: Int { self == .large ? 6 : self == .medium ? 8 : 12 }
    /// Inner padding of a clipping.
    var padding: CGFloat { self == .large ? 10 : self == .medium ? 8 : 7 }
}

/// How the board orders a folder. "As it happens" keeps the agent's new files on top and every
/// clipping where it landed; the others are strict orders that re-flow when files change.
enum BoardSort: String, CaseIterable, Identifiable, Sendable {
    case live, name, kind, date, size

    var id: Self { self }
    var title: String {
        switch self {
        case .live: "As It Happens"
        case .name: "Name"
        case .kind: "Kind"
        case .date: "Date Modified"
        case .size: "Size"
        }
    }
}

extension EnvironmentValues {
    @Entry var boardDensity: BoardDensity = .large
}

/// Board geometry and formatting, ported from `masonry.ts`, `clipping.tsx` and `files.ts`.
enum BoardLayout {
    /// Videos are landscape: their card spans two columns so the whole frame shows.
    static func span(_ kind: FileKind) -> Int { kind == .video ? 2 : 1 }

    static func width(_ kind: FileKind, _ density: BoardDensity = .large) -> CGFloat {
        if span(kind) == 2 { return 2 * density.columnWidth + density.gap }
        let large: CGFloat =
            switch kind {
            case .folder: 196
            case .text: 208
            case .pdf: 190
            case .audio, .image, .html: 232
            case .video: 224
            case .archive, .other: 188
            }
        switch density {
        case .large: return large
        case .medium: return (large * 0.76).rounded()
        case .small: return kind == .folder ? 116 : 112
        }
    }

    /// Rough height of each kind, so columns stay balanced before thumbnails have loaded.
    static func estimate(_ kind: FileKind, _ density: BoardDensity = .large) -> CGFloat {
        let large: CGFloat =
            switch kind {
            case .folder: 110
            case .image: 220
            case .audio: 114
            case .video: 290
            case .pdf: 270
            case .text: 156
            case .archive: 104
            case .other: 106
            case .html: 220
            }
        return large * (density == .large ? 1 : density == .medium ? 0.72 : 0.5)
    }

    /// Roughly square for the number of entries (smaller clippings, more columns), but no more
    /// than fit the panel at full zoom (so text stays readable); between 2 and the density's maximum.
    static func columnCount(entries: Int, viewportWidth: CGFloat, density: BoardDensity = .large) -> Int {
        let bySquare = Int(ceil(sqrt(Double(entries)) * 1.15 * 232 / density.columnWidth))
        let byWidth =
            viewportWidth > 0 ? Int(floor((viewportWidth - 96 + density.gap) / (density.columnWidth + density.gap))) : bySquare
        return min(max(min(bySquare, byWidth), 2), density.maxColumns)
    }

    static func boardWidth(columns: Int, density: BoardDensity = .large) -> CGFloat {
        CGFloat(columns) * density.columnWidth + CGFloat(columns - 1) * density.gap
    }

    /// Masonry: each entry goes to the shortest column. `placed` remembers each entry's column,
    /// so clippings already on the board keep their place and a new file drops in on top of its
    /// column without shoving the rest around.
    static func distribute(
        _ entries: [DirEntry], columns count: Int, placed: inout [String: Int], density: BoardDensity = .large
    ) -> [[DirEntry]] {
        // The first arrangement reads in order, top to bottom; later arrivals go on top.
        let first = placed.isEmpty
        var columns = Array(repeating: [DirEntry](), count: count)
        var heights = Array(repeating: CGFloat(0), count: count)
        var arrivals: [DirEntry] = []
        // A wide card occupies its column and the next one.
        func wide(_ entry: DirEntry) -> Bool { span(entry.kind) == 2 && count > 1 }
        func add(_ entry: DirEntry, at column: Int) {
            let cells = wide(entry) ? [column, column + 1] : [column]
            let top = cells.map { heights[$0] }.max() ?? 0
            for cell in cells { heights[cell] = top + estimate(entry.kind, density) + density.spacing }
        }
        for entry in entries {
            guard let stored = placed[entry.path], stored < count else {
                arrivals.append(entry)
                continue
            }
            let column = wide(entry) ? min(stored, count - 2) : stored
            columns[column].append(entry)
            add(entry, at: column)
        }
        for entry in arrivals {
            let candidates = wide(entry) ? Array(0..<(count - 1)) : Array(heights.indices)
            func top(_ column: Int) -> CGFloat { wide(entry) ? max(heights[column], heights[column + 1]) : heights[column] }
            let target = candidates.min { top($0) < top($1) } ?? 0
            placed[entry.path] = target
            if first { columns[target].append(entry) } else { columns[target].insert(entry, at: 0) }
            add(entry, at: target)
        }
        return columns
    }

    /// Per-name tilt (−1.5° … +1.5°) and left nudge (0–11 pt): a file looks the same every
    /// time, and the board stays a little hand-placed.
    static func tilt(_ name: String) -> Double { Double(Brand.hash(name) % 301) / 100 - 1.5 }
    static func nudge(_ name: String) -> CGFloat { CGFloat((Brand.hash(name) >> 7) % 12) }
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
        if total >= 3600 { return "\(total / 3600):\(String(format: "%02d:%02d", total / 60 % 60, total % 60))" }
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

    /// The caption's detail line, longest first: size · kind detail · age, then without the size,
    /// then without the detail.
    static func metaVariants(_ entry: DirEntry, facts: MediaFacts.Facts?) -> [String] {
        guard entry.kind != .folder else { return [meta(entry)] }
        let size = bytes(entry.size)
        let age = ago(entry.modified)
        var detail: String?
        if let seconds = facts?.duration { detail = duration(seconds) }
        if let pages = facts?.pages, pages > 0 { detail = "\(pages) \(pages == 1 ? "page" : "pages")" }
        guard let detail else { return [meta(entry)] }
        return ["\(size) · \(detail) · \(age)", "\(detail) · \(age)", "\(size) · \(age)"]
    }

    static func meta(_ entry: DirEntry) -> String {
        if entry.kind == .folder {
            let count = entry.children ?? 0
            return "\(count) \(count == 1 ? "item" : "items")"
        }
        return "\(bytes(entry.size)) · \(ago(entry.modified))"
    }
}

/// The masonry as one layout, so a clipping that changes column or slides up is the same view
/// moving (and animates), not a view torn down in one stack and rebuilt in another. Each
/// subview names its column; within a column they stack in order.
struct MasonryLayout: Layout {
    let columns: Int
    var density: BoardDensity = .large

    struct Column: LayoutValueKey {
        static let defaultValue = 0
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let frames = place(subviews)
        // At least the columns' width; wider (and taller) when a card was placed further out.
        return CGSize(
            width: max(BoardLayout.boardWidth(columns: columns, density: density), frames.map(\.maxX).max() ?? 0),
            height: frames.map(\.maxY).max() ?? 0)
    }

    /// How many columns a card covers (wide video cards: two).
    struct Span: LayoutValueKey {
        static let defaultValue = 1
    }

    /// A card placed by hand: its origin. It leaves the flow, and the others close up behind it.
    struct Pinned: LayoutValueKey {
        static let defaultValue: CGPoint? = nil
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (subview, frame) in zip(subviews, place(subviews)) {
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), anchor: .topLeading,
                proposal: ProposedViewSize(width: frame.width, height: nil))
        }
    }

    /// Cards are placed in board order (each column's top-to-bottom order); a wide card starts
    /// below the taller of its two columns and pushes both down.
    private func place(_ subviews: Subviews) -> [CGRect] {
        var heights = (0..<columns).map { $0 % 2 == 1 ? density.oddOffset : 0 }
        var started = Array(repeating: false, count: columns)
        return subviews.map { subview in
            let wide = subview[Span.self] == 2 && columns > 1
            if let pinned = subview[Pinned.self] {
                let width = wide ? 2 * density.columnWidth + density.gap : density.columnWidth
                let size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
                return CGRect(origin: pinned, size: size)
            }
            let column = min(max(subview[Column.self], 0), columns - (wide ? 2 : 1))
            let cells = wide ? [column, column + 1] : [column]
            let width = wide ? 2 * density.columnWidth + density.gap : density.columnWidth
            let size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
            var top = cells.map { heights[$0] }.max() ?? 0
            // A card collapsing as it leaves (height 0) takes no gap either.
            if size.height > 0 {
                if cells.contains(where: { started[$0] }) { top += density.spacing }
                for cell in cells { started[cell] = true }
            }
            let frame = CGRect(x: CGFloat(column) * (density.columnWidth + density.gap), y: top, width: size.width, height: size.height)
            for cell in cells { heights[cell] = top + size.height }
            return frame
        }
    }
}

/// How a clipping arrives and leaves. It collapses its own height as it goes, so its neighbours
/// slide into the gap during the same animation.
struct ClippingPassage: Transition {
    enum Exit: Equatable {
        case fade
        /// Trashed: tips over and falls away.
        case fall
        /// Moved into a folder on the board: flies into that card (the offset to its centre).
        case fly(CGSize)
    }

    var exit: Exit
    var reduceMotion: Bool

    /// Leaving is quicker than arriving and accelerates away.
    static func transition(_ exit: Exit, reduceMotion: Bool) -> AnyTransition {
        let passage = AnyTransition(ClippingPassage(exit: exit, reduceMotion: reduceMotion))
        if reduceMotion { return passage.animation(.easeInOut(duration: 0.2)) }
        switch exit {
        case .fall: return passage.animation(.easeIn(duration: Motion.s(0.28)))
        case .fade: return passage.animation(.easeOut(duration: Motion.s(0.22)))
        // Picks up speed, then settles into the folder.
        case .fly: return passage.animation(.timingCurve(0.45, 0, 0.2, 1, duration: Motion.s(0.45)))
        }
    }

    func body(content: Content, phase: TransitionPhase) -> some View {
        var scale: CGFloat = 1
        var angle: Double = 0
        var offset = CGSize.zero
        var opacity: Double = phase.isIdentity ? 1 : 0
        if phase == .didDisappear && !reduceMotion {
            switch exit {
            case .fade: scale = 0.94
            case .fall:
                angle = 16
                offset = CGSize(width: 18, height: 150)
                scale = 0.9
            case .fly(let vector):
                // Stays solid so the eye can follow it all the way into the folder.
                scale = 0.05
                offset = vector
                opacity = 1
            }
        }
        return content
            .scaleEffect(scale)
            .rotationEffect(.degrees(angle))
            .offset(offset)
            .opacity(opacity)
            // The card keeps its own size and text; only its slot in the column collapses.
            .fixedSize(horizontal: false, vertical: true)
            .frame(height: phase.isIdentity ? nil : 0, alignment: .top)
    }
}

/// Entering a folder dives into its card: the board grows out of view around it while the folder's
/// own board grows in from the same point. Going back out runs the other way, into the card of the
/// folder we left.
struct FolderPassage: Transition {
    var deeper: Bool
    /// The point it happens around, in board coordinates (each board converts it with its own size).
    var anchor: CGPoint?
    var reduceMotion: Bool

    func body(content: Content, phase: TransitionPhase) -> some View {
        let near: CGFloat = 1.7
        let far: CGFloat = 0.3
        let scale: CGFloat =
            switch phase {
            case .identity: 1
            case .willAppear: deeper ? far : near
            case .didDisappear: deeper ? near : far
            }
        let anchor = anchor
        return content
            .visualEffect { view, proxy in
                let size = proxy.size
                let unit =
                    anchor.map { point in
                        UnitPoint(
                            x: size.width > 0 ? min(max(point.x / size.width, 0), 1) : 0.5,
                            y: size.height > 0 ? min(max(point.y / size.height, 0), 1) : 0)
                    } ?? .top
                return view.scaleEffect(reduceMotion ? 1 : scale, anchor: unit)
            }
            .opacity(phase.isIdentity ? 1 : 0)
    }

    /// The board left behind clears quickly, so the two never sit half-visible on top of each
    /// other; the arriving one grows in over the whole dive.
    static func transition(deeper: Bool, anchor: CGPoint?, reduceMotion: Bool) -> AnyTransition {
        let passage = FolderPassage(deeper: deeper, anchor: anchor, reduceMotion: reduceMotion)
        guard !reduceMotion else { return AnyTransition(passage).animation(.easeInOut(duration: 0.2)) }
        return .asymmetric(
            insertion: AnyTransition(passage).animation(.timingCurve(0.2, 0.7, 0.2, 1, duration: Motion.s(0.5))),
            removal: AnyTransition(passage).animation(.easeOut(duration: Motion.s(0.2))))
    }
}
