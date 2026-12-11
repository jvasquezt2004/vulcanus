import Foundation
import Testing
@testable import VulcanusCore

/// No skills: an empty snapshot with a stable fingerprint.
struct NoSkills: SkillLibrary {
    var fingerprint = "none"
    func list(settings: AppSettings) throws -> SkillCatalog { SkillCatalog() }
    func read(_ id: String, settings: AppSettings) throws -> SkillDetail { throw VulcanusError("No skill \(id)") }
    func create(_ skill: NewSkill) throws -> String { throw VulcanusError("Read-only") }
    func importFolder(_ source: URL) throws -> String { throw VulcanusError("Read-only") }
    func snapshot(in parent: URL, settings: AppSettings) throws -> SkillSnapshot {
        let directory = parent.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return SkillSnapshot(directory: directory, fingerprint: fingerprint, entries: [])
    }
}

/// Collects one run's events until its terminal event.
final class RunRecorder: Sendable {
    private let events = Locked<[ChatEvent]>([])
    private let done = Locked<[CheckedContinuation<Void, Never>]>([])
    private let finished = Locked(false)

    var emit: @Sendable (ChatEvent) -> Void {
        { [self] event in
            events.withLock { $0.append(event) }
            if event.isTerminal {
                finished.withLock { $0 = true }
                done.withLock { waiters in
                    waiters.forEach { $0.resume() }
                    waiters = []
                }
            }
        }
    }

    func wait() async -> [ChatEvent] {
        await withCheckedContinuation { continuation in
            let already = finished.withLock { $0 }
            if already { continuation.resume() } else { done.withLock { $0.append(continuation) } }
        }
        return events.withLock { $0 }
    }

    var snapshot: [ChatEvent] { events.withLock { $0 } }
}

struct Fixture {
    let root: URL
    let bin: URL
    let cwd: URL
    let manager: HarnessManager

    init(skills: SkillLibrary = NoSkills()) throws {
        root = try temporaryDirectory().resolvingSymlinksInPath()
        bin = root.appending(path: "bin")
        cwd = root.appending(path: "work")
        try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: cwd, withIntermediateDirectories: true)
        let data = root.appending(path: "data")
        let settings = SettingsStore(dataDirectory: data)
        // The checkout's own capabilities are discovered from the test's working folder; keep them off.
        try settings.save(["cwd": .string(cwd.path), "capabilityEnabled": ["vulcanus": false, "memory": false, "charts": false]])
        let paths = AppPaths(data: data, resources: root.appending(path: "resources"))
        manager = HarnessManager(
            store: try ChatStore(url: nil), settings: settings, paths: paths,
            environment: ShellEnvironment(resources: nil, path: "\(bin.path):/usr/bin:/bin"), sandbox: UnconfinedSandbox(data: data),
            skills: skills, supervisor: nil)
    }

    func install(_ name: String, _ script: String) throws {
        let url = bin.appending(path: name)
        try Data(script.utf8).write(to: url)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path)
    }

    func request(_ harness: HarnessID, chat: String = "chat", prompt: String = "Hello", model: String? = nil, effort: String? = nil) -> RunRequest {
        RunRequest(chatID: chat, harness: harness, prompt: prompt, cwd: cwd.path, model: model, effort: effort)
    }

    func run(_ request: RunRequest) async throws -> [ChatEvent] {
        let recorder = RunRecorder()
        try manager.startRun(request, emit: recorder.emit)
        return await recorder.wait()
    }

    var log: String { (try? String(contentsOf: root.appending(path: "args.log"), encoding: .utf8)) ?? "" }
}

