import Darwin
import Foundation
import Testing
@testable import VulcanusCore

// Ported from the tests in `workspace.rs`, `workspace/names.rs` and `workspace/archive.rs`.

func canonicalTemp() throws -> String { try canonicalPath(try temporaryDirectory().path) }

func write(_ text: String, _ path: String) throws {
    try FileManager.default.createDirectory(atPath: parentPath(path)!, withIntermediateDirectories: true)
    try Data(text.utf8).write(to: URL(filePath: path))
}

func contents(_ path: String) throws -> String { try String(contentsOfFile: path, encoding: .utf8) }

func entries(_ path: String) throws -> [String] { try FileManager.default.contentsOfDirectory(atPath: path).sorted() }

func workspace(_ path: String) throws -> Workspace {
    let workspace = Workspace()
    try workspace.setRoot(path)
    return workspace
}

var fixtures: URL? {
    AppPaths.developmentCheckout()?.appending(path: "apps/vulcanus-ui/src-tauri/tests/fixtures")
}

@Suite struct FileNameTests {
    @Test func validatesNamesByUTF8BytesAndKeepsExtensions() {
        for name in ["", " ", ".", "..", " lead", "trail ", "a/b", "a\\b", "a\0b", "C:escaped.txt", "c:", "Z:folder", "C:\\escaped", "\\\\server\\share"] {
            #expect(throws: VulcanusError.self, "\(name)") { try FileNames.validate(name) }
        }
        #expect(throws: VulcanusError.self) { try FileNames.validate(String(repeating: "é", count: 128)) }
        #expect(throws: Never.self) { try FileNames.validate(String(repeating: "é", count: 127)) }
        #expect(FileNames.split("Data.TAR.GZ") == ("Data", ".TAR.GZ"))
        #expect(FileNames.split(".env") == (".env", ""))
        #expect(FileNames.kind("clip.MP3", directory: false) == .audio)
        #expect(FileNames.kind("report.html", directory: false) == .html)
        #expect(FileNames.kind("index.HTM", directory: false) == .html)
        #expect(FileNames.kind("notes", directory: true) == .folder)
        #expect(FileNames.mime("index.html") == "text/html; charset=utf-8")
        #expect(FileNames.mime("notes.md") == "text/plain; charset=utf-8")
    }

    @Test func rejectsCrossPlatformArchiveTraversal() throws {
        for path in ["../escaped", "/etc/passwd", "a/../../out", "C:/escape", "a\\..\\escape"] {
            #expect(throws: VulcanusError.self, "\(path)") { try Archives.safePath(path) }
        }
        #expect(try Archives.safePath("./a/b") == "a/b")
        #expect(throws: VulcanusError.self) { try Archives.linkPath(entry: "folder/link", target: "../../out") }
        #expect(try Archives.linkPath(entry: "folder/link", target: "../file") == "file")
    }
}

@Suite struct WorkspaceTests {
    @Test func listsVisibleEntriesWithKindsAndChildCounts() async throws {
        let base = try canonicalTemp()
        try write("hello", joinPath(base, "notes.md"))
        try write("x", joinPath(base, "folder/a.png"))
        try write("x", joinPath(base, "folder/.hidden"))
        try write("x", joinPath(base, ".secret"))
        let listing = try await workspace(base).list("")
        #expect(listing.entries.map(\.name) == ["folder", "notes.md"])
        #expect(listing.entries[0].kind == .folder && listing.entries[0].children == 1 && listing.entries[0].ext == "")
        #expect(listing.entries[1] == DirEntry(name: "notes.md", path: "notes.md", kind: .text, ext: "md", size: 5, mtimeMs: listing.entries[1].mtimeMs))
        #expect(try await workspace(base).list("folder").entries.map(\.path) == ["folder/a.png"])
        #expect(!listing.truncated)
    }

