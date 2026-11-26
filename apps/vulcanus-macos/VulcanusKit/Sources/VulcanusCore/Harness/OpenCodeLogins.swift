import Foundation

// Shares this Mac's OpenCode logins with the sandboxed OpenCode, so people do not sign in twice.
//
// A sandboxed agent can read whatever it is given, so it only gets logins it cannot renew: the
// refresh token stays on the host, where the user's own OpenCode renews it. Everything goes through
// OpenCode's own commands and server API; the app never opens either login database itself.

/// What of a host login (an `opencode auth export` entry) the sandbox may hold.
enum OpenCodeLogins {
    /// Marks the sandbox logins that mirror the host's; logins made inside the sandbox are left alone.
    static let marker = "cred_vkhost_"
    /// OpenCode renews an access token only this close to its expiry.
    static let renewalWindow: TimeInterval = 5 * 60

    /// When an access token that gets renewed runs out; `nil` for API keys and tokens that never expire.
    static func expiry(_ login: JSONValue) -> Date? {
        let value = login["value"]
        guard value["type"] == "oauth", let milliseconds = value["expires"].int, milliseconds > 0 else { return nil }
        return Date(timeIntervalSince1970: Double(milliseconds) / 1000)
    }

    /// Sign-ins of MCP servers stay on the host: the sandbox does not run the host's MCP servers.
    private static func forModels(_ login: JSONValue) -> Bool { !login["value"]["metadata"]["serverUrl"].exists }

    private static func activeExpiring(_ host: [JSONValue]) -> [(integration: String, expiry: Date)] {
        host.compactMap { login in
            guard forModels(login), login["active"] == true, let integration = login["integrationID"].nonEmptyString,
                let expiry = expiry(login)
            else { return nil }
            return (integration, expiry)
        }
    }

    /// Integrations whose active login the host's OpenCode would renew now.
    static func due(_ host: [JSONValue], now: Date) -> [String] {
        activeExpiring(host).filter { $0.expiry <= now.addingTimeInterval(renewalWindow) }.map(\.integration)
    }

    /// When a long run next needs fresh tokens: just inside the host's renewal window.
    static func nextRenewal(_ host: [JSONValue], now: Date) -> Date? {
        activeExpiring(host).map(\.expiry).min().map { max($0.addingTimeInterval(30 - renewalWindow), now.addingTimeInterval(60)) }
    }

    /// The logins the sandbox should hold.
    ///
    /// API keys and non-expiring tokens are copied as they are (neither is ever rotated). An
    /// expiring login loses its refresh token and is marked non-expiring, so the sandbox's OpenCode
    /// uses the access token and never tries to renew it. Expired ones are useless and left out.
    ///
    /// The id follows the host's, so a renewed token keeps it. A run in progress is tied to its
    /// login's id: under a new one its next request fails with "Model unavailable".
    static func sandboxCopies(_ host: [JSONValue], now: Date) -> [JSONValue] {
        let copies = host.compactMap { login -> JSONValue? in
            guard forModels(login), login.object != nil else { return nil }
            var copy = login
            if let expiry = expiry(login) {
                guard expiry > now else { return nil }
                var value = copy["value"]
                value["refresh"] = ""
                value["expires"] = 0
                copy["value"] = value
            }
            copy["id"] = .string(marker + sha256(login.text("id")).prefix(32))
            return copy
        }
        return copies
    }

    enum Change: Equatable {
        case add(JSONValue)
        /// Removed and created again under the same id, with new contents.
        case replace(JSONValue)
        case remove(id: String)
        case activate(id: String)
    }

    /// What turns the sandbox's `stored` logins into the `wanted` ones. Logins without the marker
    /// were made inside the sandbox and are never removed.
    static func changes(stored: [JSONValue], wanted: [JSONValue]) -> [Change] {
        let existing = Dictionary(stored.map { ($0.text("id"), $0) }, uniquingKeysWith: { first, _ in first })
        var changes: [Change] = []
        for login in wanted {
            guard let old = existing[login.text("id")] else {
                changes.append(.add(login))
                continue
            }
            if ["integrationID", "label", "value"].contains(where: { old[$0] != login[$0] }) { changes.append(.replace(login)) }
        }
        let kept = Set(wanted.map { $0.text("id") })
        changes += existing.keys.filter { $0.hasPrefix(marker) && !kept.contains($0) }.sorted().map { .remove(id: $0) }
        // Removing and creating can move which login is active, so restate it after any change.
        let moved = !changes.isEmpty
        changes += wanted.filter { $0["active"] == true && (moved || existing[$0.text("id")]?["active"] != true) }
            .map { .activate(id: $0.text("id")) }
        return changes
    }

