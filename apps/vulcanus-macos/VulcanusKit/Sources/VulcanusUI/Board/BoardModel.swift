import Foundation
import Observation
import VulcanusCore

/// The working folder as the board sees it: the folder on screen, kept live by the watcher, with
/// a record of which entries appeared after it was first shown (the agent's new files).
/// Mirrors `use-directory.ts`.
@MainActor
@Observable
final class BoardModel {
    /// Folder on the board, relative to the working folder ("" is the root).
    private(set) var path = ""
    private(set) var listing: DirListing?
    private(set) var loading = false
    private(set) var error: String?
    /// Paths that appeared after their folder was first shown.
    private(set) var fresh: Set<String> = []
    /// The viewer's file, if open.
    var viewing: DirEntry?
    /// Explorer selection, in no particular order.
    var selection: Set<String> = [] {
        didSet { if selection != oldValue { selectionSent = false } }
    }
    /// The selection was attached to a message already: it is not attached again until it changes.
    var selectionSent = false

    /// What the next message carries as context: the selected files, in board order, unless they
    /// were just sent.
    var contextEntries: [DirEntry] { selectionSent ? [] : selectedEntries }
    /// Anchor for shift-extended selection.
    var anchor: String?
    /// Cards the person placed by hand on this folder's board (card origin, in the masonry's own
    /// coordinates). Purely visual: files do not move. Remembered per folder on this Mac.
    private(set) var positions: [String: CGPoint] = [:]
    /// The card a drag was started on, so a multi-card drag keeps the cards' arrangement.
    var dragAnchor: String?

    /// Cards being dragged on the board: the cards themselves follow the pointer (at board scale),
    /// lifted, tilting a little with the drag's speed.
    struct LiveDrag: Equatable {
        var paths: [String]
        var translation: CGSize
        /// Horizontal speed, for the tilt (points per second, board scale).
        var velocity: CGFloat
    }
    var live: LiveDrag?
    /// Where dropped cards stay drawn while they leave or settle (their offset from rest).
    var parked: [String: CGSize] = [:]
    /// A breadcrumb segment under a live drag (its folder), highlighted on the title.
    var crumbTarget: String?

    /// What is being dragged: the selection when the drag began (it survives opening a folder
    /// mid-drag, which clears the selection).
    var dragging: [String] = []
    /// Cut or copied paths, waiting for a paste.
    var clipboard: (cut: Bool, paths: [String])?
    /// Short confirmations and failures at the bottom of the board.
    private(set) var toast: Toast?
    /// Files still being written (modified within the last moments): they show the ink drying.
    private(set) var writing: Set<String> = []
    /// Folders whose contents just grew, with a counter that makes their card bump once per change.
    private(set) var bumps: [String: Int] = [:]
    /// How entries that are about to disappear leave the board, recorded by the action that
    /// removes them; anything else (the agent deleting a file) just fades.
    private(set) var departures: [String: Departure] = [:]
    /// How the last folder change moves: into a folder (`deeper`) or back out, around a point of
    /// the board (the opened folder's card, or the card of the folder we came out of).
    private(set) var passage = Passage(deeper: true, anchor: nil)
    /// Counts folder changes the person asked for (the camera holds still while each plays).
    private(set) var navigations = 0

    enum Departure: Equatable {
        case trash
        /// Into a folder that has a card on the board.
        case into(String)
        /// Anywhere else (a parent folder, the breadcrumb).
        case away
    }

    struct Passage: Equatable {
        var deeper: Bool
        var anchor: CGPoint?
    }

    /// How long after its last change a file still counts as being written.
    static let writingWindow: TimeInterval = 2.5

    struct Toast: Equatable, Identifiable {
        let id = UUID()
        var message: String
        var failed: Bool
    }

    @ObservationIgnored private var workspace: Workspace?
    @ObservationIgnored private var cwd: String?
    @ObservationIgnored private var seen: [String: Set<String>] = [:]
    @ObservationIgnored private var quietUntil: [String: Date] = [:]
    @ObservationIgnored private var loadTask: Task<Void, Never>?
    @ObservationIgnored private var toastTask: Task<Void, Never>?
    @ObservationIgnored private var writingTask: Task<Void, Never>?

