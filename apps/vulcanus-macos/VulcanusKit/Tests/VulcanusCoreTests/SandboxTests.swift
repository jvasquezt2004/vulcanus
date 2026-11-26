import Darwin
import Foundation
import Testing
@testable import VulcanusCore

// Ported from the tests in `sandbox/macos.rs`. The enforcement tests run real processes under
// the real kernel policy (`/usr/bin/sandbox-exec`); none needs network or provisioning.

/// A sandbox over temporary storage, with a placeholder interpreter (nothing provisioned).
struct SandboxFixture {
    let base: String
    let sandbox: SeatbeltSandbox
    let path: String
    let workspace: String
    let secret: String

    init() throws {
        base = try canonicalPath(try temporaryDirectory().path)
        let bin = joinPath(base, "bin")
        try FileManager.default.createDirectory(atPath: bin, withIntermediateDirectories: true)
        let resources = joinPath(base, "resources")
        try FileManager.default.createDirectory(atPath: resources, withIntermediateDirectories: true)
        sandbox = SeatbeltSandbox(
            data: URL(filePath: joinPath(base, "data")), resources: URL(filePath: resources),
            executable: URL(filePath: "/usr/bin/true"))
        try FileManager.default.createDirectory(atPath: parentPath(sandbox.pythonPath)!, withIntermediateDirectories: true)
        try Data("not python".utf8).write(to: URL(filePath: sandbox.pythonPath))
        workspace = joinPath(base, "work")
        try FileManager.default.createDirectory(atPath: workspace, withIntermediateDirectories: true)
        secret = joinPath(base, "host-secret")
        try Data("secret".utf8).write(to: URL(filePath: secret))
        path = bin
    }

    func input(_ executable: String = "python", _ arguments: [String] = [], cwd: String? = nil) -> Command {
        Command(executable, arguments, environment: ["PATH": path, "OPENAI_API_KEY": "host-secret"], currentDirectory: cwd)
    }
}

func params(_ command: Command) -> [(String, String)] {
    var out: [(String, String)] = []
    var index = 0
    while index < command.arguments.count - 1 {
        if command.arguments[index] == "-D" {
            let pair = command.arguments[index + 1]
            if let equals = pair.firstIndex(of: "=") { out.append((String(pair[..<equals]), String(pair[pair.index(after: equals)...]))) }
            index += 2
        } else {
            index += 1
        }
    }
    return out
}

