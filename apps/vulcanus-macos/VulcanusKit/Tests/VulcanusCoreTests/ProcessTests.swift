import Foundation
import Synchronization
import Testing
@testable import VulcanusCore

@Suite struct ProcessTests {
    @Test func jsonLinesIgnoreNoiseAndPreserveSplitUTF8() {
        var splitter = LineSplitter()
        let bytes = Data("banner\n{\"a\":\"é\"}\n{\"b\":1}".utf8)
        // Split inside the two-byte "é".
        let cut = bytes.firstIndex(of: 0xC3)! + 1
        var lines = splitter.push(bytes[..<cut])
        lines += splitter.push(bytes[cut...])
        let last = splitter.finish()
        #expect(lines.compactMap(parseJSONLine) == [["a": "é"]])
        #expect(last.flatMap(parseJSONLine) == ["b": 1])
        #expect(parseJSONLine(Data("  not json".utf8)) == nil)
    }

    @Test func captureCollectsOutputAndExitCode() async throws {
        let result = try await capture(Command("/bin/sh", ["-c", "echo out; echo err >&2; exit 3"]), timeout: 10)
        #expect(result.stdout == "out\n")
        #expect(result.stderr == "err\n")
        #expect(result.code == 3)
    }

    @Test func captureBoundsBytesAndTimesOut() async throws {
        await #expect(throws: VulcanusError("Context too large")) {
            _ = try await capture(Command("/bin/sh", ["-c", "head -c 5000 /dev/zero"]), timeout: 10, limit: 100)
        }
        await #expect(throws: VulcanusError("Timed out")) {
            _ = try await capture(Command("/bin/sleep", ["10"]), timeout: 0.3)
        }
    }

    @Test func cancellationKillsTheWholeGroup() async throws {
        let marker = try temporaryDirectory().appending(path: "child.pid")
        // The shell starts a background grandchild that would outlive a plain kill of the shell.
        let command = Command("/bin/sh", ["-c", "sleep 30 & echo $! > '\(marker.path)'; printf '{\"type\":\"x\"}\\n'; wait"])
        let seen = Mutex(0)
        let task = Task {
            try await stream(command, input: "", map: { _ in [.warning(message: "x")] }, emit: { _ in seen.withLock { $0 += 1 } })
        }
        while seen.withLock({ $0 }) == 0 { try await Task.sleep(for: .milliseconds(20)) }
        task.cancel()
        try await task.value
        let pid = try #require(Int32(String(contentsOf: marker, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)))
        try await Task.sleep(for: .milliseconds(100))
        #expect(kill(pid, 0) == -1)
    }

    @Test func streamReportsStderrTailOnFailure() async throws {
        await #expect(throws: VulcanusError("bad things")) {
            try await stream(Command("/bin/sh", ["-c", "echo 'bad things' >&2; exit 1"]), input: "", map: { _ in [] }, emit: { _ in })
        }
        await #expect(throws: VulcanusError("Process exited with code 2")) {
            try await stream(Command("/bin/sh", ["-c", "exit 2"]), input: "", map: { _ in [] }, emit: { _ in })
        }
    }

    @Test func streamFinishesWhenTheCLIExitsButAChildHoldsStdout() async throws {
        let command = Command("/bin/sh", ["-c", "sleep 30 & printf '{\"ok\":true}\\n'; exit 0"])
        try await withDeadline(5, message: "hung") {
            try await stream(command, input: "", map: { _ in [] }, emit: { _ in })
        }
    }

    @Test func jsonRPCCorrelatesErrorsRefusesApprovalsAndReportsCrashes() async throws {
        // A tiny peer: answers request 1, fails request 2, asks the client for approval, then exits.
        let script = """
            read line; echo '{"id":1,"result":{"ok":true}}'
            read line; echo '{"id":2,"error":{"message":"nope"}}'
            echo '{"id":"srv","method":"item/approve","params":{}}'
            read reply; echo "$reply" >&2
            echo '{"method":"turn/completed","params":{"threadId":"t"}}'
            sleep 0.2; exit 4
            """
        let rpc = try JSONRPCConnection(Command("/bin/sh", ["-c", script]))
        let notes = rpc.subscribe()
        #expect(try await rpc.request("a", [:]) == ["ok": true])
        await #expect(throws: VulcanusError("nope")) { _ = try await rpc.request("b", [:]) }
        var iterator = notes.makeAsyncIterator()
        #expect(await iterator.next()?["method"] == "turn/completed")
        let reason = await rpc.closed()
        #expect(reason.contains("Unsupported request: item/approve"))
        #expect(rpc.isClosed)
        await #expect(throws: VulcanusError.self) { _ = try await rpc.request("c", [:]) }
    }

    @Test func versionManagerShimsAreKeptWhenNoMiseIsPresent() async {
        #expect(await ShellEnvironment.resolveVersionManagerShims("/usr/bin:/bin:/usr/bin") == "/usr/bin:/bin")
    }
}

@Suite struct ProcessDeadlineTests {
    @Test func limitFailureDoesNotWaitForTheProcess() async throws {
        let started = ContinuousClock.now
        await #expect(throws: VulcanusError("Context too large")) {
            _ = try await capture(Command("/bin/sh", ["-c", "head -c 5000 /dev/zero; sleep 10"]), timeout: 20, limit: 100)
        }
        #expect(ContinuousClock.now - started < .seconds(3))
    }

    @Test func timeoutStopsTheProcessPromptly() async throws {
        let started = ContinuousClock.now
        await #expect(throws: VulcanusError("Timed out")) {
            _ = try await capture(Command("/bin/sleep", ["10"]), timeout: 0.3)
        }
        #expect(ContinuousClock.now - started < .seconds(3))
    }
}