    @Test func createsWithoutOverwriteAndPreservesMultiExtensions() async throws {
        let base = try canonicalTemp()
        let ws = try workspace(base)
        #expect(try await ws.createFile(in: "", named: "notes.tar.gz", content: "first") == "notes.tar.gz")
        #expect(try await ws.createFile(in: "", named: "notes.tar.gz", content: "first") == "notes (1).tar.gz")
        #expect(try contents(joinPath(base, "notes.tar.gz")) == "first")
        #expect(try await ws.createFolder(in: "", named: "Folder") == "Folder")
        #expect(try await ws.createFolder(in: "", named: "Folder") == "Folder (1)")
        await #expect(throws: VulcanusError("\"The working folder\" can't be changed.")) { _ = try await ws.rename("", to: "moved") }
    }

    @Test func blocksSymlinkEscapesAndRootAliases() async throws {
        let base = try canonicalTemp()
        let outside = try canonicalTemp()
        try write("secret", joinPath(outside, "secret"))
        let fm = FileManager.default
        try fm.createSymbolicLink(atPath: joinPath(base, "escape"), withDestinationPath: outside)
        try fm.createSymbolicLink(atPath: joinPath(base, "root-alias"), withDestinationPath: base)
        try fm.createDirectory(atPath: joinPath(base, "a/sub"), withIntermediateDirectories: true)
        try fm.createSymbolicLink(atPath: joinPath(base, "alias"), withDestinationPath: joinPath(base, "a/sub"))
        let ws = try workspace(base)
        #expect(throws: VulcanusError.self) { try ws.absolute("../secret") }
        #expect(throws: VulcanusError.self) { try ws.absolute("escape/secret") }
        #expect(throws: VulcanusError.self) { try ws.fileURL("escape/secret") }
        await #expect(throws: VulcanusError.self) { _ = try await ws.rename("root-alias", to: "other") }
        await #expect(throws: VulcanusError("Can't copy \"a\" into itself.")) { _ = try await ws.copy(["a"], to: "alias") }
        #expect(!(try await ws.list("")).entries.contains { $0.name == "escape" })
    }

    @Test func danglingLinksReserveNamesAndRenameNeverClobbers() async throws {
        let base = try canonicalTemp()
        try FileManager.default.createSymbolicLink(atPath: joinPath(base, "name.txt"), withDestinationPath: "missing")
        let ws = try workspace(base)
        #expect(try await ws.createFile(in: "", named: "name.txt") == "name (1).txt")
        await #expect(throws: VulcanusError("\"name.txt\" already exists in this folder.")) { _ = try await ws.rename("name (1).txt", to: "name.txt") }
        #expect(fileInfo(joinPath(base, "name.txt"), follow: false)?.isSymlink == true)
    }

    @Test func movesAndCopiesKeepBothAndPreservePermissions() async throws {
        let base = try canonicalTemp()
        try write("one", joinPath(base, "src/run.sh"))
        chmod(joinPath(base, "src/run.sh"), 0o755)
        try FileManager.default.createSymbolicLink(atPath: joinPath(base, "src/link"), withDestinationPath: "run.sh")
        try write("existing", joinPath(base, "dest/src/keep"))
        let ws = try workspace(base)
        #expect(try await ws.copy(["src"], to: "dest") == ["dest/src (1)"])
        #expect(try contents(joinPath(base, "dest/src (1)/run.sh")) == "one")
        #expect(FileManager.default.isExecutableFile(atPath: joinPath(base, "dest/src (1)/run.sh")))
        // A copied link keeps pointing at the same real file.
        #expect(try FileManager.default.destinationOfSymbolicLink(atPath: joinPath(base, "dest/src (1)/link")) == joinPath(base, "src/run.sh"))
        #expect(try await ws.move(["src/run.sh"], to: "dest") == ["dest/run.sh"])
        #expect(!FileManager.default.fileExists(atPath: joinPath(base, "src/run.sh")))
        // Moving into the folder an entry is already in changes nothing.
        #expect(try await ws.move(["dest/run.sh"], to: "dest") == ["dest/run.sh"])
        await #expect(throws: VulcanusError("Can't move \"dest\" into itself.")) { _ = try await ws.move(["dest"], to: "dest/src") }
    }

