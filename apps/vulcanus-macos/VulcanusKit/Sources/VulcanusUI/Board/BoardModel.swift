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
    var selection: Set<String> = []
    /// Anchor for shift-extended selection.
    var anchor: String?
    /// Cut or copied paths, waiting for a paste.
    var clipboard: (cut: Bool, paths: [String])?
    /// Short confirmations and failures at the bottom of the board.
    private(set) var toast: Toast?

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

    /// Entries arranged for the board: fresh first, then folders by name, then files newest first.
    var entries: [DirEntry] {
        guard let listing, listing.path == path else { return [] }
        return Self.arrange(listing.entries, fresh: fresh)
    }

    nonisolated static func arrange(_ entries: [DirEntry], fresh: Set<String>) -> [DirEntry] {
        func rank(_ entry: DirEntry) -> Int { fresh.contains(entry.path) ? 0 : entry.kind == .folder ? 1 : 2 }
        return entries.sorted { a, b in
            if rank(a) != rank(b) { return rank(a) < rank(b) }
            if a.kind == .folder && b.kind == .folder { return a.name.localizedStandardCompare(b.name) == .orderedAscending }
            return a.mtimeMs > b.mtimeMs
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
        guard cwd != nil else {
            workspace.unwatch()
            return
        }
        show(path: "")
    }

    func enter(_ target: String) {
        guard target != path else { return }
        viewing = nil
        selection = []
        anchor = nil
        show(path: target)
    }

    var parent: String? {
        guard !path.isEmpty else { return nil }
        return path.contains("/") ? String(path[..<path.lastIndex(of: "/")!]) : ""
    }

    private func show(path target: String) {
        path = target
        BoardFrames.shared.frames = [:]
        loading = true
        workspace?.watch(target) { [weak self] changed in
            Task { @MainActor in
                guard let self, changed == self.path else { return }
                self.load(changed)
            }
        }
        load(target)
    }

    func refresh() {
        guard cwd != nil else { return }
        load(path)
    }

    private func load(_ target: String) {
        guard let workspace else { return }
        loadTask?.cancel()
        loadTask = Task {
            do {
                let next = try await workspace.list(target)
                guard !Task.isCancelled, target == path else { return }
                let now = Date()
                if let known = seen[target] {
                    let added = next.entries.map(\.path).filter { !known.contains($0) && (quietUntil[$0] ?? .distantPast) < now }
                    fresh.formUnion(added)
                }
                seen[target] = Set(next.entries.map(\.path))
                listing = next
                error = nil
                // Entries that disappeared can't stay selected or open.
                let alive = Set(next.entries.map(\.path))
                selection.formIntersection(alive)
                if let viewing, !alive.contains(viewing.path) { self.viewing = nil }
            } catch {
                guard !Task.isCancelled, target == path else { return }
                self.error = error.userMessage
            }
            loading = false
        }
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
