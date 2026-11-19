import AppKit
import SwiftUI
import VulcanusCore

/// What the name sheet asks for: create, rename or compress.
struct NameRequest: Identifiable {
    let id = UUID()
    var title: String
    var message: String?
    var label: String
    var initial: String
    var suffix: String?
    var submit: String
    /// Quick extensions for a new file.
    var extensions: [String] = []
    /// Runs the action; returns a problem to show in the sheet, or `nil` when done.
    var run: @MainActor (String) async -> String?
}

/// Explorer commands for the board, ported from `use-file-ops.ts` and `use-board-actions.ts`.
/// Each reports success or the exact reason for failure, refreshes the folder, selects what it
/// produced, and keeps the person's own creations from being marked as the agent's new files.
@MainActor
struct BoardActions {
    let board: BoardModel
    let workspace: Workspace
    let cwd: String?
    var askName: (NameRequest) -> Void

    static let newFileExtensions = [".txt", ".md", ".json", ".py", ".ts", ".html", ".css", ".csv"]

    private func leaf(_ path: String) -> String { String(path.split(separator: "/").last ?? Substring(path)) }
    private func plural(_ count: Int, _ noun: String) -> String { "\(count) \(noun)\(count == 1 ? "" : "s")" }

    /// Runs an operation; on success quiets and refreshes, says `message`, and returns the result.
    @discardableResult
    private func perform<T>(
        _ call: () async throws -> T, paths: (T) -> [String], message: (T) -> String?, failure: ((String) -> Void)? = nil
    ) async -> T? {
        do {
            let value = try await call()
            board.quiet(paths(value))
            board.refresh()
            if let text = message(value) { board.say(text) }
            return value
        } catch {
            if let failure { failure(error.userMessage) } else { board.say(error.userMessage, failed: true) }
            return nil
        }
    }

    var selectedPaths: [String] { board.selectedEntries.map(\.path) }

    // MARK: - Open

    func open(_ entry: DirEntry) {
        board.acknowledge(entry.path)
        if entry.kind == .folder { board.enter(entry.path, from: BoardFrames.shared.center(entry.path)) } else { board.viewing = entry }
    }

    func openWithDefaultApp(_ path: String) {
        guard let url = try? workspace.absolute(path) else { return }
        NSWorkspace.shared.open(url)
    }

    func reveal(_ path: String) {
        guard let url = try? workspace.absolute(path) else { return }
        if path.isEmpty {
            NSWorkspace.shared.open(url)
        } else {
            NSWorkspace.shared.activateFileViewerSelecting([url])
        }
    }

    func copyPath(_ entry: DirEntry) {
        guard let url = try? workspace.absolute(entry.path) else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url.path, forType: .string)
        board.say("Path copied")
    }

    // MARK: - Clipboard

    /// Copy and cut also put the files on the system pasteboard, so they paste into Finder.
    func copy(cut: Bool) {
        let paths = selectedPaths
        guard !paths.isEmpty else { return }
        board.clipboard = (cut, paths)
        let urls = paths.compactMap { try? workspace.absolute($0) as NSURL }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.writeObjects(urls)
    }

    func paste(into destination: String) async {
        guard let clipboard = board.clipboard else { return }
        let result: [String]?
        if clipboard.cut {
            result = await move(clipboard.paths, to: destination)
            if result != nil { board.clipboard = nil }
        } else {
            result = await perform(
                { try await workspace.copy(clipboard.paths, to: destination) }, paths: { $0 }, message: { "Copied \(plural($0.count, "item"))" })
        }
        if let result, destination == board.path { board.select(result) }
    }

    // MARK: - Changes

    @discardableResult
    func move(_ paths: [String], to destination: String) async -> [String]? {
        // Files leaving this folder fly into the destination's card when it is on the board.
        if destination != board.path {
            let onBoard = board.entries.contains { $0.path == destination && $0.kind == .folder }
            board.depart(paths, as: onBoard ? .into(destination) : .away)
        }
        let moved = await perform(
            { try await workspace.move(paths, to: destination) }, paths: { $0 },
            message: { "Moved \(plural($0.count, "item"))\(destination.isEmpty ? " to the top folder" : " to “\(leaf(destination))”")" })
        if moved == nil { board.stay(paths) }
        return moved
    }

    func trash() async {
        let paths = selectedPaths
        guard !paths.isEmpty else { return }
        board.depart(paths, as: .trash)
        let done = await perform({ try await workspace.trash(paths) }, paths: { _ in [] }, message: { _ in "Moved \(plural(paths.count, "item")) to the Trash" })
        if done == nil { board.stay(paths) }
    }

    func extract(_ entry: DirEntry) async {
        if let result = await perform({ try await workspace.extract(entry.path) }, paths: { [$0] }, message: { "Extracted to “\(leaf($0))”" }) {
            board.select([result])
        }
    }

    func newFile() {
        let folder = board.path
        askName(
            NameRequest(
                title: "New File", message: "In \(folder.isEmpty ? "the top folder" : "“\(folder)”"). Add any extension.", label: "File name",
                initial: "untitled.txt", submit: "Create", extensions: Self.newFileExtensions
            ) { name in
                await named { try await workspace.createFile(in: folder, named: name) } message: { "Created “\(leaf($0))”" }
            })
    }

    func newFolder() {
        let folder = board.path
        askName(
            NameRequest(title: "New Folder", label: "Folder name", initial: "New folder", submit: "Create") { name in
                await named { try await workspace.createFolder(in: folder, named: name) } message: { "Created folder “\(leaf($0))”" }
            })
    }

    func rename(_ entry: DirEntry) {
        askName(
            NameRequest(title: "Rename", label: "New name", initial: entry.name, submit: "Rename") { name in
                await named { try await workspace.rename(entry.path, to: name) } message: { _ in nil }
            })
    }

    func compress() {
        let paths = selectedPaths
        guard !paths.isEmpty else { return }
        let single = board.selectedEntries.count == 1 ? board.selectedEntries[0] : nil
        let initial = single.map { $0.kind == .folder ? $0.name : FileNames.split($0.name).stem } ?? "Archive"
        askName(
            NameRequest(
                title: "Compress", message: "\(plural(paths.count, "item")) into a zip archive, next to the original.", label: "Archive name",
                initial: initial, suffix: ".zip", submit: "Compress"
            ) { name in
                await named { try await workspace.compress(paths, name: name) } message: { "Created “\(leaf($0))”" }
            })
    }

    /// For the name sheet: failures stay in the sheet; success selects the result.
    private func named(_ call: () async throws -> String, message: (String) -> String?) async -> String? {
        var problem: String?
        if let result = await perform(call, paths: { [$0] }, message: message, failure: { problem = $0 }) {
            board.select([result])
        }
        return problem
    }
}