@Suite struct SandboxPolicyTests {
    @Test func lockMatchesTheVersionConstants() throws {
        var pinned: [String] = []
        for line in SeatbeltSandbox.lock.split(separator: "\n") where !line.hasPrefix("#") && !line.trimmingCharacters(in: .whitespaces).isEmpty {
            if line.first?.isWhitespace == true {
                #expect(line.trimmingCharacters(in: .whitespaces).hasPrefix("--hash=sha256:"))
            } else {
                pinned.append(String(line.split(separator: " ")[0]))
                #expect(line.contains("--hash=") || line.hasSuffix("\\"), "every requirement needs a hash")
            }
        }
        #expect(
            pinned.sorted()
                == [
                    "numpy==\(SeatbeltSandbox.numpy)", "pandas==\(SeatbeltSandbox.pandas)", "python-dateutil==\(SeatbeltSandbox.dateutil)",
                    "six==\(SeatbeltSandbox.six)",
                ])
        #expect(SeatbeltSandbox.stamp.hasPrefix("python==\(SeatbeltSandbox.python)\n"))
        #expect(SeatbeltSandbox.stamp.hasSuffix(SeatbeltSandbox.lock))
    }

    @Test func rejectsSystemAndRuntimeWorkspaceOverlaps() throws {
        let base = try canonicalPath(try temporaryDirectory().path)
        let runtime = joinPath(base, "runtime")
        try FileManager.default.createDirectory(atPath: runtime, withIntermediateDirectories: true)
        let profile = joinPath(base, "profile")
        for workspace in ["/", "/usr", "/System/Library", base, runtime] {
            #expect(throws: VulcanusError.self) { try validateWorkspace(workspace, protected: [runtime], profile: profile) }
        }
        let work = joinPath(base, "work")
        try FileManager.default.createDirectory(atPath: work, withIntermediateDirectories: true)
        try validateWorkspace(work, protected: [runtime], profile: profile)
    }

    @Test func rejectsSymlinkedStorageAndWorkspaceAliases() throws {
        let base = try canonicalPath(try temporaryDirectory().path)
        let real = joinPath(base, "real")
        try FileManager.default.createDirectory(atPath: real, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let alias = joinPath(base, "alias")
        try FileManager.default.createSymbolicLink(atPath: alias, withDestinationPath: real)
        #expect(throws: VulcanusError.self) { try privateDirectory(alias) }
        #expect(throws: VulcanusError.self) { try validateWorkspace(try sandboxCanonical(alias), protected: [real], profile: joinPath(base, "p")) }
    }

    @Test func rejectsCredentialSocketAndAncestorGrants() throws {
        for path in ["/", "/Users", "/private/tmp", "/private/var", "/etc", "/tmp", "/dev/null", "/opt/homebrew", "/usr/../etc"] {
            #expect(throws: VulcanusError.self, "\(path)") { try validateGrant(path) }
        }
        if let home = hostHome {
            #expect(throws: VulcanusError.self) { try validateGrant(home) }
            for secret in [".ssh", "Library/Keychains"] where FileManager.default.fileExists(atPath: joinPath(home, secret)) {
                #expect(throws: VulcanusError.self, "\(secret)") { try validateGrant(joinPath(home, secret)) }
            }
        }
        let socket = "/tmp/vt-\(UUID().uuidString.prefix(8)).sock"
        let fd = try UnixSocket.listen(at: socket)
        defer {
            Darwin.close(fd)
            unlink(socket)
        }
        #expect(throws: VulcanusError.self) { try validateGrant(try canonicalPath(socket)) }
    }

    @Test func versionManagerAndHomebrewInstallationsAreWholeUnits() {
        #expect(managedInstallation("/opt/homebrew/Cellar/node/25.1.0/bin/node") == "/opt/homebrew/Cellar/node/25.1.0")
        #expect(managedInstallation("/opt/homebrew/Caskroom/codex/0.171.0/bin/codex") == "/opt/homebrew/Caskroom/codex/0.171.0")
        #expect(managedInstallation("/home/u/.nvm/versions/node/v26.1.0/bin/node") == "/home/u/.nvm/versions/node/v26.1.0")
        #expect(managedInstallation("/home/u/.local/share/mise/installs/node/26/bin/node") == "/home/u/.local/share/mise/installs/node/26")
        #expect(
            managedInstallation("/home/u/.local/share/fnm/node-versions/v26.1.0/installation/bin/node")
                == "/home/u/.local/share/fnm/node-versions/v26.1.0")
        #expect(managedInstallation("/opt/homebrew/bin/bun") == nil)
        #expect(managedInstallation("/usr/bin/git") == nil)
        #expect(managedInstallation("/home/u/random/installs/node/26/bin/node") == nil)
    }

    @Test func npmDependencyInventoryExcludesUnrelatedTools() throws {
        let base = try canonicalPath(try temporaryDirectory().path)
        let modules = joinPath(base, "node_modules")
        let package = joinPath(modules, "@vendor/cli")
        let dependency = joinPath(modules, "needed")
        for directory in [package, dependency, joinPath(modules, "unrelated")] {
            try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
        }
        try Data(#"{"dependencies":{"needed":"1"},"optionalDependencies":{"absent":"1"}}"#.utf8).write(to: URL(filePath: joinPath(package, "package.json")))
        #expect(try nodeDependencies(package) == [dependency])
        #expect(nodePackage(joinPath(package, "bin/cli.js")) == package)
        try Data(#"{"dependencies":{"../secret":"1"}}"#.utf8).write(to: URL(filePath: joinPath(package, "package.json")))
        #expect(throws: VulcanusError.self) { try nodeDependencies(package) }
    }

    /// A minimal 64-bit Mach-O image with the given dylib load commands.
    func macho(_ libraries: [String]) -> Data {
        var commands = Data()
        func le(_ value: UInt32) -> Data { withUnsafeBytes(of: value.littleEndian) { Data($0) } }
        for library in libraries {
            var name = Data(library.utf8)
            name.append(0)
            while name.count % 8 != 0 { name.append(0) }
            commands += le(0xc) + le(UInt32(24 + name.count)) + le(24) + Data(count: 12) + name
        }
        return le(0xfeed_facf) + Data(count: 12) + le(UInt32(libraries.count)) + le(UInt32(commands.count)) + Data(count: 8) + commands
    }

    @Test func machoDependenciesKeepOnlyExistingNonSystemLibraries() throws {
        let base = try canonicalPath(try temporaryDirectory().path)
        let library = joinPath(base, "libneeded.dylib")
        try Data("x".utf8).write(to: URL(filePath: library))
        let tool = URL(filePath: joinPath(base, "tool"))
        try macho([
            "/usr/lib/libSystem.B.dylib", "/System/Library/Frameworks/Security.framework/Security", "@rpath/libx.dylib", library,
            "/opt/stale/libgone.dylib",
        ]).write(to: tool)
        #expect(machoDependencies(tool.path) == [library])
        try Data("#!/bin/sh\n".utf8).write(to: tool)
        #expect(machoDependencies(tool.path).isEmpty)
        try macho(["/opt/x"]).prefix(20).write(to: tool)
        #expect(machoDependencies(tool.path).isEmpty)
        #expect(machoDependencies("/bin/ls").isEmpty)
    }

    @Test func machoRPathDependenciesResolveAgainstTheImage() throws {
        let base = try canonicalPath(try temporaryDirectory().path)
        let bundle = joinPath(base, "App.app/Contents")
        try FileManager.default.createDirectory(atPath: joinPath(bundle, "MacOS"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(atPath: joinPath(bundle, "Frameworks"), withIntermediateDirectories: true)
        let debug = joinPath(bundle, "MacOS/App.debug.dylib")
        let framework = joinPath(bundle, "Frameworks/libx.dylib")
        for library in [debug, framework] { try Data("x".utf8).write(to: URL(filePath: library)) }
        func le(_ value: UInt32) -> Data { withUnsafeBytes(of: value.littleEndian) { Data($0) } }
        func command(_ kind: UInt32, _ name: String, header: Int) -> Data {
            var bytes = Data(name.utf8)
            bytes.append(0)
            while (header + bytes.count) % 8 != 0 { bytes.append(0) }
            return le(kind) + le(UInt32(header + bytes.count)) + le(UInt32(header)) + Data(count: header - 12) + bytes
        }
        let commands = command(0xc, "@rpath/App.debug.dylib", header: 24) + command(0xc, "@rpath/libx.dylib", header: 24)
            + command(0xc, "@rpath/libmissing.dylib", header: 24) + command(0x8000_001c, "@executable_path", header: 12)
            + command(0x8000_001c, "@executable_path/../Frameworks", header: 12)
        let image = le(0xfeed_facf) + Data(count: 12) + le(5) + le(UInt32(commands.count)) + Data(count: 8) + commands
        let tool = joinPath(bundle, "MacOS/App")
        try image.write(to: URL(filePath: tool))
        #expect(machoDependencies(tool) == [debug, framework])
    }

    @Test func profileIsDenyByDefaultAndParameterizesEveryPath() throws {
        let base = try canonicalPath(try temporaryDirectory().path)
        let tool = joinPath(base, "tools/bin/tool")
        try FileManager.default.createDirectory(atPath: parentPath(tool)!, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: URL(filePath: tool))
        let work = joinPath(base, "evil\") (allow file-write* (subpath \"")
        try FileManager.default.createDirectory(atPath: work, withIntermediateDirectories: true)
        let (text, params) = SeatbeltSandbox.render(read: [tool, joinPath(base, "tools")], write: [work], loopback: nil, bridge: nil)
        #expect(text.hasPrefix("(version 1)\n(deny default)"))
        #expect(text.contains(#"(literal (param "R"#) && text.contains(#"(subpath (param "R"#))
        #expect(!text.contains("evil"))
        #expect(params.contains { $0.0 == "W0" && $0.1 == work })
        #expect(params.contains { $0.0.hasPrefix("A") && $0.1 == base })
        #expect(!text.contains(#"(allow file-read* (subpath (param "A"#))
        let allowAll = try #require(text.range(of: #"(remote ip "*:*")"#))
        let denyLoopback = try #require(text.range(of: #"(deny network-outbound (remote ip "localhost:*"))"#))
        #expect(allowAll.lowerBound < denyLoopback.lowerBound)
        #expect(!text.contains("network-bind") && !text.contains("network-inbound"))
    }

    @Test func commandConfinesTheWorkload() async throws {
        let f = try SandboxFixture()
        var input = f.input("python", ["-I", "-c", "pass"], cwd: f.workspace)
        input.environment["OPENCODE_CONFIG_CONTENT"] = "{}"
        let out = try await f.sandbox.command(input, harness: "python", workspace: f.workspace, readOnly: [], skills: nil)
        #expect(out.executable == "/usr/bin/sandbox-exec")
        #expect(out.arguments[0] == "-p" && out.arguments[1].contains("(deny default)"))
        let all = params(out)
        let writable = all.filter { $0.0.hasPrefix("W") }.map(\.1)
        let root = try canonicalPath(f.sandbox.root)
        #expect(Set(writable) == [f.workspace, joinPath(root, "profiles/python"), joinPath(root, "memory")])
        #expect(!out.arguments.contains { $0.contains(f.secret) })
        #expect(all.contains { $0.0.hasPrefix("R") && $0.1 == joinPath(root, "runtime") })
        #expect(Array(out.arguments.suffix(4)) == [f.sandbox.pythonPath, "-I", "-c", "pass"])
        let profile = joinPath(root, "profiles/python")
        #expect(out.environment["HOME"] == profile)
        #expect(out.environment["TMPDIR"] == "\(profile)/tmp")
        #expect(out.environment["CLAUDE_CODE_TMPDIR"] == "\(profile)/tmp")
        #expect(out.environment["PATH"]?.hasPrefix(joinPath(root, "runtime/venv/bin")) == true)
        #expect(out.environment["OPENCODE_CONFIG_CONTENT"] == "{}")
        #expect(out.environment["PYTHONNOUSERSITE"] == "1")
        #expect(out.environment["OPENAI_API_KEY"] == nil)
        #expect(out.currentDirectory == f.workspace)
        #expect(try FileManager.default.destinationOfSymbolicLink(atPath: joinPath(profile, ".local/share/vulcanus")) == joinPath(root, "memory"))
    }

    @Test func memoryLinkReplacesAnythingThatShadowsIt() throws {
        let base = try canonicalPath(try temporaryDirectory().path)
        let (profile, memory) = (joinPath(base, "profile"), joinPath(base, "memory"))
        try FileManager.default.createDirectory(atPath: joinPath(profile, ".local/share/vulcanus/nested"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(atPath: memory, withIntermediateDirectories: true)
        try linkMemory(profile: profile, memory: memory)
        let link = joinPath(profile, ".local/share/vulcanus")
        #expect(try FileManager.default.destinationOfSymbolicLink(atPath: link) == memory)
        try linkMemory(profile: profile, memory: memory)
        try FileManager.default.removeItem(atPath: link)
        try FileManager.default.createSymbolicLink(atPath: link, withDestinationPath: joinPath(base, "elsewhere"))
        try linkMemory(profile: profile, memory: memory)
        #expect(try FileManager.default.destinationOfSymbolicLink(atPath: link) == memory)
    }

    @Test func resolveNormalizesPathEntriesButKeepsTheProgramName() throws {
        let base = try canonicalPath(try temporaryDirectory().path)
        let fm = FileManager.default
        try fm.createDirectory(atPath: joinPath(base, "a"), withIntermediateDirectories: true)
        try fm.createDirectory(atPath: joinPath(base, "real"), withIntermediateDirectories: true)
        fm.createFile(atPath: joinPath(base, "real/tool-1.2"), contents: Data("x".utf8), attributes: [.posixPermissions: 0o755])
        try fm.createSymbolicLink(atPath: joinPath(base, "real/tool"), withDestinationPath: "tool-1.2")
        try fm.createSymbolicLink(atPath: joinPath(base, "alias"), withDestinationPath: joinPath(base, "real"))
        let found = try resolveProgram("tool", path: "\(base)/a/../alias")
        #expect(found == joinPath(base, "real/tool"))
        _ = try sandboxCanonical(found)
    }

    @Test func commandRejectsUnsafeRequests() async throws {
        let f = try SandboxFixture()
        let root = try canonicalPath(f.sandbox.root)
        func build(_ harness: String, workspace: String?, cwd: String? = nil, readOnly: [String] = []) async throws -> Command {
            try await f.sandbox.command(f.input(cwd: cwd), harness: harness, workspace: workspace, readOnly: readOnly, skills: nil)
        }
        _ = try await build("python", workspace: f.workspace)
        await #expect(throws: VulcanusError("Unknown sandbox profile: emacs")) { _ = try await build("emacs", workspace: f.workspace) }
        // A workspace may not cover the managed runtime or private state.
        await #expect(throws: VulcanusError.self) { _ = try await build("python", workspace: joinPath(root, "runtime")) }
        await #expect(throws: VulcanusError.self) { _ = try await build("python", workspace: root) }
        // The working directory must stay inside the workspace.
        await #expect(throws: VulcanusError("Working directory is outside the selected workspace: \(f.base)")) {
            _ = try await build("python", workspace: f.workspace, cwd: f.base)
        }
        // Commands must opt in to an explicit tool-discovery PATH.
        await #expect(throws: VulcanusError("Sandbox commands require an explicit tool-discovery PATH")) {
            _ = try await f.sandbox.command(Command("python", environment: [:]), harness: "python", workspace: f.workspace, readOnly: [], skills: nil)
        }
        // Read-only grants may not expose private state or writable profiles.
        await #expect(throws: VulcanusError.self) { _ = try await build("python", workspace: f.workspace, readOnly: [joinPath(root, "profiles")]) }
        await #expect(throws: VulcanusError.self) { _ = try await build("python", workspace: f.workspace, readOnly: [joinPath(root, "control")]) }
    }

    @Test func wrapRefusesUntilTheRuntimeIsReady() async throws {
        let f = try SandboxFixture()
        await #expect(throws: VulcanusError("Prepare the private Python runtime in Capability settings before starting an agent.")) {
            _ = try await f.sandbox.wrap(f.input(), harness: "python", workspace: nil, readOnly: [], skills: nil)
        }
        // A stale stamp (another interpreter) is not ready either.
        let runtime = joinPath(f.sandbox.root, "runtime")
        try Data(SeatbeltSandbox.lock.utf8).write(to: URL(filePath: joinPath(runtime, "requirements.lock")))
        try Data(SeatbeltSandbox.lock.utf8).write(to: URL(filePath: joinPath(runtime, "ready.lock")))
        await #expect(throws: VulcanusError.self) { _ = try await f.sandbox.wrap(f.input(), harness: "python", workspace: nil, readOnly: [], skills: nil) }
    }

    @Test func skillSnapshotsAreReadOnlyAndConfinedToTheSkillsFolder() async throws {
        let f = try SandboxFixture()
        let skills = joinPath(try canonicalPath(f.sandbox.root), "skills/snapshot")
        try FileManager.default.createDirectory(atPath: skills, withIntermediateDirectories: true)
        for harness in ["claude", "codex", "opencode"] {
            let command = try await f.sandbox.command(f.input(), harness: harness, workspace: f.workspace, readOnly: [], skills: skills)
            let all = params(command)
            #expect(all.contains { $0.0.hasPrefix("R") && $0.1 == skills }, "\(harness): snapshot must be readable")
            #expect(!all.contains { $0.0.hasPrefix("W") && $0.1 == skills }, "\(harness): snapshot must not be writable")
        }
        await #expect(throws: VulcanusError("Skill snapshots must be directories in the private sandbox skills folder")) {
            _ = try await f.sandbox.command(f.input(), harness: "claude", workspace: nil, readOnly: [], skills: f.workspace)
        }
    }

    @Test func helperIsTheSystemSandboxExec() throws {
        #expect(try SeatbeltSandbox.helper() == "/usr/bin/sandbox-exec")
    }

    @Test func listenerSnapshotReadsLoopbackAndWildcardTCPListeners() async throws {
        let netstat = """
            Active Internet connections (including servers)
            Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)
            tcp4       0      0  127.0.0.1.8000         *.*                    LISTEN
            tcp6       0      0  *.50901                *.*                    LISTEN
            tcp4       0      0  *.5000                 *.*                    LISTEN
            tcp6       0      0  ::1.6379               *.*                    LISTEN
            tcp4       0      0  192.168.1.5.9999       *.*                    LISTEN
            tcp4       0      0  127.0.0.1.49721        127.0.0.1.52000        ESTABLISHED
            udp4       0      0  *.5353                 *.*
            """
        #expect(listeningPorts(netstat) == [5000, 6379, 8000, 50901])
        let lsof = "p123\nf7\nn127.0.0.1:8000\nf8\nn*:5000\nf9\nn[::1]:6379\nf10\nn192.168.1.5:9999\nf11\nn127.0.0.1:49721->127.0.0.1:52000\n"
        #expect(lsofPorts(lsof) == [5000, 6379, 8000])
        #expect(listeningPorts("").isEmpty)
        #expect(try await Loopback.snapshot(harness: "claude", local: []) == nil)
        #expect(try await Loopback.snapshot(harness: "python", local: []) == nil)
        let opencode = try #require(try await Loopback.snapshot(harness: "opencode", local: []))
        #expect(opencode.denied.contains(openCodeServicePort))
    }

    @Test(arguments: [
        ("http://127.0.0.1:8000/v1", UInt16?(8000)), ("http://localhost:11434/v1", 11434), ("https://localhost/v1", 443),
        ("http://[::1]:1234/v1", 1234), ("http://localhost/v1", 80), ("https://api.openai.com/v1", nil),
        ("http://127.0.0.1.evil.example:8000/v1", nil), ("http://localhost@evil.example:80/", nil), ("http://192.168.1.5:8000/v1", nil),
        ("http://0.0.0.0:8000", nil), ("ftp://localhost:21", nil), ("not a url", nil),
    ])
    func onlyLoopbackProvidersQualify(url: String, port: UInt16?) {
        #expect(loopbackPort(url) == port)
    }

    @Test func onlyLocalProvidersAreImportedUnlessLoginsAreShared() {
        let host: JSONValue = [
            "provider": [
                "ollama": ["options": ["baseURL": "http://localhost:11434/v1"]],
                "openai": ["options": ["baseURL": "https://api.openai.com/v1", "apiKey": "secret"]],
            ],
            "providers": [
                "inkling": ["settings": ["baseURL": "http://127.0.0.1:8010/v1"]],
                "gateway": ["settings": ["baseURL": "https://llm.example.com/v1", "apiKey": "secret"]],
            ],
        ]
        let local = HostProviders(host: host, includeCloud: false)
        #expect(local.localPorts == [8010, 11434])
        #expect(local.config?["provider"].object?.keys.sorted() == ["ollama"])
        #expect(local.config?["providers"].object?.keys.sorted() == ["inkling"])
        // Shared logins bring cloud providers along, without opening any more loopback ports.
        let shared = HostProviders(host: host, includeCloud: true)
        #expect(shared.localPorts == [8010, 11434])
        #expect(shared.config?["provider"].object?.keys.sorted() == ["ollama", "openai"])
        #expect(shared.config?["providers"].object?.keys.sorted() == ["gateway", "inkling"])
        #expect(HostProviders(host: [:], includeCloud: true).config == nil)
    }

    @Test func linksPlantedInAProfileAreNotFollowed() throws {
        let host = try temporaryDirectory()
        let profile = try temporaryDirectory()
        let outside = try temporaryDirectory()
        try Data(#"{"claudeAiOauth":{"accessToken":"t"}}"#.utf8).write(to: host.appending(path: "login.json"))
        try FileManager.default.createDirectory(at: host.appending(path: ".codex"), withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: host.appending(path: ".codex/auth.json"))
        for name in [".codex", ".config", ".claude"] {
            try FileManager.default.createSymbolicLink(at: profile.appending(path: name), withDestinationURL: outside)
        }
        HostAuth.syncCodex(profile: profile.path, hostDirectory: host.path)
        HostAuth.syncClaude(profile: profile.path, hostDirectory: host.path) { Data(#"{"claudeAiOauth":{}}"#.utf8) }
        #expect(throws: VulcanusError.self) { try writeOpenCodeProviders(profile: profile.path, config: ["providers": [:]]) }
        #expect(try FileManager.default.contentsOfDirectory(atPath: outside.path).isEmpty)
        #expect(throws: Never.self) { try refuseLinkedPath(profile.path + "/tmp/new.json", below: profile.path) }
    }

    @Test func hostAuthSyncCopiesCodexAndClaudeFilesWithoutHostHistory() throws {
        let host = try temporaryDirectory()
        let profile = try temporaryDirectory()
        let hostCodex = host.appending(path: ".codex")
        let hostClaude = host.appending(path: ".claude")
        try FileManager.default.createDirectory(at: hostCodex, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: hostClaude, withIntermediateDirectories: true)
        try Data(#"{"tokens":{"access":"a"}}"#.utf8).write(to: hostCodex.appending(path: "auth.json"))
        try Data(#"{"claudeAiOauth":{"accessToken":"t"}}"#.utf8).write(to: hostClaude.appending(path: ".credentials.json"))
        try Data(#"{"oauthAccount":{"emailAddress":"a@b.c"},"projects":{"/secret":{}}}"#.utf8).write(to: host.appending(path: ".claude.json"))

        HostAuth.syncCodex(profile: profile.path, hostDirectory: host.path)
        HostAuth.syncClaude(profile: profile.path, hostDirectory: host.path, allowKeychain: false)

        let syncedCodex = try String(contentsOf: profile.appending(path: ".codex/auth.json"), encoding: .utf8)
        #expect(syncedCodex.contains("access"))
        let syncedCreds = try String(contentsOf: profile.appending(path: ".claude/.credentials.json"), encoding: .utf8)
        #expect(syncedCreds.contains("accessToken"))
        let syncedMeta = try JSONValue.parse(Data(contentsOf: profile.appending(path: ".claude/.claude.json")))
        #expect(syncedMeta["hasCompletedOnboarding"] == true)
        #expect(syncedMeta["oauthAccount"]["emailAddress"] == "a@b.c")
        #expect(!syncedMeta["projects"].exists)
    }

    @Test func hostAuthSyncRenewsAnExpiringClaudeLoginFromTheKeychain() throws {
        let host = try temporaryDirectory()
        let profile = try temporaryDirectory()
        let file = profile.appending(path: ".claude/.credentials.json")
        let now = Date(timeIntervalSince1970: 1_000_000)
        func login(_ token: String, expiresIn: Int) -> Data {
            Data(#"{"claudeAiOauth":{"accessToken":"\#(token)","expiresAt":\#((1_000_000 + expiresIn) * 1000)}}"#.utf8)
        }
        var reads = 0
        func sync(_ keychain: Data) {
            HostAuth.syncClaude(profile: profile.path, hostDirectory: host.path, now: now) {
                reads += 1
                return keychain
            }
        }
        func stored() throws -> String { try String(contentsOf: file, encoding: .utf8) }

        sync(login("first", expiresIn: 3600))
        #expect(try stored().contains("first"))
        // Still valid: the Keychain is left alone.
        sync(login("unused", expiresIn: 7200))
        #expect(reads == 1)
        #expect(try stored().contains("first"))
        // About to expire, and the host has renewed its login.
        try login("expiring", expiresIn: 60).write(to: file)
        sync(login("renewed", expiresIn: 3600))
        #expect(try stored().contains("renewed"))
        // An older host login never replaces the sandbox's own.
        try login("own", expiresIn: 60).write(to: file)
        sync(login("older", expiresIn: -60))
        #expect(try stored().contains("own"))
    }
}

/// Enforcement, not construction: real processes under the real kernel policy.
@Suite(.serialized) struct SandboxEnforcementTests {
    @Test func kernelEnforcesTheProfileOnARealProcess() async throws {
        let f = try SandboxFixture()
        let home = try #require(hostHome)
        let script = #"""
            set -u
            [ "$HOME" = "$1" ] || { echo "HOME=$HOME"; exit 10; }
            ls "$2" >/dev/null 2>&1 && { echo "host HOME readable"; exit 11; }
            cat "$3" >/dev/null 2>&1 && { echo "host secret readable"; exit 12; }
            echo ok > "$4/inside" || { echo "workspace not writable"; exit 13; }
            echo x > "$2/outside" 2>/dev/null && { echo "host HOME writable"; exit 14; }
            echo x > "$TMPDIR/t" || { echo "tmp not writable"; exit 15; }
            [ -z "${OPENAI_API_KEY:-}" ] || { echo "env leaked"; exit 16; }
            # The per-user temp dir is shared with the host (xcrun's tool cache lives there): never writable.
            echo x > "$5/xcrun_db" 2>/dev/null && { echo "host temp writable"; exit 17; }
            echo confined
            """#
        let hostTemp = try await capture(Command("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"]), timeout: 5).stdout
            .trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let profile = joinPath(try canonicalPath(f.sandbox.root), "profiles/python")
        let input = f.input("/bin/sh", ["-c", script, "sh", profile, home, f.secret, f.workspace, "/" + hostTemp], cwd: f.workspace)
        let command = try await f.sandbox.command(input, harness: "python", workspace: f.workspace, readOnly: [], skills: nil)
        let output = try await SeatbeltSandbox.run(command, timeout: 30)
        #expect(output.stdout.trimmingCharacters(in: .whitespacesAndNewlines) == "confined")
        #expect(try String(contentsOfFile: joinPath(f.workspace, "inside"), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines) == "ok")
        #expect(!FileManager.default.fileExists(atPath: joinPath(home, "outside")))
    }

    @Test func everydayShellCommandsWorkInside() async throws {
        let f = try SandboxFixture()
        try Data("alpha\nbeta\n".utf8).write(to: URL(filePath: joinPath(f.workspace, "notes.txt")))
        let script = "ls; cat notes.txt | grep beta | sed s/beta/gamma/; head -1 notes.txt; wc -l < notes.txt | tr -d ' '; mkdir out && cp notes.txt out/ && ls out"
        let command = try await f.sandbox.command(
            f.input("/bin/sh", ["-c", script], cwd: f.workspace), harness: "codex", workspace: f.workspace, readOnly: [], skills: nil)
        let output = try await SeatbeltSandbox.run(command, timeout: 30)
        #expect(output.stdout == "notes.txt\ngamma\nalpha\n2\nnotes.txt\n", "stderr=\(output.stderr)")
    }

    @Test func skillSnapshotsAreReadableButNotWritableInside() async throws {
        let f = try SandboxFixture()
        let source = URL(filePath: joinPath(f.base, "skill-sources"))
        let skill = source.appending(path: "report")
        try FileManager.default.createDirectory(at: skill, withIntermediateDirectories: true)
        try Data("---\nname: report\ndescription: Make a report.\n---\nBody\n".utf8).write(to: skill.appending(path: "SKILL.md"))
        let snapshot = try SkillCatalogStore(roots: [source]).snapshot(in: try f.sandbox.skillsDirectory(), settings: .default)
        let file = snapshot.directory.appending(path: "report/SKILL.md").path
        let script = #"cat "$1" | head -1; echo x > "$1" 2>/dev/null && echo writable || echo read-only"#
        let input = f.input("/bin/sh", ["-c", script, "sh", try canonicalPath(file)], cwd: f.workspace)
        let command = try await f.sandbox.command(input, harness: "claude", workspace: f.workspace, readOnly: [], skills: snapshot.directory.path)
        let output = try await SeatbeltSandbox.run(command, timeout: 30)
        #expect(output.stdout == "---\nread-only\n", "stdout=\(output.stdout) stderr=\(output.stderr)")
    }

    @Test func bridgeSocketRuleIsAcceptedByTheKernel() async throws {
        let socket = "/tmp/vulcanus-bridge-test.sock"
        let (text, params) = SeatbeltSandbox.render(read: [], write: [], loopback: nil, bridge: socket)
        #expect(text.contains(#"(remote unix-socket (path-literal (param "S")))"#))
        #expect(params.contains { $0 == ("S", socket) })
        var arguments = ["-p", text]
        for (key, value) in params { arguments += ["-D", "\(key)=\(value)"] }
        let result = try await capture(Command("/usr/bin/sandbox-exec", arguments + ["/usr/bin/true"]), timeout: 10)
        #expect(result.code == 0, "the kernel must accept the bridge profile: \(result.stderr)")
    }

    @Test func openCodeLoopbackRulesAreAcceptedByTheKernel() async throws {
        let (text, params) = SeatbeltSandbox.render(read: [], write: [], loopback: Loopback(denied: [5000, openCodeServicePort]), bridge: nil)
        var arguments = ["-p", text]
        for (key, value) in params { arguments += ["-D", "\(key)=\(value)"] }
        let result = try await capture(Command("/usr/bin/sandbox-exec", arguments + ["/usr/bin/true"]), timeout: 10)
        #expect(result.code == 0, "\(result.stderr)")
    }
}
