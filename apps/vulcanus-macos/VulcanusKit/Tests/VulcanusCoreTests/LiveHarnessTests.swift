import Foundation
import Testing
@testable import VulcanusCore

/// Talks to the CLIs installed on this machine (unconfined, no turns). Run with `VULCANUS_LIVE=1 swift test`.
@Suite(.enabled(if: ProcessInfo.processInfo.environment["VULCANUS_LIVE"] == "1"))
struct LiveHarnessTests {
    @Test func installedHarnessesReportTheirModels() async throws {
        let data = try temporaryDirectory()
        let settings = SettingsStore(dataDirectory: data)
        try settings.save(["cwd": .string(try temporaryDirectory().path)])
        let manager = HarnessManager(
            store: try ChatStore(url: nil), settings: settings, paths: AppPaths(data: data, resources: data),
            environment: ShellEnvironment(resources: nil), sandbox: UnconfinedSandbox(data: data), skills: NoSkills(), supervisor: nil)
        defer { manager.dispose() }
        for info in await manager.listHarnesses() {
            print("LIVE \(info.id.rawValue): installed=\(info.installed) version=\(info.version ?? "-") error=\(info.error ?? "-")")
            guard info.installed else { continue }
            do {
                let catalog = try await manager.listModels(info.id)
                print("LIVE \(info.id.rawValue) models: \(catalog.models.prefix(6).map { "\($0.id)[\($0.efforts.map(\.id).joined(separator: ","))]" })")
                #expect(!catalog.models.isEmpty)
            } catch {
                print("LIVE \(info.id.rawValue) models failed: \(error.userMessage)")
            }
        }
        print("LIVE mcp: \(try await manager.mcpStatus())")
        print("LIVE capabilities: \(try await manager.listCapabilities().map { "\($0.id) available=\($0.available) \($0.reason ?? "")" })")
    }
}
