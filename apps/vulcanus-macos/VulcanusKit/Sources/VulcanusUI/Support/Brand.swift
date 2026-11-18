import AppKit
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
    /// Card surface (text, pages, empty states): a clean sheet lifted off the canvas.
    static let paper = dynamic((0.985, 0.982, 0.976), (0.176, 0.212, 0.255))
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

    /// Each kind of file has its own muted card tone, so a recording, a picture and a transcript
    /// read apart across the board before their names do.
    static func tone(_ kind: FileKind) -> Color {
        switch kind {
        case .folder: slate
        case .image: dynamic((0.898, 0.910, 0.878), (0.196, 0.247, 0.227))
        case .video: dynamic((0.886, 0.898, 0.914), (0.180, 0.227, 0.286))
        case .audio: dynamic((0.945, 0.902, 0.871), (0.271, 0.216, 0.200))
        case .pdf: dynamic((0.949, 0.929, 0.882), (0.259, 0.243, 0.204))
        case .text, .html: paper
        case .archive, .other: dynamic((0.925, 0.918, 0.906), (0.212, 0.227, 0.247))
        }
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
