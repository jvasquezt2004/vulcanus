import Foundation
import Testing

@testable import VulcanusCore

@Suite struct OpenCodeLoginTests {
    let now = Date(timeIntervalSince1970: 1_000_000)

    private func oauth(_ integration: String, expiresIn: Int?, active: Bool = true, metadata: JSONValue = [:]) -> JSONValue {
        [
            "id": .string("cred_\(integration)"), "integrationID": .string(integration), "label": "x", "active": .bool(active),
            "value": [
                "type": "oauth", "methodID": "m", "access": .string("access-\(integration)"),
                "refresh": .string("refresh-\(integration)"),
                "expires": .int(expiresIn.map { Int64(1_000_000 + $0) * 1000 } ?? 0), "metadata": metadata,
            ],
        ]
    }

    private let key: JSONValue = [
        "id": "cred_key", "integrationID": "anthropic", "label": "x", "active": true, "value": ["type": "key", "key": "k"],
    ]

    @Test func expiringLoginsReachTheSandboxWithoutTheirRefreshToken() {
        let copies = OpenCodeLogins.sandboxCopies([oauth("openai", expiresIn: 3600)], now: now)
        #expect(copies.count == 1)
        #expect(copies[0]["value"]["access"] == "access-openai")
        #expect(copies[0]["value"]["refresh"] == "")
        // Non-expiring in the sandbox, so its OpenCode never tries to renew.
        #expect(copies[0]["value"]["expires"] == 0)
        #expect(!copies[0].jsonString.contains("refresh-openai"))
    }

    @Test func keysAndTokensThatNeverExpireAreCopiedAndTheRestLeftOut() {
        let host = [
            oauth("copilot", expiresIn: nil), key, oauth("dead", expiresIn: -60),
            oauth("mcp", expiresIn: 3600, metadata: ["serverUrl": "https://mcp.example.com"]),
        ]
        let copies = OpenCodeLogins.sandboxCopies(host, now: now)
        #expect(copies.map { $0.text("integrationID") } == ["copilot", "anthropic"])
        #expect(copies[0]["value"]["refresh"] == "refresh-copilot")
        #expect(copies[1]["value"] == key["value"])
    }

    private func copy(_ login: JSONValue) -> JSONValue { OpenCodeLogins.sandboxCopies([login], now: now)[0] }

    private func renewed(_ login: JSONValue) -> JSONValue {
        var login = login
        var value = login["value"]
        value["access"] = "renewed"
        login["value"] = value
        return login
    }

    @Test func aRenewedTokenKeepsItsMarkedId() {
        let login = oauth("openai", expiresIn: 3600)
        #expect(copy(login).text("id").hasPrefix(OpenCodeLogins.marker))
        #expect(copy(renewed(login)).text("id") == copy(login).text("id"))
        #expect(copy(oauth("other", expiresIn: 3600)).text("id") != copy(login).text("id"))
    }

    @Test func onlyWhatDiffersInTheSandboxIsChanged() {
        let login = copy(oauth("openai", expiresIn: 3600))
        let id = login.text("id")
        let own: JSONValue = ["id": "cred_own", "integrationID": "x", "label": "x", "active": true, "value": ["type": "key", "key": "k"]]
        #expect(OpenCodeLogins.changes(stored: [], wanted: [login]) == [.add(login), .activate(id: id)])
        #expect(OpenCodeLogins.changes(stored: [login, own], wanted: [login]) == [])
        let fresh = copy(renewed(oauth("openai", expiresIn: 3600)))
        #expect(OpenCodeLogins.changes(stored: [login], wanted: [fresh]) == [.replace(fresh), .activate(id: id)])
        // Signed out on the host: the mirror goes, the sandbox's own login stays.
        #expect(OpenCodeLogins.changes(stored: [login, own], wanted: []) == [.remove(id: id)])
        var inactive = login
        inactive["active"] = false
        #expect(OpenCodeLogins.changes(stored: [inactive], wanted: [login]) == [.activate(id: id)])
    }

    @Test func activeLoginsAloneAreRenewed() {
        let host = [oauth("spare", expiresIn: 10, active: false), oauth("openai", expiresIn: 3600), oauth("other", expiresIn: 200)]
        #expect(OpenCodeLogins.due(host, now: now) == ["other"])
        // Thirty seconds inside the window of the first token to expire, and never in a tight loop.
        #expect(OpenCodeLogins.nextRenewal([oauth("openai", expiresIn: 3600)], now: now) == now.addingTimeInterval(3600 - 270))
        #expect(OpenCodeLogins.nextRenewal(host, now: now) == now.addingTimeInterval(60))
        #expect(OpenCodeLogins.nextRenewal([key], now: now) == nil)
    }

    @Test func exportOutputIsParsedAfterOtherText() {
        #expect(OpenCodeLogins.parseExport("[]\n") == [])
        #expect(OpenCodeLogins.parseExport("[note] starting\n[\n  {\"id\":\"a\"}\n]\n")?.count == 1)
        #expect(OpenCodeLogins.parseExport("failed") == nil)
    }

    @Test func startedOperationsFinishInOrderAfterTheirCallerIsCancelled() async {
        let operations = SerialOperations()
        let order = Locked<[Int]>([])
        let first = Task {
            await operations.run {
                try? await Task.sleep(for: .milliseconds(80))
                order.withLock { $0.append(Task.isCancelled ? -1 : 1) }
            }
        }
        try? await Task.sleep(for: .milliseconds(20))
        first.cancel()
        await operations.run { order.withLock { $0.append(2) } }
        #expect(order.withLock { $0 } == [1, 2])
    }
}