    /// Puts a real file in the user's Trash, so it runs only with `VULCANUS_LIVE=1`.
    @Test(.enabled(if: ProcessInfo.processInfo.environment["VULCANUS_LIVE"] == "1"))
    func trashMovesEntriesToTheSystemTrash() async throws {
        let base = try canonicalTemp()
        try write("bye", joinPath(base, "vulcanus-trash-test-\(UUID().uuidString).txt"))
        let ws = try workspace(base)
        let name = try entries(base)[0]
        try await ws.trash([name])
        #expect(try entries(base).isEmpty)
        await #expect(throws: VulcanusError.self) { try await ws.trash([""]) }
    }

    @Test func archivesRoundTripAndFailedExtractLeavesNothing() async throws {
        let base = try canonicalTemp()
        try write("hello", joinPath(base, "data/file"))
        try FileManager.default.createSymbolicLink(atPath: joinPath(base, "data/link"), withDestinationPath: "file")
        let ws = try workspace(base)
        #expect(try await ws.compress(["data"], name: "bundle") == "bundle.zip")
        #expect(try await ws.extract("bundle.zip") == "bundle")
        #expect(try contents(joinPath(base, "bundle/data/file")) == "hello")
        #expect(try FileManager.default.destinationOfSymbolicLink(atPath: joinPath(base, "bundle/data/link")) == "file")
        #expect(try await ws.extract("bundle.zip") == "bundle (1)")
        try write("invalid", joinPath(base, "invalid.zip"))
        await #expect(throws: VulcanusError.self) { _ = try await ws.extract("invalid.zip") }
        #expect(!FileManager.default.fileExists(atPath: joinPath(base, "invalid")))
        #expect(try !entries(base).contains { $0.hasPrefix(".vulcanus-") })
    }