/// A fake Claude Code: logs its argv, answers the flag probes and streams one turn.
let fakeClaude = #"""
    #!/bin/sh
    case "$*" in
      *--help*) echo "  --include-partial-messages  Include partial messages"; exit 0 ;;
      *__probe__*) echo "error: invalid value for --thinking-display" >&2; exit 1 ;;
      *--version*) echo "2.1.0 (Claude Code)"; exit 0 ;;
    esac
    echo "$@" >> "$(dirname "$0")/../args.log"
    read input
    case "$input" in *control_request*)
      echo '{"type":"control_response","response":{"subtype":"success","response":{"models":[{"value":"default","displayName":"Default","supportsEffort":true,"supportedEffortLevels":["low","high"]}]}}}'
      exit 0 ;;
    esac
    case "$input" in *slow*) echo '{"type":"system","subtype":"init","session_id":"slow"}'; sleep 30 ;; esac
    case "$input" in *fail*) echo 'quota exceeded' >&2; exit 1 ;; esac
    echo '{"type":"system","subtype":"init","session_id":"s-1"}'
    echo '{"type":"assistant","message":{"id":"m","content":[{"type":"text","text":"Hi there"}]}}'
    echo '{"type":"result","subtype":"success"}'
    """#

@Suite(.serialized) struct HarnessManagerTests {
    @Test func detectsInstalledHarnessesAndVersions() async throws {
        let fixture = try Fixture()
        try fixture.install("claude", fakeClaude)
        let harnesses = await fixture.manager.listHarnesses()
        #expect(harnesses[0] == HarnessInfo(id: .claude, name: "Claude Code", installed: true, version: "2.1.0"))
        #expect(harnesses[1].installed == false)
        #expect(harnesses[1].error == "`codex` was not found on PATH")
    }

    @Test func claudeTurnStreamsResumesAndUsesProbedFlags() async throws {
        let fixture = try Fixture()
        try fixture.install("claude", fakeClaude)
        let events = try await fixture.run(fixture.request(.claude, model: "opus", effort: "high"))
        #expect(events == [.session(sessionID: "s-1"), .textDelta(id: "m:0", delta: "Hi there"), .finish])
        _ = try await fixture.run(fixture.request(.claude))
        let lines = fixture.log.split(separator: "\n")
        #expect(lines.count == 2)
        #expect(lines[0].contains("--include-partial-messages"))
        #expect(lines[0].contains("--thinking-display summarized"))
        #expect(lines[0].contains("--model opus --effort high"))
        #expect(!lines[0].contains("--resume"))
        #expect(lines[1].contains("--resume s-1"))
        let chat = try #require(try fixture.manager.store.list().first)
        #expect(chat.title == "Hello")
    }

    @Test func claudeModelsComeFromTheCLI() async throws {
        let fixture = try Fixture()
        try fixture.install("claude", fakeClaude)
        let catalog = try await fixture.manager.listModels(.claude)
        #expect(catalog.models.map(\.id) == ["default"])
        #expect(catalog.models[0].efforts.map(\.label) == ["Low", "High"])
    }

    @Test func failuresReportStderrAndAreRecorded() async throws {
        let fixture = try Fixture()
        try fixture.install("claude", fakeClaude)
        let events = try await fixture.run(fixture.request(.claude, prompt: "please fail"))
        #expect(events == [.error(message: "quota exceeded")])
    }

    @Test func cancellationFinishesQuietlyAndStopsTheCLI() async throws {
        let fixture = try Fixture()
        try fixture.install("claude", fakeClaude)
        let recorder = RunRecorder()
        let request = fixture.request(.claude, prompt: "slow")
        try fixture.manager.startRun(request, emit: recorder.emit)
        while recorder.snapshot.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
        fixture.manager.cancelRun(request.runID)
        let events = await recorder.wait()
        #expect(events == [.session(sessionID: "slow"), .finish])
        #expect(!fixture.manager.hasActiveRuns)
    }

    @Test func duplicateRunIDsAreRejected() async throws {
        let fixture = try Fixture()
        try fixture.install("claude", fakeClaude)
        let recorder = RunRecorder()
        let request = fixture.request(.claude, prompt: "slow")
        try fixture.manager.startRun(request, emit: recorder.emit)
        #expect(throws: VulcanusError("Run already active: \(request.runID)")) { try fixture.manager.startRun(request, emit: { _ in }) }
        fixture.manager.cancelRun(request.runID)
        _ = await recorder.wait()
    }

    @Test func changedSkillsStartANewSession() async throws {
        let first = try Fixture()
        try first.install("claude", fakeClaude)
        _ = try await first.run(first.request(.claude))
        let changed = HarnessManager(
            store: first.manager.store, settings: first.manager.settings, paths: first.manager.paths, environment: first.manager.environment,
            sandbox: first.manager.sandbox, skills: NoSkills(fingerprint: "other"), supervisor: nil)
        let recorder = RunRecorder()
        try changed.startRun(first.request(.claude), emit: recorder.emit)
        let events = await recorder.wait()
        #expect(events.first == .warning(message: "Available skills changed; starting a new harness session. Previous messages remain visible in this chat."))
        #expect(!first.log.split(separator: "\n")[1].contains("--resume"))
    }

    @Test func openCodeTurnPassesModelVariantAndSession() async throws {
        let fixture = try Fixture()
        try fixture.install(
            "opencode",
            #"""
            #!/bin/sh
            echo "$@" >> "$(dirname "$0")/../args.log"
            echo "config=$OPENCODE_CONFIG_CONTENT" >> "$(dirname "$0")/../args.log"
            cat > /dev/null
            echo '{"type":"text","sessionID":"oc-1","part":{"id":"p","text":"Hel"}}'
            echo '{"type":"text","sessionID":"oc-1","part":{"id":"p","text":"Hello"}}'
            """#)
        let events = try await fixture.run(fixture.request(.opencode, model: "local/m", effort: "fast"))
        #expect(events == [.session(sessionID: "oc-1"), .textDelta(id: "p", delta: "Hel"), .textDelta(id: "p", delta: "lo"), .finish])
        _ = try await fixture.run(fixture.request(.opencode))
        let log = fixture.log
        #expect(log.contains("run --standalone --format json --thinking --auto -m local/m#fast"))
        #expect(log.contains("-s oc-1"))
        // Disabled capabilities are listed as disabled, overriding servers OpenCode would inherit.
        #expect(log.contains(#""memory":{"command":"#) && log.contains(#""enabled":false"#))
        #expect(!log.contains(#""enabled":true"#))
    }

    @Test func codexTurnRunsOverJSONRPCAndKeepsItsServer() async throws {
        let fixture = try Fixture()
        try fixture.install(
            "codex",
            #"""
            #!/usr/bin/python3 -u
            import json, os, sys
            log = open(os.path.join(os.path.dirname(__file__), "..", "args.log"), "a")
            log.write("start " + " ".join(sys.argv[1:]) + "\n"); log.flush()
            def send(message): print(json.dumps(message), flush=True)
            for line in sys.stdin:
                message = json.loads(line)
                method, id = message.get("method"), message.get("id")
                log.write("method " + str(method) + "\n"); log.flush()
                if method == "initialize": send({"id": id, "result": {}})
                elif method == "model/list":
                    if message["params"].get("cursor"): send({"id": id, "result": {"data": [{"id": "b", "isDefault": True}]}})
                    else: send({"id": id, "result": {"data": [{"id": "a"}], "nextCursor": "2"}})
                elif method == "thread/start": send({"id": id, "result": {"thread": {"id": "th-1"}}})
                elif method == "turn/start":
                    send({"id": id, "result": {"turn": {"id": "turn-1"}}})
                    send({"method": "item/agentMessage/delta", "params": {"threadId": "th-1", "itemId": "i", "delta": "Done"}})
                    send({"method": "turn/completed", "params": {"threadId": "th-1", "turn": {"status": "completed"}}})
            """#)
        let catalog = try await fixture.manager.listModels(.codex)
        #expect(catalog.models.map(\.id) == ["a", "b"])
        let events = try await fixture.run(fixture.request(.codex, effort: "low"))
        #expect(events == [.session(sessionID: "th-1"), .textDelta(id: "i", delta: "Done"), .finish])
        _ = try await fixture.run(fixture.request(.codex))
        let log = fixture.log
        // Discovery and turns share the server when grants and skills match; a known thread is not resumed.
        #expect(log.components(separatedBy: "method thread/start").count == 2)
        #expect(!log.contains("thread/resume"))
        #expect(log.components(separatedBy: "method turn/start").count == 3)
        fixture.manager.dispose()
    }

    @Test func cancelledCodexTurnIsInterruptedBeforeFinishing() async throws {
        let fixture = try Fixture()
        try fixture.install(
            "codex",
            #"""
            #!/usr/bin/python3 -u
            import json, os, sys
            log = open(os.path.join(os.path.dirname(__file__), "..", "args.log"), "a")
            def send(message): print(json.dumps(message), flush=True)
            for line in sys.stdin:
                message = json.loads(line)
                method, id = message.get("method"), message.get("id")
                log.write("method " + str(method) + "\n"); log.flush()
                if method == "initialize": send({"id": id, "result": {}})
                elif method == "thread/start": send({"id": id, "result": {"thread": {"id": "th"}}})
                elif method == "turn/start":
                    send({"id": id, "result": {"turn": {"id": "t1"}}})
                    send({"method": "item/agentMessage/delta", "params": {"threadId": "th", "itemId": "i", "delta": "working"}})
                elif method == "turn/interrupt":
                    send({"id": id, "result": {}})
                    send({"method": "turn/completed", "params": {"threadId": "th", "turn": {"status": "interrupted"}}})
            """#)
        let recorder = RunRecorder()
        let request = fixture.request(.codex)
        try fixture.manager.startRun(request, emit: recorder.emit)
        while !recorder.snapshot.contains(.textDelta(id: "i", delta: "working")) { try await Task.sleep(for: .milliseconds(20)) }
        fixture.manager.cancelRun(request.runID)
        let events = await recorder.wait()
        #expect(events.last == .finish)
        #expect(fixture.log.contains("method turn/interrupt"))
        fixture.manager.dispose()
    }

    @Test func versionsAndFingerprintsParseLikeTheTauriApp() {
        #expect(parseVersion("codex-cli 0.150.0\n") == "0.150.0")
        #expect(parseVersion("2.1.0 (Claude Code)") == "2.1.0")
        #expect(parseVersion("OpenCode development\nsecond line") == "OpenCode development")
        #expect(cliFingerprint("a:b:cli-v1:abc:skills-v1:def") == "abc")
        #expect(skillFingerprint("a:b:cli-v1:abc:skills-v1:def") == "def")
        #expect(cliFingerprint("old") == nil)
        let stored = "sb:plan:cli-exact-v1:raw:cli-v1:abc:skills-v1:def"
        #expect(cliExactFingerprint(stored) == "raw")
        #expect(cliFingerprint(stored) == "abc")
        #expect(skillFingerprint(stored) == "def")
        #expect(cliExactFingerprint("a:b:cli-v1:abc:skills-v1:def") == nil)
        #expect(withoutExactCLI(stored) == "sb:plan:cli-v1:abc:skills-v1:def")
    }

    @Test func aRelaunchDoesNotChangeTheCapabilityFingerprints() {
        let socketA = "/data/bridge/bridge-111.sock"
        let socketB = "/data/bridge/bridge-222.sock"
        let notice = { (socket: String) in #"[{"argv":["/Vulcanus","__bridge",""# + socket + #"","ffmpef"]}]"# }
        #expect(notice(socketA) != notice(socketB))
        #expect(HarnessManager.withoutSocket(notice(socketA), socket: socketA) == HarnessManager.withoutSocket(notice(socketB), socket: socketB))
        #expect(HarnessManager.withoutSocket("unchanged", socket: nil) == "unchanged")
    }

    @Test func terminalEventsAreSingleAndCancellationIsQuiet() throws {
        let store = try ChatStore(url: nil)
        let events = Locked<[ChatEvent]>([])
        let sink = EventSink(store: store, chatID: "c", emit: { event in events.withLock { $0.append(event) } })
        sink.event(.textDelta(id: "p", delta: "one"))
        sink.event(.error(message: "first"))
        sink.event(.finish)
        sink.event(.textDelta(id: "p", delta: "late"))
        #expect(events.withLock { $0.count } == 1)
        #expect(sink.terminal(failure: VulcanusError("second"), cancelled: false) == .error(message: "first"))
        sink.event(.error(message: "killed"))
        #expect(sink.terminal(failure: VulcanusError("killed"), cancelled: true) == .finish)
    }
}
