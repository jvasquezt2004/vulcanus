import Foundation
import Testing
import VulcanusCore
@testable import VulcanusUI

func entry(_ name: String, _ kind: FileKind = .text, mtime: Int64 = 0) -> DirEntry {
    DirEntry(name: name, path: name, kind: kind, ext: FileNames.ext(name), size: 10, mtimeMs: mtime)
}

@Suite struct BoardLayoutTests {
    @Test func columnsAreRoughlySquareButFitThePanel() {
        #expect(BoardLayout.columnCount(entries: 1, viewportWidth: 2000) == 2)
        #expect(BoardLayout.columnCount(entries: 12, viewportWidth: 2000) == 4)
        #expect(BoardLayout.columnCount(entries: 12, viewportWidth: 680) == 2)
        #expect(BoardLayout.columnCount(entries: 100, viewportWidth: 4000) == 6)
    }

    @Test func clippingsKeepTheirColumnAndArrivalsLandOnTop() {
        var placed: [String: Int] = [:]
        let first = BoardLayout.distribute([entry("a"), entry("b"), entry("c")], columns: 2, placed: &placed)
        #expect(first.map { $0.map(\.name) } == [["c", "a"], ["b"]])
        let next = BoardLayout.distribute([entry("new"), entry("a"), entry("b"), entry("c")], columns: 2, placed: &placed)
        // "b" and "c"/"a" stay where they were; the arrival tops the shorter column.
        #expect(next[1].first?.name == "new")
        #expect(next[0].map(\.name) == ["a", "c"] || next[0].map(\.name) == ["c", "a"])
        #expect(placed["a"] == 0 && placed["b"] == 1)
    }

    @Test func freshThenFoldersThenNewestFiles() {
        let arranged = BoardModel.arrange(
            [entry("old.txt", mtime: 1), entry("Zeta", .folder), entry("new.txt", mtime: 9), entry("alpha", .folder), entry("agent.md", mtime: 0)],
            fresh: ["agent.md"])
        #expect(arranged.map(\.name) == ["agent.md", "alpha", "Zeta", "new.txt", "old.txt"])
    }

    @Test func formatsLikeTheTauriApp() {
        #expect(Format.bytes(512) == "512 B")
        #expect(Format.bytes(2048) == "2.0 KB")
        #expect(Format.bytes(245_854_309) == "234 MB")
        #expect(Format.duration(75) == "1:15")
        let now = Date()
        #expect(Format.ago(now.addingTimeInterval(-5), now: now) == "just now")
        #expect(Format.ago(now.addingTimeInterval(-125), now: now) == "2m ago")
        #expect(Format.ago(now.addingTimeInterval(-7200), now: now) == "2h ago")
    }

    @Test func tiltAndNudgeAreStablePerName() {
        #expect(BoardLayout.tilt("notes.md") == BoardLayout.tilt("notes.md"))
        #expect((-2.6...2.6).contains(BoardLayout.tilt("anything.png")))
        #expect((0..<20).contains(BoardLayout.nudge("anything.png")))
    }
}

@MainActor
@Suite(.serialized) struct BoardModelTests {
    func folder() throws -> (String, Workspace) {
        let path = FileManager.default.temporaryDirectory.appending(path: "board-\(UUID().uuidString)").path
        try FileManager.default.createDirectory(atPath: path, withIntermediateDirectories: true)
        let real = try canonicalPath(path)
        let workspace = Workspace()
        try workspace.setRoot(real)
        return (real, workspace)
    }

    func waitFor(_ condition: () -> Bool) async {
        for _ in 0..<80 where !condition() { try? await Task.sleep(for: .milliseconds(50)) }
    }

    @Test func filesThatAppearAfterTheFirstLookAreNewUntilOpened() async throws {
        let (root, workspace) = try folder()
        try Data("x".utf8).write(to: URL(filePath: root + "/existing.txt"))
        let board = BoardModel()
        board.attach(workspace, cwd: root)
        await waitFor { board.listing != nil }
        #expect(board.entries.map(\.name) == ["existing.txt"])
        #expect(board.fresh.isEmpty)
        // The agent writes a file: the watcher reloads and marks it.
        try Data("y".utf8).write(to: URL(filePath: root + "/agent.md"))
        await waitFor { board.fresh.contains("agent.md") }
        #expect(board.fresh == ["agent.md"])
        #expect(board.entries.first?.name == "agent.md")
        // The person's own creations are not the agent's new files.
        board.quiet(["mine.txt"])
        _ = try await workspace.createFile(in: "", named: "mine.txt")
        board.refresh()
        await waitFor { board.entries.contains { $0.name == "mine.txt" } }
        #expect(!board.fresh.contains("mine.txt"))
        board.acknowledge("agent.md")
        #expect(board.fresh.isEmpty)
    }

    @Test func selectionFollowsExplorerRulesAndDropsVanishedEntries() async throws {
        let (root, workspace) = try folder()
        for name in ["a.txt", "b.txt", "c.txt", "d.txt"] { try Data(name.utf8).write(to: URL(filePath: root + "/" + name)) }
        let board = BoardModel()
        board.attach(workspace, cwd: root)
        await waitFor { board.entries.count == 4 }
        let order = board.entries
        board.click(order[0], command: false, shift: false)
        board.click(order[2], command: false, shift: true)
        #expect(board.selection == Set(order[0...2].map(\.path)))
        board.click(order[1], command: true, shift: false)
        #expect(board.selection == [order[0].path, order[2].path])
        board.selectAll()
        #expect(board.selection.count == 4)
        try FileManager.default.removeItem(atPath: root + "/" + order[3].name)
        board.refresh()
        await waitFor { board.entries.count == 3 }
        #expect(board.selection.count == 3)
    }
}
