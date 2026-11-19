import AppKit
import CoreImage
import SwiftUI
import VulcanusCore

/// The Vulcanus look inside a native app ("Studio Sweep", see DESIGN.md): Vulcan photographed
/// on a seamless studio backdrop, a canvas of the backdrop's own colour, soft rounded cards tinted
/// by kind, near-black ink, Funnel Display for display moments, and the ember forge light as the
/// one signal (running, new, send).
enum Brand {
    private static func dynamic(_ light: (Double, Double, Double), _ dark: (Double, Double, Double)) -> Color {
        Color(
            nsColor: NSColor(name: nil) { appearance in
                let (r, g, b) = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
                return NSColor(srgbRed: r, green: g, blue: b, alpha: 1)
            })
    }

    /// The canvas: the studio backdrop's own colour (sampled from the photographs), so the board
    /// runs seamlessly into the photo.
    static let desk = dynamic((0.812, 0.780, 0.757), (0.122, 0.161, 0.200))
    /// Card surface (files, message bubbles, empty states): a warm ivory sheet, the backdrop's own
    /// family made lighter, so files sit calmly on the canvas.
    static let paper = dynamic((0.988, 0.978, 0.962), (0.184, 0.212, 0.247))
    static let ink = dynamic((0.071, 0.078, 0.094), (0.937, 0.937, 0.929))
    /// Structure: folder cards.
    static let slate = dynamic((0.306, 0.376, 0.451), (0.247, 0.310, 0.376))
    /// Pills on slate and primary structure.
    static let slateDeep = dynamic((0.165, 0.212, 0.267), (0.153, 0.196, 0.247))
    /// Near-white text on slate.
    static let onSlate = Color(.sRGB, red: 0.972, green: 0.974, blue: 0.978)
    /// The forge light, the single signal: something is running, something is new, and send.
    static let ember = dynamic((0.925, 0.478, 0.180), (0.965, 0.565, 0.282))
    static let onEmber = Color(.sRGB, red: 0.071, green: 0.078, blue: 0.094)
    /// The app's control tint: deep slate, lifted in dark mode so selections stay legible.
    static let tint = dynamic((0.165, 0.247, 0.341), (0.518, 0.635, 0.749))
    /// Text on a tint fill (the selected name's pill): near-white on the dark light-mode tint,
    /// deep ink on the pale dark-mode tint, so it holds 4.5:1 in both.
    static let onTint = dynamic((0.97, 0.98, 0.99), (0.06, 0.09, 0.14))

    /// Folders are the board's colour: each takes one of seven deep, muted cloth tones (chosen by
    /// its name, so a folder always keeps its colour), standing out against the pale backdrop the
    /// way the files' ivory sits with it. No orange: that is the forge light's.
    static let folderTones: [Color] = [
        dynamic((0.122, 0.322, 0.353), (0.169, 0.424, 0.463)),  // deep teal
        dynamic((0.145, 0.196, 0.290), (0.227, 0.302, 0.439)),  // ink navy
        dynamic((0.282, 0.322, 0.200), (0.384, 0.431, 0.271)),  // moss
        dynamic((0.365, 0.208, 0.267), (0.478, 0.290, 0.369)),  // plum
        dynamic((0.231, 0.322, 0.427), (0.318, 0.431, 0.561)),  // slate blue
        dynamic((0.165, 0.290, 0.243), (0.235, 0.408, 0.341)),  // forest
        dynamic((0.353, 0.255, 0.192), (0.478, 0.349, 0.263)),  // umber
    ]

    /// The colour a folder prefers, from its name.
    static func folderToneIndex(_ name: String) -> Int {
        Int((hash(name) >> 11) % UInt32(folderTones.count))
    }

    static func folderTone(_ name: String) -> Color { folderTones[folderToneIndex(name)] }

    /// Colours for the folders on one board: each takes the colour its name prefers unless a
    /// sibling (earlier by name) already has it, then the next free one, so neighbours always
    /// differ while a folder keeps its colour as long as its siblings do.
    static func folderTones(for names: [String]) -> [String: Int] {
        var taken = Set<Int>()
        var assigned: [String: Int] = [:]
        for name in names.sorted(by: { $0.localizedStandardCompare($1) == .orderedAscending }) {
            var index = folderToneIndex(name)
            if taken.count < folderTones.count {
                while taken.contains(index) { index = (index + 1) % folderTones.count }
            }
            taken.insert(index)
            assigned[name] = index
        }
        return assigned
    }

    /// Funnel Display (bundled, SIL Open Font License): the wordmark, the board title and
    /// empty-state titles. Never a button, label, badge or data.
    static func display(_ size: CGFloat, weight: Font.Weight = .semibold) -> Font {
        registerFonts
        return .custom("Funnel Display", size: size).weight(weight)
    }

    /// The bundled display face's file.
    static let displayFontURL = Bundle.module.url(forResource: "FunnelDisplay", withExtension: "ttf")

