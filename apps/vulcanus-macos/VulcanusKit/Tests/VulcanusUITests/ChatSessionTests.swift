import Testing
import VulcanusCore
@testable import VulcanusUI

@MainActor
@Suite struct ChatSessionTests {
    /// The assistant message after these events, as the AI SDK would store it.
    func reply(_ events: [ChatEvent]) -> (ChatSession, JSONValue) {
        let session = ChatSession(id: "chat")
        session.begin(prompt: "Hello", runID: "run")
        events.forEach(session.apply)
        return (session, session.messages[1].json["parts"])
    }

    @Test func streamsTextAndReasoningIntoClosedPartsInOrder() {
        let (session, parts) = reply([
            .session(sessionID: "s"), .reasoningDelta(id: "r", delta: "Plan"), .reasoningDelta(id: "r", delta: " it"),
            .textDelta(id: "t", delta: "Hel"), .textDelta(id: "t", delta: "lo"), .finish,
        ])
        #expect(
            parts
                == [
                    ["type": "step-start"], ["type": "reasoning", "text": "Plan it", "state": "done"],
                    ["type": "text", "text": "Hello", "state": "done"],
                ])
        #expect(session.status == .idle)
        #expect(session.messages[0].json == ["id": .string(session.messages[0].id), "role": "user", "parts": [["type": "text", "text": "Hello", "state": "done"]]])
    }

    @Test func aNewIDOpensANewPartAndToolsCloseTheOpenOne() {
        let (_, parts) = reply([
            .textDelta(id: "a", delta: "one"), .textDelta(id: "b", delta: "two"), .toolCall(id: "t1", name: "Bash", input: ["command": "ls"]),
            .textDelta(id: "b", delta: "three"), .toolResult(id: "t1", output: "files", isError: false), .finish,
        ])
        #expect(parts.array?.count == 5)
        #expect(parts[1]["text"] == "one" && parts[2]["text"] == "two" && parts[4]["text"] == "three")
        #expect(
            parts[3]
                == [
                    "type": "dynamic-tool", "toolCallId": "t1", "toolName": "Bash", "state": "output-available", "input": ["command": "ls"],
                    "output": "files",
                ])
    }

    @Test func toolErrorsKeepTheirTextAndWarningsAreSeparateParts() {
        let (_, parts) = reply([
            .toolCall(id: "t", name: "read", input: [:]), .toolResult(id: "t", output: ["code": 2], isError: true),
            .warning(message: "first"), .warning(message: "second"), .finish,
        ])
        #expect(parts[1]["state"] == "output-error")
        #expect(parts[1]["errorText"] == "{\n  \"code\" : 2\n}")
        #expect(!parts[1]["output"].exists)
        #expect(parts[2]["text"] == "Warning: first\n\n" && parts[3]["text"] == "Warning: second\n\n")
    }

    @Test func errorsAreShownNotSavedAndLateEventsAreIgnored() {
        let (session, parts) = reply([.textDelta(id: "t", delta: "partial"), .error(message: "quota exceeded"), .textDelta(id: "t", delta: "late")])
        #expect(session.failure == "quota exceeded")
        #expect(parts == [["type": "step-start"], ["type": "text", "text": "partial", "state": "done"]])
    }

    @Test func savedTranscriptsRoundTrip() throws {
        let (session, _) = reply([.reasoningDelta(id: "r", delta: "x"), .toolCall(id: "t", name: "mcp__vulcanus__search_tools", input: ["query": "audio"]), .finish])
        for message in session.messages {
            #expect(try ChatMessage(json: message.json) == message)
        }
    }

    @Test func toolLabelsFollowTheHarnessNamingSchemes() {
        #expect(ToolLabel(name: "mcp__vulcanus__search_tools", input: ["query": "audio"]).icon == "powerplug")
        #expect(ToolLabel(name: "vulcanus.call_tool", input: [:]).icon == "powerplug")
        #expect(ToolLabel(name: "shell", input: ["command": "ls -la\nsecond line"]).icon == "terminal")
        #expect(ToolLabel(name: "apply_patch", input: [:]).icon == "square.and.pencil")
        #expect(ToolLabel(name: "WebFetch", input: [:]).icon == "magnifyingglass")
        #expect(ToolLabel(name: "Task", input: [:]).icon == "wrench.and.screwdriver")
    }
}