    /// How much each clipping shows; remembered on this Mac.
    var density: BoardDensity = BoardDensity(rawValue: UserDefaults.standard.string(forKey: "board.density") ?? "") ?? .large {
        didSet {
            UserDefaults.standard.set(density.rawValue, forKey: "board.density")
            if density != oldValue { tidyUp() }
        }
    }
    /// How the folder is ordered; remembered on this Mac.
    var sort: BoardSort = BoardSort(rawValue: UserDefaults.standard.string(forKey: "board.sort") ?? "") ?? .live {
        didSet {
            UserDefaults.standard.set(sort.rawValue, forKey: "board.sort")
            if sort != oldValue { tidyUp() }
        }
    }

    /// Entries arranged for the board, in the chosen order.
    var entries: [DirEntry] {
        guard let listing, listing.path == path else { return [] }
        return Self.arrange(listing.entries, fresh: fresh, sort: sort)
    }

    /// "As it happens": the agent's new files first, then folders by name, then files newest first.
    /// The strict orders keep folders first (as Finder can), except by date.
    nonisolated static func arrange(_ entries: [DirEntry], fresh: Set<String>, sort: BoardSort = .live) -> [DirEntry] {
        func byName(_ a: DirEntry, _ b: DirEntry) -> Bool { a.name.localizedStandardCompare(b.name) == .orderedAscending }
        let kinds: [FileKind] = [.folder, .image, .video, .audio, .pdf, .text, .html, .archive, .other]
        switch sort {
        case .live:
            func rank(_ entry: DirEntry) -> Int { fresh.contains(entry.path) ? 0 : entry.kind == .folder ? 1 : 2 }
            return entries.sorted { a, b in
                if rank(a) != rank(b) { return rank(a) < rank(b) }
                if a.kind == .folder && b.kind == .folder { return byName(a, b) }
                return a.mtimeMs > b.mtimeMs
            }
        case .name:
            return entries.sorted { a, b in
                (a.kind == .folder) != (b.kind == .folder) ? a.kind == .folder : byName(a, b)
            }
        case .kind:
            return entries.sorted { a, b in
                let (ka, kb) = (kinds.firstIndex(of: a.kind) ?? 9, kinds.firstIndex(of: b.kind) ?? 9)
                return ka != kb ? ka < kb : byName(a, b)
            }
        case .date:
            return entries.sorted { $0.mtimeMs != $1.mtimeMs ? $0.mtimeMs > $1.mtimeMs : byName($0, $1) }
        case .size:
            return entries.sorted { a, b in
                if (a.kind == .folder) != (b.kind == .folder) { return a.kind == .folder }
                if a.kind == .folder { return (a.children ?? 0) != (b.children ?? 0) ? (a.children ?? 0) > (b.children ?? 0) : byName(a, b) }
                return a.size != b.size ? a.size > b.size : byName(a, b)
            }
        }
    }

    var selectedEntries: [DirEntry] { entries.filter { selection.contains($0.path) } }

    // MARK: - Folder

    /// A different working folder starts from its root with a clean slate.
    func attach(_ workspace: Workspace, cwd: String?) {
        guard cwd != self.cwd || self.workspace !== workspace else { return }
        self.workspace = workspace
        self.cwd = cwd
        path = ""
        listing = nil
        error = nil
        fresh = []
        seen = [:]
        viewing = nil
        selection = []
        clipboard = nil
        writing = []
        bumps = [:]
        departures = [:]
        passage = Passage(deeper: true, anchor: nil)
        guard cwd != nil else {
            workspace.unwatch()
            return
        }
        show(path: "")
    }