    /// The array printed by `opencode auth export`, which may follow other output.
    static func parseExport(_ output: String) -> [JSONValue]? {
        guard let start = output.range(of: #"\[\s*(\{|\])"#, options: .regularExpression) else { return nil }
        return (try? JSONValue.parse(String(output[start.lowerBound...])))?.array
    }
}

/// A private, password-protected `opencode serve` that lives for one exchange.
struct OpenCodeServer: Sendable {
    var url: String
    var authorization: String

    /// The status and JSON body of one API request.
    func send(_ method: String, _ path: String, body: JSONValue? = nil, timeout: Double = 5) async throws -> (Int, JSONValue) {
        guard let target = URL(string: url + path) else { throw VulcanusError("Invalid OpenCode URL") }
        var request = URLRequest(url: target)
        request.httpMethod = method
        request.timeoutInterval = timeout
        request.setValue(authorization, forHTTPHeaderField: "Authorization")
        if let body {
            request.httpBody = body.data()
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw VulcanusError("OpenCode did not answer \(path)") }
        return (http.statusCode, (try? JSONValue.parse(data)) ?? .null)
    }

    /// Starts a server, runs `body` against it and stops it. `prepare` may confine the command.
    static func with<T: Sendable>(
        bin: URL, environment: ShellEnvironment, directory: String?, timeout: Double,
        prepare: (Command) async throws -> Command, _ body: @escaping @Sendable (OpenCodeServer) async throws -> T
    ) async throws -> T {
        let password = UUID().uuidString
        var serve = await environment.command(bin, ["serve", "--stdio", "--port", "0"])
        serve.environment["OPENCODE_PASSWORD"] = password
        if let directory { serve.currentDirectory = directory }
        let child = try ChildProcess(try await prepare(serve), stdin: .pipe, stdout: .pipe, stderr: .null)
        defer { child.killGroup() }
        let stdout = child.stdout!
        let authorization = "Basic " + Data("opencode:\(password)".utf8).base64EncodedString()
        let result = await Result {
            try await withDeadline(timeout, message: "OpenCode's private server timed out") {
                try await withTaskCancellationHandler {
                    for await event in jsonLines(stdout) {
                        if let url = event["url"].string, loopbackPort(url) != nil {
                            let url = url.hasSuffix("/") ? String(url.dropLast()) : url
                            return try await body(OpenCodeServer(url: url, authorization: authorization))
                        }
                    }
                    throw VulcanusError("OpenCode server did not report a URL")
                } onCancel: {
                    child.killGroup()
                }
            }
        }
        // Keep stdin open until the exchange finishes (`serve --stdio` exits when stdin closes).
        withExtendedLifetime(child.stdin) {}
        await child.cleanup()
        return try result.get()
    }
}

/// Runs operations one at a time. An operation that has started is not cancelled with its caller:
/// stopping the host's OpenCode between a token renewal and saving it would sign the user out.
actor SerialOperations {
    private var last: Task<Void, Never>?

    func run<T: Sendable>(_ operation: @escaping @Sendable () async -> T) async -> T {
        let previous = last
        let task = Task {
            await previous?.value
            return await operation()
        }
        last = Task { _ = await task.value }
        return await task.value
    }
}

struct OpenCodeLoginStatus: Sendable {
    /// What the user should know, for example that a login has to be renewed on the Mac.
    var warnings: [String] = []
    /// When to share again during a long run; `nil` when no shared token expires.
    var nextRenewal: Date?
}

extension HarnessManager {
    /// Brings the sandbox's OpenCode logins in step with this Mac's: new ones are added, renewed
    /// ones replaced and signed-out ones removed. Never throws; free and local models work without.
    func shareOpenCodeLogins(bin: URL) async -> OpenCodeLoginStatus {
        guard sandbox.syncsHostCredentials else { return OpenCodeLoginStatus() }
        return await openCodeLoginSharing.run { [self] in
            do {
                var host = try await hostOpenCodeLogins(bin: bin)
                let due = OpenCodeLogins.due(host, now: Date())
                if !due.isEmpty {
                    for integration in due {
                        do { try await renewHostOpenCodeLogin(bin: bin, integration: integration) } catch {
                            Log.warning("Could not renew the OpenCode \(integration) login: \(error.userMessage)")
                        }
                    }
                    host = try await hostOpenCodeLogins(bin: bin)
                }
                let now = Date()
                try await mirrorOpenCodeLogins(bin: bin, OpenCodeLogins.sandboxCopies(host, now: now))
                var status = OpenCodeLoginStatus(nextRenewal: OpenCodeLogins.nextRenewal(host, now: now))
                status.warnings = OpenCodeLogins.due(host, now: now.addingTimeInterval(-OpenCodeLogins.renewalWindow)).map {
                    "OpenCode's \($0) login on this Mac has expired and could not be renewed. Run `opencode auth login` in Terminal."
                }
                return status
            } catch {
                Log.warning("Sharing OpenCode logins: \(error.userMessage)")
                return OpenCodeLoginStatus(
                    warnings: ["This Mac's OpenCode logins could not be shared with the sandbox: \(error.userMessage)"],
                    nextRenewal: Date().addingTimeInterval(60))
            }
        }
    }

