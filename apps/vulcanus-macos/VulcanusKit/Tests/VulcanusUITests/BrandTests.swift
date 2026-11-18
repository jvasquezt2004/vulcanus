import SwiftUI
import Testing
@testable import VulcanusUI

@Suite struct BrandTests {
    @Test func nameHashMatchesTheTauriApp() {
        #expect(Brand.hash("notes.md") == 4_128_222_293)
        #expect(Brand.hash("Ñandú 🦤.png") == 3_137_587_632)
    }

    @Test func bothStudioPhotographsAndTheDisplayFaceShipWithTheApp() {
        #expect(Brand.statue != nil && Brand.statueDark != nil)
        #expect(Brand.displayFontURL != nil)
    }
}