    /// Opens a folder. `from` is the point of the board it is entered from (its card); going back
    /// out, the board zooms out towards the card of the folder it leaves, if it remembers it.
    func enter(_ target: String, from point: CGPoint? = nil) {
        guard target != path else { return }
        let deeper = target.hasPrefix(path.isEmpty ? "" : path + "/") && target.count > path.count
        var anchor = point
        if !deeper {
            // The child of `target` on the way to where we are: its card is where we come back out.
            let rest = path.dropFirst(target.isEmpty ? 0 : target.count + 1)
            let child = (target.isEmpty ? "" : target + "/") + (rest.split(separator: "/").first.map(String.init) ?? "")
            anchor = BoardFrames.shared.remembered[target]?[child].map { CGPoint(x: $0.midX, y: $0.midY) }
        }
        passage = Passage(deeper: deeper, anchor: anchor)
        navigations += 1
        live = nil
        parked = [:]
        crumbTarget = nil
        viewing = nil
        selection = []
        self.anchor = nil
        show(path: target)
    }

    var parent: String? {
        guard !path.isEmpty else { return nil }
        return path.contains("/") ? String(path[..<path.lastIndex(of: "/")!]) : ""
    }

    /// The folder on screen stays until the next one has been read, so the board can move from one
    /// to the other instead of blinking through an empty state.
    private func show(path target: String) {
        if path != target || listing == nil {
            BoardFrames.shared.remember(path)
        }
        pending = target
        loading = true
        workspace?.watch(target) { [weak self] changed in
            Task { @MainActor in
                guard let self, changed == self.pending else { return }
                self.load(changed)
            }
        }
        load(target)
    }

    /// The folder being opened (equal to `path` once it is on screen).
    @ObservationIgnored private var pending = ""

    func refresh() {
        guard cwd != nil else { return }
        load(pending)
    }

    private func load(_ target: String) {
        guard let workspace else { return }
        loadTask?.cancel()
        loadTask = Task {
            do {
                let next = try await workspace.list(target)
                guard !Task.isCancelled, target == pending else { return }
                let now = Date()
                if let known = seen[target] {
                    let added = next.entries.map(\.path).filter { !known.contains($0) && (quietUntil[$0] ?? .distantPast) < now }
                    fresh.formUnion(added)
                }
                seen[target] = Set(next.entries.map(\.path))
                if target == path, let previous = listing {
                    // A folder that now holds more than before takes the new files in with a bump.
                    let before = Dictionary(previous.entries.map { ($0.path, $0.children ?? 0) }, uniquingKeysWith: { a, _ in a })
                    for entry in next.entries where entry.kind == .folder && (entry.children ?? 0) > (before[entry.path] ?? .max) {
                        bumps[entry.path, default: 0] += 1
                    }
                }
                if target != path {
                    BoardFrames.shared.frames = [:]
                    path = target
                    loadPositions()
                }
                // Hand placements of files that are gone are forgotten.
                let present = Set(next.entries.map(\.path))
                parked = parked.filter { present.contains($0.key) }
                if positions.keys.contains(where: { !present.contains($0) }) {
                    positions = positions.filter { present.contains($0.key) }
                    savePositions()
                }
                listing = next
                error = nil
                forgetDepartures(after: next)
                updateWriting(next, now: now)
                // Entries that disappeared can't stay selected or open.
                let alive = Set(next.entries.map(\.path))
                selection.formIntersection(alive)
                if let viewing, !alive.contains(viewing.path) { self.viewing = nil }
            } catch {
                guard !Task.isCancelled, target == pending else { return }
                if target != path {
                    path = target
                    listing = nil
                }
                self.error = error.userMessage
            }
            loading = false
        }
    }

    /// Files modified within the writing window, and a recheck once the newest of them settles.
    private func updateWriting(_ listing: DirListing, now: Date) {
        let current = listing.entries.filter { entry in
            entry.kind != .folder && now.timeIntervalSince(entry.modified) < Self.writingWindow
                && (quietUntil[entry.path] ?? .distantPast) < now
        }
        let next = Set(current.map(\.path))
        if next != writing { writing = next }
        writingTask?.cancel()
        guard let newest = current.map(\.modified).max() else { return }
        let wait = Self.writingWindow - now.timeIntervalSince(newest) + 0.05
        writingTask = Task {
            try? await Task.sleep(for: .seconds(max(0.05, wait)))
            guard !Task.isCancelled, let listing = self.listing else { return }
            self.updateWriting(listing, now: Date())
        }
    }

