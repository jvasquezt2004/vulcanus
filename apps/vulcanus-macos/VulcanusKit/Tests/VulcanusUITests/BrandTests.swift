import SwiftUI
import Testing
@testable import VulcanusUI

@Suite struct BrandTests {
    /// Reference points from `paper.ts` run in Node: first, 31st and last point of variants 0, 3, 5.
    @Test(arguments: [
        (0, [1.2473, 0.6988], [84.1790, 97.6711], [2.0537, 8.7283]),
        (3, [1.4376, 2.5749], [84.6834, 98.8413], [2.5013, 7.8569]),
        (5, [1.0978, 0.8922], [85.0197, 98.1547], [1.3331, 8.2093]),
    ])
    func tornPaperMatchesTheTauriOutlines(variant: Int, first: [Double], middle: [Double], last: [Double]) {
        var points: [CGPoint] = []
        TornPaper(variant: variant).path(in: CGRect(x: 0, y: 0, width: 100, height: 100)).forEach { element in
            switch element {
            case .move(let point), .line(let point): points.append(point)
            default: break
            }
        }
        #expect(points.count == 56)
        for (point, expected) in [(points[0], first), (points[30], middle), (points[55], last)] {
            #expect(abs(point.x - expected[0]) < 0.0001 && abs(point.y - expected[1]) < 0.0001, "\(point) vs \(expected)")
        }
    }

    @Test func nameHashMatchesTheTauriApp() {
        #expect(Brand.hash("notes.md") == 4_128_222_293)
        #expect(Brand.hash("Ñandú 🦤.png") == 3_137_587_632)
    }

    @Test func statueShipsWithTheApp() {
        #expect(Brand.statue != nil)
    }
}
