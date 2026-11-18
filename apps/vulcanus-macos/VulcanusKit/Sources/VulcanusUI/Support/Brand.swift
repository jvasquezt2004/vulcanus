import AppKit
import SwiftUI

/// The Vulcanus look inside a native app ("The Pinned Desk", see DESIGN.md): cool slate, paper
/// and ink neutrals, one scarce ember signal, a Didone for rare display moments, torn paper and
/// the marble statue of Vulcan behind the board. Colors are the design's OKLCH tokens in sRGB.
enum Brand {
    private static func dynamic(_ light: (Double, Double, Double), _ dark: (Double, Double, Double)) -> Color {
        Color(
            nsColor: NSColor(name: nil) { appearance in
                let (r, g, b) = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
                return NSColor(srgbRed: r, green: g, blue: b, alpha: 1)
            })
    }

    /// Cards and clipping backing. Cool, never warm cream.
    static let paper = dynamic((0.955, 0.9696, 0.9828), (0.1601, 0.2149, 0.2722))
    /// The board's surface under the statue.
    static let desk = dynamic((0.9207, 0.945, 0.9668), (0.0604, 0.0983, 0.1411))
    static let ink = dynamic((0.0558, 0.0885, 0.1304), (0.9183, 0.9377, 0.9552))
    /// Structure: folder clippings and the folder tab.
    static let slate = dynamic((0.29, 0.4009, 0.5076), (0.215, 0.3121, 0.405))
    /// Title labels and primary structure.
    static let slateDeep = dynamic((0.1577, 0.2473, 0.3393), (0.1472, 0.2263, 0.3078))
    /// Near-white text on slate.
    static let onSlate = Color(.sRGB, red: 0.9721, green: 0.9819, blue: 0.9907)
    /// The single signal: something is new, something is running, and send. Nothing else.
    static let ember = dynamic((0.9329, 0.4786, 0.1196), (0.9642, 0.5472, 0.2123))
    static let onEmber = Color(.sRGB, red: 0.0558, green: 0.0885, blue: 0.1304)
    /// The app's control tint: deep slate, lifted in dark mode so selections stay legible.
    static let tint = dynamic((0.1577, 0.2473, 0.3393), (0.483, 0.6121, 0.7376))
    /// Text on a tint fill (the selected name's pill): near-white on the dark light-mode tint,
    /// deep ink on the pale dark-mode tint, so it holds 4.5:1 in both.
    static let onTint = dynamic((0.97, 0.98, 0.99), (0.06, 0.09, 0.14))

    /// Bodoni Moda (bundled, SIL Open Font License; optical size follows the point size): the
    /// wordmark, the board title and empty-state titles only. Never a button, label, badge or data.
    static func display(_ size: CGFloat) -> Font {
        registerFonts
        return .custom("Bodoni Moda", size: size).weight(.medium)
    }

    /// Registers the bundled display face once, for this process only.
    private static let registerFonts: Void = {
        if let url = Bundle.module.url(forResource: "BodoniModa", withExtension: "ttf") {
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
    }()

    /// A path as people read it: the home folder as `~`.
    static func displayPath(_ path: String) -> String {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        if path == home { return "~" }
        return path.hasPrefix(home + "/") ? "~" + path.dropFirst(home.count) : path
    }

    /// Anything a person might copy or compare: paths, sizes, versions, code.
    static func mono(_ size: CGFloat = 11.5) -> Font {
        .system(size: size, design: .monospaced)
    }

    /// The marble statue of Vulcan.
    static let statue: NSImage? = Bundle.module.url(forResource: "vulcanus-statue", withExtension: "webp").flatMap(NSImage.init(contentsOf:))

    /// Stable small hash of a name (FNV-1a over UTF-16, as `hashName` in the Tauri app), for a
    /// repeatable tilt and paper variant per file.
    static func hash(_ name: String) -> UInt32 {
        var h: UInt32 = 2_166_136_261
        for unit in name.utf16 { h = (h ^ UInt32(unit)) &* 16_777_619 }
        return h
    }
}

/// A rectangle with a torn paper edge: 14 wobbling steps per side inside a 1.6% inset. Six
/// deterministic variants (same generator and seeds as `paper.ts`), stretched to the frame.
struct TornPaper: Shape {
    var variant: Int

