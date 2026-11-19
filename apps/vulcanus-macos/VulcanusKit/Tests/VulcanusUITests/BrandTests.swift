import SwiftUI
import Testing
@testable import VulcanusUI

@Suite struct BrandTests {
    @Test func siblingFoldersNeverShareAColourWhileThereAreColoursLeft() {
        let names = ["recordings", "transcripts", "scans", "exports", "drafts", "archive", "json_data"]
        let tones = Brand.folderTones(for: names)
        #expect(Set(tones.values).count == names.count)
        // Stable: the same siblings always get the same colours.
        #expect(Brand.folderTones(for: names.reversed()) == tones)
        // Beyond seven folders colours repeat, but every folder still gets one.
        #expect(Brand.folderTones(for: names + ["more", "extra"]).count == 9)
    }

    @Test func nameHashMatchesTheTauriApp() {
        #expect(Brand.hash("notes.md") == 4_128_222_293)
        #expect(Brand.hash("Ñandú 🦤.png") == 3_137_587_632)
    }

    @Test func bothStudioPhotographsAndTheDisplayFaceShipWithTheApp() {
        #expect(Brand.statue != nil && Brand.statueDark != nil)
        #expect(Brand.displayFontURL != nil)
    }
}