    /// Shares again whenever a token is about to expire, until the returned task is cancelled.
    func keepOpenCodeLoginsFresh(bin: URL, from status: OpenCodeLoginStatus) -> Task<Void, Never> {
        Task { [self] in
            var next = status.nextRenewal
            while let date = next {
                do { try await Task.sleep(for: .seconds(max(0, date.timeIntervalSinceNow))) } catch { return }
                next = await shareOpenCodeLogins(bin: bin).nextRenewal
            }
        }
    }

    // Error messages here must not quote command output: it holds secrets.
    private func hostOpenCodeLogins(bin: URL) async throws -> [JSONValue] {
        var command = await environment.command(bin, ["auth", "export", "--standalone"])
        command.currentDirectory = paths.data.path
        let result = try await capture(command, timeout: 45)
        guard result.code == 0, let logins = OpenCodeLogins.parseExport(result.stdout) else {
            throw VulcanusError("`opencode auth export` failed")
        }
        return logins
    }

    /// Has the host's OpenCode renew a login, without a model request: asking for text from a
    /// variant that does not exist renews the login first and is then refused.
    private func renewHostOpenCodeLogin(bin: URL, integration: String) async throws {
        try await OpenCodeServer.with(bin: bin, environment: environment, directory: paths.data.path, timeout: 45, prepare: { $0 }) { server in
            // Providers load after the server starts, separately for its two catalogs.
            var model: String?
            for _ in 0..<40 where model == nil {
                let (_, list) = try await server.send("GET", "/api/model")
                model = list["data"].items.first { $0["providerID"].string == integration }?["id"].string
                if model == nil { try await Task.sleep(for: .milliseconds(200)) }
            }
            guard let model else { return }
            let request: JSONValue = [
                "prompt": "renew",
                "model": ["providerID": .string(integration), "id": .string(model), "variant": "vulcanus-renew-login"],
            ]
            for _ in 0..<40 {
                let (status, _) = try await server.send("POST", "/api/experimental/generate/text", body: request, timeout: 35)
                if status != 404 { return }
                try await Task.sleep(for: .milliseconds(200))
            }
        }
    }

    /// Applies the changes through one private server inside the sandbox, so that a replaced
    /// login is only missing for the moment between two requests.
    private func mirrorOpenCodeLogins(bin: URL, _ logins: [JSONValue]) async throws {
        let sandbox = sandbox
        try await OpenCodeServer.with(
            bin: bin, environment: environment, directory: nil, timeout: 45,
            prepare: { try await sandbox.wrap($0, harness: "opencode", workspace: nil, readOnly: [], skills: nil) }
        ) { server in
            @discardableResult
            func send(_ method: String, _ path: String, _ body: JSONValue? = nil) async throws -> JSONValue {
                let (status, reply) = try await server.send(method, path, body: body)
                guard (200..<300).contains(status) else { throw VulcanusError("The sandbox's OpenCode refused a login change (\(status))") }
                return reply
            }
            func create(_ login: JSONValue) async throws {
                var body = login
                body["activate"] = .bool(login["active"] == true)
                var object = body.object ?? [:]
                object["active"] = nil
                try await send("POST", "/api/credential", .object(object))
            }
            guard let stored = try await send("GET", "/api/credential")["data"].array else {
                throw VulcanusError("The sandbox's logins could not be read")
            }
            // Escaped because stored ids come from a database the agent can write.
            func path(_ id: String) throws -> String {
                guard let escaped = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(.init(charactersIn: "_-"))) else {
                    throw VulcanusError("Invalid login id")
                }
                return "/api/credential/\(escaped)"
            }
            for change in OpenCodeLogins.changes(stored: stored, wanted: logins) {
                switch change {
                case .add(let login): try await create(login)
                case .replace(let login):
                    try await send("DELETE", try path(login.text("id")))
                    try await create(login)
                case .remove(let id): try await send("DELETE", try path(id))
                case .activate(let id): try await send("POST", try path(id) + "/activate")
                }
            }
        }
    }
}