    private static let outlines: [[CGPoint]] = (0..<6).map { key in
        var state = UInt32(truncatingIfNeeded: key * 977 + 31)
        if state == 0 { state = 1 }
        func random() -> Double {
            state = state &* 1_664_525 &+ 1_013_904_223
            return Double(state) / 4_294_967_296
        }
        func wobble(_ amplitude: Double) -> Double { (random() - 0.5) * 2 * amplitude }
        let steps = 14
        let inset = 1.6
        let span = 100 - 2 * inset
        var points: [CGPoint] = []
        for i in 0...steps { points.append(CGPoint(x: inset + span * Double(i) / Double(steps) + wobble(0.7), y: inset + wobble(1.1))) }
        for i in 1...steps { points.append(CGPoint(x: 100 - inset + wobble(1.1), y: inset + span * Double(i) / Double(steps) + wobble(0.7))) }
        for i in 1...steps { points.append(CGPoint(x: 100 - inset - span * Double(i) / Double(steps) + wobble(0.7), y: 100 - inset + wobble(1.1))) }
        for i in 1..<steps { points.append(CGPoint(x: inset + wobble(1.1), y: 100 - inset - span * Double(i) / Double(steps) + wobble(0.7))) }
        return points
    }

    func path(in rect: CGRect) -> Path {
        let points = Self.outlines[((variant % 6) + 6) % 6]
        var path = Path()
        for (index, point) in points.enumerated() {
            let scaled = CGPoint(x: rect.minX + point.x / 100 * rect.width, y: rect.minY + point.y / 100 * rect.height)
            if index == 0 { path.move(to: scaled) } else { path.addLine(to: scaled) }
        }
        path.closeSubpath()
        return path
    }
}

extension View {
    /// Pins the content on torn paper that extends `bleed` points past it. The shadow follows
    /// the tear (two stacked shadows, as the design's drop-shadow filters).
    func paperBacking(_ color: Color = Brand.paper, variant: Int, bleed: CGFloat = 8) -> some View {
        background {
            TornPaper(variant: variant)
                .fill(color)
                .padding(-bleed)
                .shadow(color: Color(.sRGB, red: 0.03, green: 0.06, blue: 0.12, opacity: 0.28), radius: 1.5, y: 1)
                .shadow(color: Color(.sRGB, red: 0.03, green: 0.06, blue: 0.12, opacity: 0.16), radius: 10, y: 6)
                // Decoration only: the paper margin never catches clicks meant for a neighbor.
                .allowsHitTesting(false)
        }
    }
}

/// The statue behind the board: right-center, filling the area, 62% in light mode and dimmed
/// to 50% (darker, less saturated) in dark mode.
struct StatueBackground: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        ZStack {
            Brand.desk
            if let statue = Brand.statue {
                GeometryReader { proxy in
                    Image(nsImage: statue)
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                        .frame(width: proxy.size.width, height: proxy.size.height, alignment: .trailing)
                        .clipped()
                        .saturation(scheme == .dark ? 0.85 : 1)
                        .colorMultiply(scheme == .dark ? Color(white: 0.62) : .white)
                        .opacity(scheme == .dark ? 0.5 : 0.62)
                }
            }
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}

extension Text {
    /// Inline Markdown (code spans, emphasis), as the backend writes its messages.
    init(markdown: String) {
        self.init((try? AttributedString(markdown: markdown, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(markdown))
    }
}

/// An empty state in the brand voice: a Bodoni title over a quiet description.
struct BrandEmptyState<Actions: View>: View {
    let title: String
    var description: Text?
    @ViewBuilder var actions: Actions

    var body: some View {
        VStack(spacing: 10) {
            Text(title)
                .font(Brand.display(28))
                .multilineTextAlignment(.center)
            if let description {
                description
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 380)
            }
            actions
                .padding(.top, 10)
        }
        .padding(28)
    }
}

extension BrandEmptyState where Actions == EmptyView {
    init(title: String, description: Text? = nil) {
        self.init(title: title, description: description) { EmptyView() }
    }
}

/// Durations of the board's motion. Debug builds can slow every one of them down
/// (`VULCANUS_SLOW_MOTION=4`) to film or inspect a transition frame by frame.
enum Motion {
    #if DEBUG
        static let scale = Double(ProcessInfo.processInfo.environment["VULCANUS_SLOW_MOTION"] ?? "") ?? 1
    #else
        static let scale = 1.0
    #endif

    static func s(_ seconds: Double) -> Double { seconds * scale }

    #if DEBUG
        /// `VULCANUS_REDUCE_MOTION=1` acts as if Reduce Motion were on, to check that path.
        static let forceReduced = ProcessInfo.processInfo.environment["VULCANUS_REDUCE_MOTION"] == "1"
    #else
        static let forceReduced = false
    #endif

    /// The system's Reduce Motion setting (or the debug override).
    static func reduced(_ system: Bool) -> Bool { system || forceReduced }
}
