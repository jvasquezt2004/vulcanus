import Testing
@testable import VulcanusCore

@Test func unknownArgumentsStartTheApp() {
    #expect(Subcommands.run(["Vulcanus"]) == nil)
    #expect(Subcommands.run(["Vulcanus", "-NSDocumentRevisionsDebugMode", "YES"]) == nil)
}