    @Test func compressRequiresOneFolderAndKeepsNamesThatLookLikeOptions() async throws {
        let base = try canonicalTemp()
        try write("x", joinPath(base, "-rf"))
        try write("y", joinPath(base, "sub/other"))
        let ws = try workspace(base)
        await #expect(throws: VulcanusError("Select items from a single folder to compress them together.")) {
            _ = try await ws.compress(["-rf", "sub/other"], name: "mixed")
        }
        #expect(try await ws.compress(["-rf"], name: "odd.zip") == "odd.zip")
        #expect(try await ws.extract("odd.zip") == "odd")
        #expect(try contents(joinPath(base, "odd/-rf")) == "x")
    }

    @Test(.enabled(if: fixtures != nil)) func extractsLegacyZipCompressionMethods() async throws {
        // LZMA: Python zipfile. Deflate64: decoded through Info-ZIP, which libarchive cannot.
        for (name, expected) in [("lzma.zip", Data("LZMA archive parity\n".utf8)), ("deflate64.zip", Data(repeating: UInt8(ascii: "A"), count: 1024))] {
            let base = try canonicalTemp()
            try FileManager.default.copyItem(atPath: fixtures!.appending(path: name).path, toPath: joinPath(base, name))
            let extracted = try await workspace(base).extract(name)
            #expect(try Data(contentsOf: URL(filePath: joinPath(base, "\(extracted)/payload.txt"))) == expected, "\(name)")
        }
    }

    @Test(.enabled(if: fixtures != nil)) func extractsGNUSparseTarWithTailIntact() async throws {
        let base = try canonicalTemp()
        try FileManager.default.copyItem(atPath: fixtures!.appending(path: "gnu-sparse.tar").path, toPath: joinPath(base, "sparse.tar"))
        let extracted = try await workspace(base).extract("sparse.tar")
        let data = try Data(contentsOf: URL(filePath: joinPath(base, "\(extracted)/payload.bin")))
        #expect(data.count == 1024 * 1024 + 3)
        #expect(data.prefix(5) == Data("start".utf8))
        #expect(data[(512 * 1024)..<(512 * 1024 + 512)].allSatisfy { $0 == 0 })
        #expect(data.suffix(3) == Data("end".utf8))
    }

    @Test func duplicateAndUnsafeEntriesAreRejectedWithoutPartialOutput() async throws {
        let base = try canonicalTemp()
        // Archives built with Python's tarfile/zipfile: duplicates, traversal, and a link to write through.
        let script = """
            import io, sys, tarfile, zipfile
            base = sys.argv[1]
            def tar(name, entries):
                with tarfile.open(f"{base}/{name}", "w") as t:
                    for path, kind, value in entries:
                        info = tarfile.TarInfo(path)
                        if kind == "link":
                            info.type = tarfile.SYMTYPE; info.linkname = value; t.addfile(info)
                        else:
                            data = value.encode(); info.size = len(data); t.addfile(info, io.BytesIO(data))
            tar("duplicate.tar", [("dup.txt", "file", "one"), ("dup.txt", "file", "two")])
            tar("traversal.tar", [("../escaped.txt", "file", "x")])
            tar("through.tar", [("link", "link", "../"), ("link/escaped.txt", "file", "x")])
            tar("absolute-link.tar", [("link", "link", "/etc")])
            with zipfile.ZipFile(f"{base}/evil.zip", "w") as z:
                info = zipfile.ZipInfo("link"); info.external_attr = 0o120777 << 16; z.writestr(info, "../")
                z.writestr("link/escaped", "secret")
            """
        let result = try await capture(Command("/usr/bin/python3", ["-c", script, base]), timeout: 30)
        #expect(result.code == 0, "\(result.stderr)")
        let ws = try workspace(base)
        // Each archive is stopped by the layer meant to catch it.
        for (archive, reason) in [
            ("duplicate.tar", "Archive contains duplicate entries."), ("traversal.tar", "Archive contains an unsafe path."),
            ("through.tar", "link/escaped.txt"), ("absolute-link.tar", "Archive link escapes the extraction folder."),
            ("evil.zip", "link/escaped"),
        ] {
            do {
                _ = try await ws.extract(archive)
                Issue.record("\(archive) was extracted")
            } catch {
                #expect(error.userMessage.contains(reason), "\(archive): \(error.userMessage)")
            }
        }
        let parent = parentPath(base)!
        #expect(!FileManager.default.fileExists(atPath: joinPath(parent, "escaped.txt")))
        #expect(!FileManager.default.fileExists(atPath: joinPath(parent, "escaped")))
        #expect(try entries(base) == ["absolute-link.tar", "duplicate.tar", "evil.zip", "through.tar", "traversal.tar"])
    }

    @Test func watcherDebouncesAndRootChangeStopsOldNotifications() async throws {
        let base = try canonicalTemp()
        let ws = try workspace(base)
        let events = Locked<[String]>([])
        ws.watch("") { path in events.withLock { $0.append(path) } }
        try await Task.sleep(for: .milliseconds(200))
        for index in 0..<3 {
            try write("\(index)", joinPath(base, "file"))
            try await Task.sleep(for: .milliseconds(10))
        }
        for _ in 0..<60 where events.withLock({ $0.isEmpty }) { try await Task.sleep(for: .milliseconds(50)) }
        #expect(events.withLock { $0 } == [""])
        try await Task.sleep(for: .milliseconds(300))
        #expect(events.withLock { $0.count } == 1)
        // Changes in subfolders are not this folder's changes.
        try FileManager.default.createDirectory(atPath: joinPath(base, "sub"), withIntermediateDirectories: true)
        try await Task.sleep(for: .milliseconds(400))
        events.withLock { $0 = [] }
        try write("deep", joinPath(base, "sub/inner"))
        try await Task.sleep(for: .milliseconds(400))
        #expect(events.withLock { $0 }.isEmpty)
        try ws.setRoot(nil)
        try write("changed", joinPath(base, "file"))
        try await Task.sleep(for: .milliseconds(400))
        #expect(events.withLock { $0 }.isEmpty)
    }

    @Test func replacedRootIsRejectedBeforeReadsOrMutations() async throws {
        let temp = try canonicalTemp()
        let root = joinPath(temp, "root")
        let moved = joinPath(temp, "moved")
        try write("original", joinPath(root, "source.txt"))
        let ws = try workspace(root)
        try FileManager.default.moveItem(atPath: root, toPath: moved)
        try write("replacement", joinPath(root, "source.txt"))
        try FileManager.default.createDirectory(atPath: joinPath(root, "dest"), withIntermediateDirectories: true)
        await #expect(throws: VulcanusError.self) { _ = try await ws.list("") }
        #expect(throws: VulcanusError.self) { try ws.absolute("source.txt") }
        #expect(throws: VulcanusError.self) { try ws.fileURL("source.txt") }
        await #expect(throws: VulcanusError.self) { _ = try await ws.read("source.txt", limit: 100) }
        await #expect(throws: VulcanusError.self) { _ = try await ws.createFile(in: "", named: "new.txt") }
        await #expect(throws: VulcanusError.self) { _ = try await ws.rename("source.txt", to: "renamed.txt") }
        await #expect(throws: VulcanusError.self) { _ = try await ws.copy(["source.txt"], to: "dest") }
        await #expect(throws: VulcanusError.self) { _ = try await ws.move(["source.txt"], to: "dest") }
        #expect(try contents(joinPath(root, "source.txt")) == "replacement")
        #expect(try contents(joinPath(moved, "source.txt")) == "original")
        #expect(!FileManager.default.fileExists(atPath: joinPath(root, "new.txt")))
        #expect(try entries(joinPath(root, "dest")).isEmpty)
        // Re-selecting explicitly establishes a new, matching identity.
        try ws.setRoot(root)
        #expect(throws: Never.self) { try ws.absolute("source.txt") }
    }

    @Test func portableDriveNamesAreRejectedBeforeCreatingOrRenaming() async throws {
        let base = try canonicalTemp()
        try write("keep", joinPath(base, "source.txt"))
        let ws = try workspace(base)
        await #expect(throws: VulcanusError.self) { _ = try await ws.createFile(in: "", named: "C:escaped.txt") }
        await #expect(throws: VulcanusError.self) { _ = try await ws.createFolder(in: "", named: "C:escaped.txt") }
        await #expect(throws: VulcanusError.self) { _ = try await ws.rename("source.txt", to: "C:escaped.txt") }
        #expect(try contents(joinPath(base, "source.txt")) == "keep")
        #expect(try entries(base) == ["source.txt"])
    }

    @Test func readsAreBoundedAndConfinedToRegularFiles() async throws {
        let base = try canonicalTemp()
        try write("<p>hi</p>", joinPath(base, "page.html"))
        let ws = try workspace(base)
        #expect(try await ws.read("page.html", limit: 100) == Data("<p>hi</p>".utf8))
        await #expect(throws: VulcanusError("This file is too large to show here.")) { _ = try await ws.read("page.html", limit: 3) }
        await #expect(throws: VulcanusError("Not a regular file.")) { _ = try await ws.read("", limit: 100) }
        #expect(try ws.fileURL("page.html").path == joinPath(base, "page.html"))
    }

    @Test func noFolderSelectedIsReportedPlainly() async throws {
        let ws = Workspace()
        await #expect(throws: VulcanusError("No working folder is selected.")) { _ = try await ws.list("") }
        try ws.setRoot("/definitely/missing/folder")
        #expect(ws.rootPath == nil)
    }
}
