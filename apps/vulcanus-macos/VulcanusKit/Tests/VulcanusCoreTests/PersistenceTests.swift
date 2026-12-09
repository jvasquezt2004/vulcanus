import Foundation
import GRDB
import Testing
@testable import VulcanusCore

func temporaryDirectory() throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "vulcanus-tests-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

@Suite struct SettingsTests {
    @Test func skillFlagsAreSanitizedAndSurviveUnrelatedChanges() throws {
        let dir = try temporaryDirectory()
        let settings = SettingsStore(dataDirectory: dir)
        #expect(try settings.loadJSON()["skillEnabled"] == [:])
        try settings.save(["skillEnabled": ["report": false, "interviews": true, "invalid": "yes"]])
        try settings.save(["harness": "codex", "capabilityEnabled": ["memory": false]])
        let saved = try SettingsStore(dataDirectory: dir).load()
        #expect(saved.skillEnabled == ["report": false, "interviews": true])
        #expect(saved.capabilityEnabled == ["memory": false])
        #expect(saved.harness == .codex)
    }

    @Test func capabilityEnvKeepsStringValuesUnderEnvStyleKeysAndIsOwnerOnly() throws {
        let dir = try temporaryDirectory()
        let settings = SettingsStore(dataDirectory: dir)
        #expect(try settings.loadJSON()["capabilityEnv"] == [:])
        try settings.save([
            "capabilityEnv": [
                "vulcanus": ["DESERT_ANT_API_KEY": "dal_1", "lower": "x", "NUM": 3],
                "empty": ["bad key": "y"], "notanobject": "z",
            ]
        ])
        try settings.save(harness: .codex)
        let saved = try SettingsStore(dataDirectory: dir).load()
        #expect(saved.capabilityEnv == ["vulcanus": ["DESERT_ANT_API_KEY": "dal_1"]])
        let attributes = try FileManager.default.attributesOfItem(atPath: dir.appending(path: "settings.json").path)
        #expect((attributes[.posixPermissions] as? Int) == 0o600)
    }

    @Test func invalidJSONFallsBackToDefaults() throws {
        let dir = try temporaryDirectory()
        try Data("{broken".utf8).write(to: dir.appending(path: "settings.json"))
        let settings = try SettingsStore(dataDirectory: dir).load()
        #expect(settings == .default)
    }

    @Test func selectionsAreRememberedPerHarness() throws {
        let settings = SettingsStore(dataDirectory: try temporaryDirectory())
        try settings.save(selection: ModelSelection(model: "opus", effort: "high"), for: .claude)
        try settings.save(selection: ModelSelection(model: "gpt"), for: .codex)
        let saved = try settings.load()
        #expect(saved.selection(for: .claude) == ModelSelection(model: "opus", effort: "high"))
        #expect(saved.selection(for: .codex).model == "gpt")
        #expect(saved.selection(for: .opencode) == ModelSelection())
    }
}

@Suite struct ChatStoreTests {
    func request(_ run: String, harness: HarnessID = .claude) -> RunRequest {
        RunRequest(runID: run, chatID: "chat", harness: harness, prompt: "Hello", cwd: "/tmp")
    }

    @Test func sessionIsPreservedUntilFolderOrHarnessChanges() throws {
        let store = try ChatStore(url: nil)
        _ = try store.beginTurn(request("a"))
        try store.update(sessionID: "session", chat: "chat")
        try store.update(mcpFingerprint: "fp", chat: "chat")
        #expect(try store.beginTurn(request("b")).sessionID == "session")
        #expect(try store.beginTurn(request("c", harness: .codex)) == ChatStore.Session())
    }

    @Test func rejectedTranscriptReplacementIsAtomicAndDeleteCascades() throws {
        let store = try ChatStore(url: nil)
        _ = try store.beginTurn(request("a"))
        let valid = ChatMessage(id: "msg", role: .user, parts: [.text("original")])
        #expect(try store.saveMessages("chat", [valid]))
        #expect(throws: (any Error).self) { try store.saveMessages("chat", [valid, valid]) }
        #expect(try store.load("chat")?.messages == [valid])
        try store.delete("chat")
        #expect(try store.load("chat") == nil)
        #expect(try store.countTurns() == 0)
    }

    @Test func titlesUseTheFirstLineAndAreBounded() throws {
        let store = try ChatStore(url: nil)
        var long = request("a")
        long.prompt = "\n  " + String(repeating: "x", count: 100) + "\nsecond"
        _ = try store.beginTurn(long)
        let title = try #require(try store.list().first?.title)
        #expect(title.count == 80)
        #expect(title.hasSuffix("…"))
    }

    @Test func unsavedChatsAreNotRecorded() throws {
        let store = try ChatStore(url: nil)
        #expect(try store.saveMessages("missing", []) == false)
    }

    @Test func aiSDKPartsRoundTripVerbatim() throws {
        let raw: JSONValue = [
            "id": "m", "role": "assistant",
            "parts": [
                ["type": "step-start"],
                ["type": "reasoning", "text": "thinking", "state": "done"],
                [
                    "type": "dynamic-tool", "toolCallId": "t1", "toolName": "search_tools", "state": "output-available",
                    "input": ["query": "audio"], "output": ["tools": []],
                ],
                ["type": "text", "text": "Done.", "state": "done"],
                ["type": "source-url", "sourceId": "s", "url": "https://example.com"],
            ],
        ]
        #expect(try ChatMessage(json: raw).json == raw)
    }
}

@Suite struct DataImportTests {
    @Test func importsLiveWALOnceWithoutTouchingTheSource() throws {
        let root = try temporaryDirectory()
        let source = root.appending(path: "tauri")
        try FileManager.default.createDirectory(at: source.appending(path: "capabilities"), withIntermediateDirectories: true)
        let legacy = try DatabaseQueue(path: source.appending(path: "vulcanus.db").path)
        try legacy.writeWithoutTransaction { db in
            try db.execute(sql: "PRAGMA journal_mode=WAL; CREATE TABLE example(value TEXT); INSERT INTO example VALUES('in WAL');")
        }
        try Data(#"{"harness":"codex","cwd":"/tmp","capabilityEnabled":{"memory":false}}"#.utf8)
            .write(to: source.appending(path: "settings.json"))
        try Data("{broken".utf8).write(to: source.appending(path: "capabilities/broken.json"))
        try Data(#"{"id":"valid","command":"example"}"#.utf8).write(to: source.appending(path: "capabilities/valid.json"))

        let data = root.appending(path: "swift")
        try DataImport.importOnce(into: data, from: source)
        let imported = try DatabaseQueue(path: data.appending(path: "vulcanus.db").path)
        #expect(try imported.read { try String.fetchOne($0, sql: "SELECT value FROM example") } == "in WAL")
        #expect(FileManager.default.fileExists(atPath: data.appending(path: "capabilities/valid.json").path))
        #expect(!FileManager.default.fileExists(atPath: data.appending(path: "capabilities/broken.json").path))

        try SettingsStore(dataDirectory: data).save(harness: .claude)
        try DataImport.importOnce(into: data, from: source)
        #expect(try SettingsStore(dataDirectory: data).load().harness == .claude)
        let original = try JSONValue.parse(Data(contentsOf: source.appending(path: "settings.json")))
        #expect(original["harness"] == "codex")
        try legacy.close()
    }
}
