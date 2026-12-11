import Foundation
import Testing

@testable import VulcanusCore

@Suite struct TemporaryPruningTests {
    func folder() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appending(path: "prune-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    func write(_ url: URL, bytes: Int, age: TimeInterval) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(count: bytes).write(to: url)
        let date = Date().addingTimeInterval(-age)
        try FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: url.path)
    }

    @Test func oldEntriesGoAndRecentOnesStay() throws {
        let tmp = try folder()
        defer { try? FileManager.default.removeItem(at: tmp) }
        try write(tmp.appending(path: "old.mp4"), bytes: 10, age: 3600)
        try write(tmp.appending(path: "job/old.wav"), bytes: 10, age: 3600)
        try write(tmp.appending(path: "busy/old.wav"), bytes: 10, age: 3600)
        try write(tmp.appending(path: "busy/new.wav"), bytes: 10, age: 5)  // keeps its whole folder
        try write(tmp.appending(path: "new.mp4"), bytes: 10, age: 5)
        // Folders last changed when their files were written.
        for folder in ["job", "busy"] {
            try FileManager.default.setAttributes([.modificationDate: Date().addingTimeInterval(-3600)], ofItemAtPath: tmp.appending(path: folder).path)
        }
        TemporaryPruning(maxAge: 1800, maxBytes: 1 << 30).prune(tmp)
        let left = try FileManager.default.contentsOfDirectory(atPath: tmp.path).sorted()
        #expect(left == ["busy", "new.mp4"])
    }

    @Test func theSizeCapRemovesTheOldestFirst() throws {
        let tmp = try folder()
        defer { try? FileManager.default.removeItem(at: tmp) }
        for (name, age) in [("a", 300.0), ("b", 200.0), ("c", 100.0)] {
            try write(tmp.appending(path: name), bytes: 400_000, age: age)
        }
        TemporaryPruning(maxAge: 3600, maxBytes: 900_000).prune(tmp)
        #expect(try FileManager.default.contentsOfDirectory(atPath: tmp.path).sorted() == ["b", "c"])
    }

    @Test func aMissingFolderIsFine() {
        #expect(TemporaryPruning.standard.prune(URL(filePath: "/nonexistent/\(UUID().uuidString)")) == 0)
    }
}
