import Testing
@testable import VulcanusCore

// Ported from the tests in `harness/mappers.rs`.
@Suite struct MapperTests {
    @Test func claudeStreamAndCompleteAreNotRepeated() {
        var m = ClaudeMapper()
        _ = m.map(["type": "stream_event", "event": ["type": "message_start", "message": ["id": "m"]]])
        _ = m.map(["type": "stream_event", "event": ["type": "content_block_start", "index": 0, "content_block": ["type": "thinking"]]])
        #expect(
            m.map(["type": "stream_event", "event": ["type": "content_block_delta", "index": 0, "delta": ["type": "thinking_delta", "thinking": "plan"]]])
                == [.reasoningDelta(id: "m:0", delta: "plan")])
        #expect(m.map(["type": "assistant", "message": ["id": "m", "content": [["type": "thinking", "thinking": "plan"]]]]).isEmpty)
        #expect(
            m.map(["type": "assistant", "parent_tool_use_id": "sub", "message": ["id": "s", "content": [["type": "text", "text": "hidden"]]]])
                .isEmpty)
    }

    @Test func claudePreservesDistinctBlocksWithTheSameMessageID() {
        var m = ClaudeMapper()
        let thinking: JSONValue = ["type": "assistant", "message": ["id": "m", "content": [["type": "thinking", "thinking": "plan"]]]]
        let text: JSONValue = ["type": "assistant", "message": ["id": "m", "content": [["type": "text", "text": "answer"]]]]
        let tool: JSONValue = [
            "type": "assistant",
            "message": ["id": "m", "content": [["type": "tool_use", "id": "tool", "name": "Read", "input": ["path": "notes.txt"]]]],
        ]
        #expect(m.map(thinking) == [.reasoningDelta(id: "m:0", delta: "plan")])
        #expect(m.map(text) == [.textDelta(id: "m:0", delta: "answer")])
        #expect(m.map(tool) == [.toolCall(id: "tool", name: "Read", input: ["path": "notes.txt"])])
        #expect(m.map(tool).isEmpty)
    }

    @Test func malformedClaudeToolInputSurvives() {
        var m = ClaudeMapper()
        _ = m.map([
            "type": "stream_event", "event": ["type": "content_block_start", "index": 0, "content_block": ["type": "tool_use", "id": "t", "name": "Edit"]],
        ])
        _ = m.map([
            "type": "stream_event", "event": ["type": "content_block_delta", "index": 0, "delta": ["type": "input_json_delta", "partial_json": "{bad"]],
        ])
        #expect(
            m.map(["type": "stream_event", "event": ["type": "content_block_stop", "index": 0]])
                == [.toolCall(id: "t", name: "Edit", input: ["raw": "{bad"])])
    }

    @Test func claudeSessionResultsAndErrors() {
        var m = ClaudeMapper()
        #expect(m.map(["type": "system", "subtype": "init", "session_id": "s1"]) == [.session(sessionID: "s1")])
        #expect(
            m.map(["type": "user", "message": ["content": [["type": "tool_result", "tool_use_id": "t", "content": [["type": "text", "text": "a"], ["type": "text", "text": "b"]], "is_error": true]]]])
                == [.toolResult(id: "t", output: "a\nb", isError: true)])
        #expect(m.map(["type": "result", "subtype": "success"]) == [.finish])
        #expect(m.map(["type": "result", "subtype": "error_max_turns", "is_error": true]) == [.error(message: "Claude Code ended with error_max_turns")])
        #expect(m.map(["type": "result", "subtype": "error", "errors": ["one", ["code": 2]]]) == [.error(message: "one\n{\"code\":2}")])
    }

    @Test func codexCompletionPreservesToolsWithoutDuplicateCalls() {
        var m = CodexMapper()
        let p: JSONValue = ["item": ["id": "t", "type": "commandExecution", "command": "ls", "exitCode": 2, "aggregatedOutput": "denied"]]
        #expect(m.map("item/started", p).count == 1)
        #expect(m.map("item/started", p).isEmpty)
        #expect(m.map("item/completed", p) == [.toolResult(id: "t", output: "denied", isError: true)])
        #expect(m.map("item/completed", p).isEmpty)
        _ = m.map("item/reasoning/summaryTextDelta", ["itemId": "r", "delta": "plan"])
        #expect(m.map("item/completed", ["item": ["id": "r", "type": "reasoning", "summary": ["plan"]]]).isEmpty)
        #expect(m.map("turn/completed", ["turn": ["status": "failed", "error": ["message": "boom"]]]) == [.error(message: "boom")])
        #expect(m.map("turn/completed", ["turn": ["status": "completed"]]) == [.finish])
    }

    @Test(arguments: [
        (JSONValue.null, JSONValue("answer"), JSONValue("answer")),
        ("", "fallback", ""),
        (false, "fallback", false),
        ([], "fallback", []),
        (.null, .null, ""),
    ] as [(JSONValue, JSONValue, JSONValue)])
    func codexToolResultsSkipNullButPreserveNonNullValues(primary: JSONValue, fallback: JSONValue, expected: JSONValue) {
        var m = CodexMapper()
        let item: JSONValue = [
            "item": ["id": "tool", "type": "dynamicToolCall", "tool": "demo", "arguments": [:], "contentItems": primary, "result": fallback, "success": true],
        ]
        #expect(
            m.map("item/completed", item) == [.toolCall(id: "tool", name: "demo", input: [:]), .toolResult(id: "tool", output: expected, isError: false)])
    }

    @Test(arguments: [
        (JSONValue.null, JSONValue("permission denied"), JSONValue("permission denied")),
        ("", "fallback", ""),
        (false, "fallback", false),
        ([], "fallback", []),
        (.null, .null, ""),
    ] as [(JSONValue, JSONValue, JSONValue)])
    func openCodeToolResultsSkipNullButPreserveNonNullValues(primary: JSONValue, fallback: JSONValue, expected: JSONValue) {
        var m = OpenCodeMapper()
        let event: JSONValue = ["type": "tool_use", "part": ["id": "tool", "tool": "read", "state": ["status": "error", "output": primary, "error": fallback]]]
        #expect(m.map(event) == [.toolCall(id: "tool", name: "read", input: [:]), .toolResult(id: "tool", output: expected, isError: true)])
    }

    @Test func openCodeGrowthAndToolResultsDeduplicate() {
        var m = OpenCodeMapper()
        #expect(m.map(["type": "text", "sessionID": "s", "part": ["id": "p", "text": "Hel"]]).count == 2)
        #expect(m.map(["type": "text", "sessionID": "s", "part": ["id": "p", "text": "Hello"]]) == [.textDelta(id: "p", delta: "lo")])
        #expect(m.map(["type": "text", "part": ["id": "p", "text": "Hello"]]).isEmpty)
        let tool: JSONValue = ["type": "tool_use", "part": ["id": "t", "tool": "bash", "state": ["status": "completed", "input": [:], "output": "ok"]]]
        #expect(m.map(tool).count == 2)
        #expect(m.map(tool).isEmpty)
    }

    @Test func openCodeCancelledFormsAreWarningsNotFailures() {
        var m = OpenCodeMapper()
        _ = m.map(["type": "text", "sessionID": "s", "part": ["id": "p", "text": "Done."]])
        let cancelled = m.map(["type": "error", "message": "Cancelled a request for input this run cannot answer: Web Search"])
        #expect(cancelled == [.warning(message: "OpenCode skipped a request for input it cannot ask during a run (Web Search); the turn went on without it.")])
        #expect(m.exitFailureIsOnlyCancelledForms)
        // Any other error keeps the exit code meaningful.
        #expect(m.map(["type": "error", "error": ["name": "ProviderError"]]) == [.error(message: "ProviderError")])
        #expect(!m.exitFailureIsOnlyCancelledForms)
        // A cancelled form before any reply text is still a failed turn.
        var silent = OpenCodeMapper()
        _ = silent.map(["type": "error", "message": "Cancelled a request for input this run cannot answer: Login"])
        #expect(!silent.exitFailureIsOnlyCancelledForms)
    }

    @Test func modelCatalogsUseLiveEffortsAndFilterUnavailableModels() {
        let c = claudeModels([
            ["value": "default", "supportsEffort": true, "supportedEffortLevels": ["low", "xhigh"]],
            ["value": "fast", "supportedEffortLevels": ["high"]],
        ])
        #expect(c[0].efforts[1].label == "Extra high")
        #expect(c[0].isDefault == true)
        #expect(c[1].efforts.isEmpty)
        let o = openCodeModels(
            [
                "data": [
                    ["providerID": "local", "modelID": "active"], ["providerID": "local", "modelID": "old", "status": "deprecated"],
                    ["providerID": "local", "modelID": "off", "enabled": false],
                ]
            ], default: "local/active")
        #expect(o.count == 1)
        #expect(o[0].isDefault == true)
        #expect(o[0].group == "local")
        #expect(codexModels(["data": [["id": "hidden", "hidden": true]]]).isEmpty)
        let codex = codexModels([
            "data": [["model": "gpt", "supportedReasoningEfforts": [["reasoningEffort": "low", "description": "fast"]], "defaultReasoningEffort": "low"]]
        ])
        #expect(codex == [ModelInfo(id: "gpt", label: "gpt", efforts: [EffortOption(id: "low", label: "Low", description: "fast")], defaultEffort: "low", isDefault: false)])
        let lines = openCodeModels(lines: "opencode/hy4-flash-free\nomlx/Qwen3.8-27B-4bit\nnot a model\n", default: "opencode/hy4-flash-free")
        #expect(lines.map(\.id) == ["opencode/hy4-flash-free", "omlx/Qwen3.8-27B-4bit"])
        #expect(lines[0].isDefault == true)
        #expect(lines[1].group == "omlx")
    }
}