    /// Registers the bundled display face once, for this process only.
    private static let registerFonts: Void = {
        if let url = Bundle.module.url(forResource: "FunnelDisplay", withExtension: "ttf") {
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

    /// Vulcan on the studio backdrop, one photograph per appearance.
    static let statue: NSImage? = Bundle.module.url(forResource: "statue-light", withExtension: "jpg").flatMap(NSImage.init(contentsOf:))
    static let statueDark: NSImage? = Bundle.module.url(forResource: "statue-dark", withExtension: "jpg").flatMap(NSImage.init(contentsOf:))
    /// The same photographs blurred far past recognition: the studio's light across the canvas.
    static let statueGlow: NSImage? = statue.flatMap { blurred($0) }
    static let statueGlowDark: NSImage? = statueDark.flatMap { blurred($0) }

    /// A small, heavily blurred copy (made once; the blur is baked in, not drawn every frame).
    private static func blurred(_ image: NSImage) -> NSImage? {
        guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
        let small = CIImage(cgImage: cg).transformed(by: CGAffineTransform(scaleX: 0.25, y: 0.25))
        let extent = small.extent
        guard let filter = CIFilter(name: "CIGaussianBlur") else { return nil }
        filter.setValue(small.clampedToExtent(), forKey: kCIInputImageKey)
        filter.setValue(22, forKey: kCIInputRadiusKey)
        guard let output = filter.outputImage?.cropped(to: extent),
            let result = CIContext().createCGImage(output, from: extent)
        else { return nil }
        return NSImage(cgImage: result, size: extent.size)
    }

    /// Stable small hash of a name (FNV-1a over UTF-16, as `hashName` in the Tauri app), for a
    /// repeatable tilt per file.
    static func hash(_ name: String) -> UInt32 {
        var h: UInt32 = 2_166_136_261
        for unit in name.utf16 { h = (h ^ UInt32(unit)) &* 16_777_619 }
        return h
    }
}

extension View {
    /// Sets the content on a soft rounded card that extends `bleed` points past it, lifted off the
    /// canvas by a close contact shadow and a wide, faint one.
    func cardBacking(_ color: Color = Brand.paper, radius: CGFloat = 18, bleed: CGFloat = 0) -> some View {
        background {
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .fill(color)
                .padding(-bleed)
                .shadow(color: Brand.shadow.opacity(0.10), radius: 1.5, y: 1)
                .shadow(color: Brand.shadow.opacity(0.12), radius: 16, y: 8)
                // Decoration only: the card's margin never catches clicks meant for a neighbor.
                .allowsHitTesting(false)
        }
    }
}

extension Brand {
    /// The one tint every piece of glass on a file card wears (its edge, caption bars, kind pills,
    /// play discs), strong enough that what is behind never changes its colour and text stays crisp.
    static let glassVeil = paper.opacity(0.8)

    /// The colour shadows are cast in (a deep ink, never pure black).
    static let shadow = Color(.sRGB, red: 0.03, green: 0.05, blue: 0.09)
}

/// The studio photograph behind the board: the canvas colour everywhere, Vulcan anchored to the
/// right edge at full strength (the photo is the brand; the cards sit on its empty backdrop).
struct StatueBackground: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        ZStack {
            Brand.desk
            // The studio's light: the photograph enlarged and blurred far past recognition, laid
            // softly across the whole canvas. It reads as gentle pools of light and shade (the
            // forge's warmth in dark mode) and gives the cards' glass something to bend.
            if let glow = scheme == .dark ? Brand.statueGlowDark : Brand.statueGlow {
                GeometryReader { proxy in
                    Image(nsImage: glow)
                        .resizable()
                        .interpolation(.high)
                        .aspectRatio(contentMode: .fill)
                        .frame(width: proxy.size.width * 1.5, height: proxy.size.height * 1.2)
                        // Fade out before the enlarged image ends, so the light has no edge.
                        .mask {
                            LinearGradient(stops: [.init(color: .black, location: 0.45), .init(color: .clear, location: 0.98)], startPoint: .leading, endPoint: .trailing)
                        }
                        .offset(x: -proxy.size.width * 0.82, y: -proxy.size.height * 0.05)
                        .opacity(scheme == .dark ? 0.7 : 0.6)
                        .frame(width: proxy.size.width, height: proxy.size.height, alignment: .topLeading)
                        .clipped()
                }
            }
            if let statue = (scheme == .dark ? Brand.statueDark : Brand.statue) ?? Brand.statueDark {
                GeometryReader { proxy in
                    // Vulcan keeps to the right third of the panel: the photo is sized so its
                    // statue (the right ~45% of the frame) lands there, and the plain studio
                    // backdrop fades into the canvas on every open edge, so there is no seam.
                    let width = max(proxy.size.width * 0.78, proxy.size.height * 0.9)
                    let height = width / max(statue.size.width / max(statue.size.height, 1), 0.1)
                    Image(nsImage: statue)
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                        .frame(width: width, height: height)
                        .mask {
                            LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.4)], startPoint: .leading, endPoint: .trailing)
                                .mask {
                                    LinearGradient(
                                        stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.14), .init(color: .black, location: 0.86), .init(color: .clear, location: 1)],
                                        startPoint: .top, endPoint: .bottom)
                                }
                        }
                        .frame(width: proxy.size.width, height: proxy.size.height, alignment: .trailing)
                        .clipped()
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

/// An empty state in the brand voice: a Funnel Display title over a quiet description.
struct BrandEmptyState<Actions: View>: View {
    let title: String
    var description: Text?
    @ViewBuilder var actions: Actions

    var body: some View {
        VStack(spacing: 10) {
            Text(title)
                .font(Brand.display(30))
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