    /// Departures stay recorded until their exit has played: an update in the middle of it must
    /// still see how the card is leaving.
    private func forgetDepartures(after listing: DirListing) {
        let gone = departures.keys.filter { path in !listing.entries.contains { $0.path == path } }
        guard !gone.isEmpty else { return }
        Task {
            try? await Task.sleep(for: .seconds(Motion.s(1)))
            for path in gone where self.listing?.entries.contains(where: { $0.path == path }) != true { self.departures[path] = nil }
        }
    }

    // MARK: - Hand placement

    private var positionsKey: String { "board.positions:\(cwd ?? ""):\(path)" }

    private func loadPositions() {
        guard let stored = UserDefaults.standard.dictionary(forKey: positionsKey) as? [String: [Double]] else {
            positions = [:]
            return
        }
        positions = stored.compactMapValues { $0.count == 2 ? CGPoint(x: $0[0], y: $0[1]) : nil }
    }

    private func savePositions() {
        if positions.isEmpty {
            UserDefaults.standard.removeObject(forKey: positionsKey)
        } else {
            UserDefaults.standard.set(positions.mapValues { [Double($0.x), Double($0.y)] }, forKey: positionsKey)
        }
    }

    /// Places cards by hand (their new origins, in the masonry's coordinates).
    func place(_ origins: [String: CGPoint]) {
        guard !origins.isEmpty else { return }
        positions.merge(origins.mapValues { CGPoint(x: max(0, $0.x), y: max(0, $0.y)) }) { _, new in new }
        savePositions()
    }

    /// Back to the automatic layout.
    func tidyUp() {
        guard !positions.isEmpty else { return }
        positions = [:]
        savePositions()
    }

    var hasHandPlacement: Bool { !positions.isEmpty }

    /// Records how entries are about to leave, so each goes the way the person sent it.
    func depart(_ paths: [String], as departure: Departure) {
        for path in paths { departures[path] = departure }
    }

    /// Forgets departures that did not happen (the operation failed).
    func stay(_ paths: [String]) {
        for path in paths { departures[path] = nil }
    }

    /// Paths the person just created are not the agent's new files.
    func quiet(_ paths: [String]) {
        let until = Date().addingTimeInterval(5)
        for path in paths { quietUntil[path] = until }
    }

    /// A file stops being new once the person has looked at it.
    func acknowledge(_ path: String) {
        fresh.remove(path)
    }

    // MARK: - Selection (explorer rules)

    /// Plain click selects one, ⌘ toggles, ⇧ extends from the anchor.
    func click(_ entry: DirEntry, command: Bool, shift: Bool) {
        let order = entries.map(\.path)
        if shift, let anchor, let from = order.firstIndex(of: anchor), let to = order.firstIndex(of: entry.path) {
            let range = Set(order[min(from, to)...max(from, to)])
            selection = command ? selection.union(range) : range
            return
        }
        anchor = entry.path
        if command {
            if selection.contains(entry.path) { selection.remove(entry.path) } else { selection.insert(entry.path) }
        } else {
            selection = [entry.path]
        }
    }

    func select(_ paths: [String]) {
        anchor = paths.first
        selection = Set(paths)
    }

    func selectAll() { selection = Set(entries.map(\.path)) }

    func clearSelection() {
        anchor = nil
        selection = []
    }

    // MARK: - Toasts

    func say(_ message: String, failed: Bool = false) {
        let toast = Toast(message: message, failed: failed)
        self.toast = toast
        toastTask?.cancel()
        toastTask = Task {
            try? await Task.sleep(for: .seconds(failed ? 6 : 3))
            if self.toast == toast { self.toast = nil }
        }
    }
}
