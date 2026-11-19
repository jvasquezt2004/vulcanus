import AVFoundation
import PDFKit
import QuickLookThumbnailing
import SwiftUI
import VulcanusCore

/// One file or folder on the board as a softly rounded card, tinted by its kind, with a glass rim.
struct ClippingView: View {
    @Environment(\.boardDensity) private var density
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    private var reduceMotion: Bool { Motion.reduced(systemReduceMotion) }
    let entry: DirEntry
    let workspace: Workspace
    var fresh = false
    var selected = false
    var cut = false
    var dropActive = false
    /// Still being written: the ink is drying and the NEW stamp waits until it settles.
    var writing = false
    /// Changes each time the folder takes in new files; the card bumps once.
    var bump = 0
    /// For folders: its colour among its siblings (see `Brand.folderTones(for:)`).
    var toneIndex: Int?
    /// Being carried by a drag (or parked where it was dropped).
    var drag: Carry?

    struct Carry: Equatable {
        var offset: CGSize
        var lifted: Bool
        var velocity: CGFloat
    }

    @State private var hovering = false
    @State private var landed = false
    /// For folders: the newest entries inside, peeking out of the top.
    @State private var newest: [DirEntry] = []

    private var isFolder: Bool { entry.kind == .folder }
    private var tilt: Double { BoardLayout.tilt(entry.name) }

    /// Corner radius of the card at this size.
    private var radius: CGFloat { density == .large ? 20 : density == .medium ? 16 : 13 }

    var body: some View {
        card
            .overlay(alignment: .topLeading) { stamp }
            .animation(reduceMotion ? .easeOut(duration: 0.2) : .timingCurve(0.16, 1, 0.3, 1, duration: Motion.s(0.35)), value: writing)
            .modifier(Handling(tilt: tilt, hovering: hovering, dropActive: dropActive, fresh: fresh, landed: landed, cut: cut))
            .modifier(Bump(trigger: bump, enabled: !reduceMotion))
            .modifier(Carried(carry: drag, reduceMotion: reduceMotion))
            // The card's resting frame is the target: hover and clicks start at its edge, not at the
            // margin, shadow or stamp, and the lifted card never slides out from under the pointer.
            .contentShape(Rectangle())
            .onHover { hovering = $0 }
            .padding(.leading, BoardLayout.nudge(entry.name))
            .zIndex(hovering ? 2 : 0)
            .animation(reduceMotion ? nil : .timingCurve(0.16, 1, 0.3, 1, duration: Motion.s(0.18)), value: hovering)
            .animation(reduceMotion ? nil : .timingCurve(0.16, 1, 0.3, 1, duration: Motion.s(0.18)), value: dropActive)
            .onAppear {
                guard fresh, !landed else { return }
                if reduceMotion {
                    landed = true
                } else {
                    withAnimation(.timingCurve(0.16, 1, 0.3, 1, duration: Motion.s(0.5))) { landed = true }
                }
            }
            .help(entry.name)
            .accessibilityElement(children: .combine)
            .accessibilityLabel(isFolder ? "Folder \(entry.name)" : entry.name)
            .accessibilityValue(accessibilityValue)
            .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    private var accessibilityValue: String {
        if writing { return "being written" }
        var value = Format.meta(entry) + (fresh ? ", new" : "")
        if isFolder && !newest.isEmpty { value += ", newest: " + newest.map(\.name).joined(separator: ", ") }
        return value
    }

    @ViewBuilder private var stamp: some View {
        if fresh && !writing {
            NewStamp().offset(x: -6, y: -9).allowsHitTesting(false)
                .transition(reduceMotion ? .opacity : .scale(scale: 1.6).combined(with: .opacity))
        }
    }

    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: radius, style: .continuous) }

    @ViewBuilder private var face: some View {
        if !isFolder && FileFace.handles(entry.kind) {
            FileFace(entry: entry, workspace: workspace, writing: writing, selected: selected, settleCount: !reduceMotion, radius: radius)
        } else {
            VStack(alignment: .leading, spacing: density == .small ? 6 : 8) {
                ClippingBody(entry: entry, workspace: workspace)
                Caption(entry: entry, workspace: workspace, writing: writing, settleCount: !reduceMotion, selected: selected)
            }
            // Inside the glass rim.
            .padding(.horizontal, density.padding + 2)
            .padding(.top, isFolder ? density.padding + 8 : density.padding + 2)
            .padding(.bottom, density.padding + 2)
        }
    }

    private var card: some View {
        face
        .frame(width: BoardLayout.width(entry.kind, density), alignment: .leading)
        .foregroundStyle(isFolder ? Brand.onSlate : Brand.ink)
        .overlay {
            // Selection rings the card (and tilts with it); ember stays reserved for the forge light.
            if selected || dropActive {
                RoundedRectangle(cornerRadius: radius + 4, style: .continuous)
                    .strokeBorder(Brand.tint, style: StrokeStyle(lineWidth: 2.5, dash: dropActive && !selected ? [6, 4] : []))
                    .padding(-4)
                    .allowsHitTesting(false)
            }
        }
        // Folders in their own deep tinted glass; files in warm ivory frosted glass.
        .tintedGlassCard(
            isFolder ? toneIndex.map { Brand.folderTones[$0] } ?? Brand.folderTone(entry.name) : Brand.paper, strength: isFolder ? 0.62 : 0.8,
            radius: radius)
        .background {
            // A tint wash around the card, so a selection reads at a glance across the board.
            if selected {
                RoundedRectangle(cornerRadius: radius + 6, style: .continuous)
                    .fill(Brand.tint.opacity(0.2))
                    .padding(-7)
                    .allowsHitTesting(false)
            }
        }
        .background { ForgeGlow(writing: writing, fresh: fresh, radius: radius) }
        .background(alignment: .topLeading) {
            if isFolder {
                FolderPeek(folder: entry, workspace: workspace, hovering: hovering, dropActive: dropActive, newest: $newest)
            }
        }
        .background {
            // A deeper, softer shadow as the pointer lifts the card.
            shape
                .fill(Brand.shadow.opacity(0.22))
                .padding(EdgeInsets(top: 10, leading: 2, bottom: -10, trailing: 2))
                .blur(radius: 16)
                .opacity(hovering ? 1 : 0)
                .allowsHitTesting(false)
        }
    }
}

/// The forge light: a file the agent is writing glows warm from beneath like metal just out of
/// the fire, then holds a low glow while it is new (until the person opens it).
struct ForgeGlow: View {
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    private var reduceMotion: Bool { Motion.reduced(systemReduceMotion) }
    let writing: Bool
    let fresh: Bool
    let radius: CGFloat
    @State private var breathe = false

    var body: some View {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
            .fill(Brand.ember)
            .padding(EdgeInsets(top: 6, leading: 0, bottom: -6, trailing: 0))
            .blur(radius: writing ? 18 : 14)
            .opacity(writing ? (breathe && !reduceMotion ? 0.85 : 0.55) : fresh ? 0.32 : 0)
            .animation(.easeOut(duration: Motion.s(0.6)), value: writing)
            .animation(.easeOut(duration: Motion.s(0.6)), value: fresh)
            .onChange(of: writing, initial: true) { _, writing in
                guard writing, !reduceMotion else {
                    breathe = false
                    return
                }
                withAnimation(.easeInOut(duration: Motion.s(1.1)).repeatForever(autoreverses: true)) { breathe = true }
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

/// Hover lift, drop-target emphasis, the cut state and the landing of a new file. Purely visual:
/// none of it moves the card's hit area.
private struct Handling: ViewModifier {
    let tilt: Double
    let hovering: Bool
    let dropActive: Bool
    let fresh: Bool
    let landed: Bool
    let cut: Bool

    func body(content: Content) -> some View {
        content
            .opacity(cut ? 0.5 : 1)
            .rotationEffect(.degrees(dropActive ? 0 : hovering ? tilt * 0.3 : tilt))
            .scaleEffect(dropActive ? 1.05 : hovering ? 1.014 : 1)
            .offset(y: hovering || dropActive ? -5 : 0)
            // The drop: new files fall onto the board from just above.
            .opacity(fresh && !landed ? 0 : 1)
            .offset(y: fresh && !landed ? -22 : 0)
            .scaleEffect(fresh && !landed ? 1.07 : 1)
    }
}

/// A card in the hand: lifted a little, with a deeper shadow, swaying with the drag's speed and
/// straightening as it slows; it follows the pointer exactly (no lag), only the sway is eased.
private struct Carried: ViewModifier {
    let carry: ClippingView.Carry?
    let reduceMotion: Bool

    func body(content: Content) -> some View {
        let lifted = carry?.lifted == true
        let sway = reduceMotion ? 0 : min(max((carry?.velocity ?? 0) / 260, -5), 5)
        content
            .scaleEffect(lifted ? 1.045 : 1)
            .rotationEffect(.degrees(lifted ? sway : 0))
            .shadow(color: Brand.shadow.opacity(lifted ? 0.28 : 0), radius: lifted ? 22 : 0, y: lifted ? 16 : 0)
            .animation(reduceMotion ? nil : .spring(duration: 0.3, bounce: 0.35), value: lifted)
            .animation(reduceMotion ? nil : .interactiveSpring(duration: 0.25), value: sway)
            .offset(carry?.offset ?? .zero)
    }
}

/// A folder taking in new files: a short squash once the incoming cards have arrived.
private struct Bump: ViewModifier {
    let trigger: Int
    let enabled: Bool

    func body(content: Content) -> some View {
        content.keyframeAnimator(initialValue: CGFloat(1), trigger: trigger) { view, scale in
            view.scaleEffect(enabled ? scale : 1)
        } keyframes: { _ in
            CubicKeyframe(1.0, duration: Motion.s(0.3))
            CubicKeyframe(1.07, duration: Motion.s(0.12))
            SpringKeyframe(1.0, duration: Motion.s(0.35), spring: .bouncy)
        }
    }
}

/// The file's kind as a small pill on the card's corner: its extension in mono capitals, so a
/// recording, a transcript and a report read apart before their names do.
struct KindTab: View {
    let entry: DirEntry
    /// On a picture: a glass pill.
    var glass = false

    private var label: String {
        if !entry.ext.isEmpty { return String(entry.ext.uppercased().prefix(5)) }
        return entry.kind == .archive ? "ZIP" : "FILE"
    }

    var body: some View {
        Text(label)
            .font(.system(size: 9.5, weight: .medium, design: .monospaced))
            .tracking(0.9)
            .foregroundStyle(Brand.ink.opacity(0.8))
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .modifier(KindPillBackground(glass: glass))
            .accessibilityHidden(true)
    }
}

private struct KindPillBackground: ViewModifier {
    let glass: Bool

    func body(content: Content) -> some View {
        if glass {
            content.glassBar(in: Capsule(), tint: Brand.glassVeil)
        } else {
            content.background(Brand.paper.opacity(0.88), in: Capsule())
                .overlay(Capsule().strokeBorder(Brand.ink.opacity(0.1), lineWidth: 0.5))
        }
    }
}

/// Durations of recordings and page counts of PDFs, read once per file version.
@MainActor
final class MediaFacts {
    static let shared = MediaFacts()

    struct Facts: Sendable, Equatable {
        var duration: Double?
        var pages: Int?
    }

    private var known: [String: Facts] = [:]

    func facts(for entry: DirEntry, in workspace: Workspace) async -> Facts? {
        let key = "\(entry.path):\(entry.mtimeMs)"
        if let cached = known[key] { return cached }
        guard let url = try? workspace.fileURL(entry.path) else { return nil }
        let kind = entry.kind
        let facts = await Task.detached { () -> Facts in
            switch kind {
            case .pdf: return Facts(pages: PDFDocument(url: url)?.pageCount)
            case .audio, .video:
                let seconds = try? await AVURLAsset(url: url).load(.duration).seconds
                return Facts(duration: seconds.flatMap { $0.isFinite && $0 > 0 ? $0 : nil })
            default: return Facts()
            }
        }.value
        known[key] = facts
        return facts
    }
}

/// The NEW stamp: an ember pill in mono capitals, the board's one loud mark.
struct NewStamp: View {
    var body: some View {
        Text("NEW")
            .font(.system(size: 10.5, weight: .bold, design: .monospaced))
            .tracking(1)
            .foregroundStyle(Brand.onEmber)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Brand.ember, in: Capsule())
            .rotationEffect(.degrees(-4))
            .shadow(color: Brand.shadow.opacity(0.2), radius: 3, y: 2)
            .accessibilityHidden(true)
    }
}

struct Caption: View {
    @Environment(\.boardDensity) private var density
    let entry: DirEntry
    let workspace: Workspace
    var writing = false
    /// A folder's count waits for the files flying into it to arrive (with its bump).
    var settleCount = false
    /// Selected: the name sits on a tint pill, as in Finder.
    var selected = false
    /// The kind pill beside the name (faces that show it elsewhere turn it off).
    var showsKind = true
    @State private var shownChildren: Int?

    private var shown: DirEntry {
        var entry = entry
        if let shownChildren { entry.children = shownChildren }
        return entry
    }

    @State private var facts: MediaFacts.Facts?

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            // Two lines before anything is cut, and then from the middle, so the end of the name
            // (a number, a date, the extension) stays readable.
            HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(entry.name)
                .font(.system(size: density == .large ? 13 : density == .medium ? 12.5 : 11.5, weight: .semibold))
                .lineLimit(2)
                .truncationMode(.middle)
                .fixedSize(horizontal: false, vertical: true)
                .foregroundStyle(selected ? (entry.kind == .folder ? Brand.onSlate : Brand.onTint) : (entry.kind == .folder ? Brand.onSlate : Brand.ink))
                .padding(.horizontal, selected ? 5 : 0)
                .padding(.vertical, selected ? 1 : 0)
                .background {
                    if selected {
                        RoundedRectangle(cornerRadius: 5).fill(entry.kind == .folder ? Brand.slateDeep : Brand.tint)
                    }
                }
                .padding(.horizontal, selected ? -5 : 0)
                Spacer(minLength: 0)
                if showsKind && entry.kind != .folder && density != .small { KindTab(entry: entry) }
            }
            Group {
                if density == .small && !writing && entry.kind != .folder {
                    // Small tiles are a thumbnail and a name, as in Finder's icon view.
                    EmptyView()
                } else if writing {
                    HStack(spacing: 6) {
                        WorkingDot()
                        Text("writing…")
                    }
                } else {
                    // Size · what matters for the kind · age; the least useful part goes first
                    // when the card is narrow.
                    ViewThatFits(in: .horizontal) {
                        ForEach(Format.metaVariants(shown, facts: facts), id: \.self) { line in
                            Text(line).fixedSize()
                        }
                    }
                    .contentTransition(.numericText())
                }
            }
            .task(id: "\(entry.path):\(entry.mtimeMs)") {
                guard !writing, entry.kind == .audio || entry.kind == .video || entry.kind == .pdf else { return }
                facts = await MediaFacts.shared.facts(for: entry, in: workspace)
            }
            .onChange(of: entry.children) { old, new in
                guard settleCount, let old, let new, new > old else { return }
                shownChildren = old
                Task {
                    try? await Task.sleep(for: .seconds(Motion.s(0.3)))
                    withAnimation(.snappy) { shownChildren = nil }
                }
            }
            .font(Brand.mono(density == .large ? 12 : 11))
            .lineLimit(1)
            .opacity(entry.kind == .folder ? 0.95 : 0.65)
        }
    }
}

/// The part of a clipping that shows what the file is.
struct ClippingBody: View {
    @Environment(\.boardDensity) private var density
    let entry: DirEntry
    let workspace: Workspace

    var body: some View {
        switch entry.kind {
        case .folder:
            Image(systemName: "folder")
                .font(.system(size: density == .large ? 30 : density == .medium ? 26 : 22, weight: .light))
                .opacity(0.9)
                .frame(height: density == .large ? 48 : density == .medium ? 40 : 30, alignment: .leading)
        case .image, .video, .pdf:
            QuickLookThumbnail(entry: entry, workspace: workspace)
        case .audio:
            AudioStrip(entry: entry, workspace: workspace)
        case .text:
            TextExcerpt(entry: entry, workspace: workspace)
        case .html:
            HtmlPreview(entry: entry, workspace: workspace)
        case .archive, .other:
            Label {
                Text(entry.ext.isEmpty ? (entry.kind == .archive ? "archive" : "file") : ".\(entry.ext)").font(Brand.mono(12))
            } icon: {
                Image(systemName: entry.kind == .archive ? "archivebox" : "doc").font(.system(size: 20, weight: .light))
            }
            .foregroundStyle(.secondary)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: density == .small ? 44 : 64, alignment: .leading)
            .background(Brand.ink.opacity(0.05), in: RoundedRectangle(cornerRadius: density == .small ? 7 : 10, style: .continuous))
        }
    }
}

/// A web page from the folder as a picture inside its card (laid out at 720 CSS pixels, taken
/// again whenever the file changes). The card selects, drags and opens like any other; opening it
/// shows the full interactive page in the viewer.
struct HtmlPreview: View {
    @Environment(\.boardDensity) private var density
    let entry: DirEntry
    let workspace: Workspace
    @State private var image: NSImage?

    var body: some View {
        let width = BoardLayout.width(.html, density) - 2 * density.padding
        ZStack {
            Color.white
            if let image {
                Image(nsImage: image).resizable().aspectRatio(contentMode: .fill)
                    .frame(width: width, height: (width * 0.68).rounded(), alignment: .top)
                    .transition(.opacity)
            }
        }
        .frame(width: width, height: (width * 0.68).rounded())
        .clipShape(RoundedRectangle(cornerRadius: density == .small ? 7 : 11, style: .continuous))
        .task(id: "\(entry.path):\(entry.mtimeMs)") {
            let next = await PageSnapshots.shared.image(workspace: workspace, path: entry.path, version: entry.mtimeMs)
            withAnimation(.easeOut(duration: 0.2)) { image = next }
        }
        .accessibilityLabel("Preview of \(entry.name)")
    }
}

// MARK: - Thumbnails

/// System thumbnails (images, video posters, PDF first pages), cached per path and date.
@MainActor
final class ThumbnailCache {
    static let shared = ThumbnailCache()
    private let images = NSCache<NSString, NSImage>()

    func image(for url: URL, key: String, width: CGFloat) async -> NSImage? {
        if let cached = images.object(forKey: key as NSString) { return cached }
        let request = QLThumbnailGenerator.Request(
            fileAt: url, size: CGSize(width: width, height: width * 1.6), scale: NSScreen.main?.backingScaleFactor ?? 2,
            representationTypes: .thumbnail)
        guard let thumbnail = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request) else { return nil }
        let image = thumbnail.nsImage
        images.setObject(image, forKey: key as NSString)
        return image
    }
}

struct QuickLookThumbnail: View {
    @Environment(\.boardDensity) private var density
    let entry: DirEntry
    let workspace: Workspace
    @State private var image: NSImage?
    @State private var failed = false

    var body: some View {
        ZStack {
            if let image {
                // Sized from the thumbnail's own aspect ratio, so the card hugs it.
                let width = BoardLayout.width(entry.kind, density) - 2 * density.padding
                let cap: CGFloat = density == .small ? 96 : (entry.kind == .video ? 224 : 288) * (density == .large ? 1 : 0.76)
                let height = min(width * image.size.height / max(image.size.width, 1), cap)
                Image(nsImage: image)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(width: width, height: height)
                    .background(entry.kind == .pdf ? Color.white : Color.clear)
                    .clipShape(RoundedRectangle(cornerRadius: density == .small ? 7 : 11, style: .continuous))
            } else if failed {
                Label(".\(entry.ext) could not be shown", systemImage: "doc")
                    .font(Brand.mono(12))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, minHeight: 64)
                    .background(Brand.ink.opacity(0.06))
            } else {
                Rectangle().fill(Brand.ink.opacity(0.08)).frame(height: density == .small ? 64 : 96)
            }
        }
        .overlay {
            if entry.kind == .video, image != nil {
                Image(systemName: "play.fill")
                    .font(.system(size: 14))
                    .foregroundStyle(Brand.paper)
                    .frame(width: 36, height: 36)
                    .background(Brand.ink.opacity(0.7), in: Circle())
            }
        }
        .task(id: "\(entry.path):\(entry.mtimeMs)") {
            guard let url = try? workspace.fileURL(entry.path) else {
                failed = true
                return
            }
            image = await ThumbnailCache.shared.image(for: url, key: "\(entry.path):\(entry.mtimeMs)", width: BoardLayout.width(entry.kind) - 20)
            failed = image == nil
        }
    }
}

/// The first lines of a text file, fading out to the right and the bottom.
struct TextExcerpt: View {
    @Environment(\.boardDensity) private var density
    let entry: DirEntry
    let workspace: Workspace
    @State private var text = ""

    var body: some View {
        // Wrapped, not cut: transcripts are often one long line.
        Text(text.isEmpty ? " " : text)
            .font(Brand.mono(density == .large ? 11.5 : density == .medium ? 10 : 7.5))
            .foregroundStyle(.secondary)
            .lineSpacing(1)
            .lineLimit(density == .large ? 9 : density == .medium ? 6 : 6)
            .frame(maxWidth: .infinity, minHeight: density == .small ? 44 : 56, maxHeight: density == .large ? 144 : density == .medium ? 100 : 64, alignment: .topLeading)
            .clipped()
            .padding(density == .small ? 5 : 8)
            .background(Brand.ink.opacity(0.045), in: RoundedRectangle(cornerRadius: density == .small ? 7 : 10, style: .continuous))
            .mask {
                LinearGradient(stops: [.init(color: .black, location: 0.82), .init(color: .clear, location: 1)], startPoint: .leading, endPoint: .trailing)
                    .overlay {
                        LinearGradient(stops: [.init(color: .clear, location: 0.7), .init(color: .black, location: 1)], startPoint: .top, endPoint: .bottom)
                            .blendMode(.destinationOut)
                    }
                    .compositingGroup()
            }
            .task(id: "\(entry.path):\(entry.mtimeMs)") {
                guard let data = try? await workspace.read(entry.path, prefix: 1200) else { return }
                text = String(decoding: data, as: UTF8.self).split(separator: "\n", omittingEmptySubsequences: false).prefix(9).joined(separator: "\n")
            }
    }
}

// MARK: - Audio

/// Plays one clip at a time across the board and the viewer.
@MainActor
@Observable
final class AudioPlayback {
    static let shared = AudioPlayback()

    private(set) var path: String?
    private(set) var playing = false
    private(set) var time: Double = 0
    private(set) var duration: Double = 0
    var rate: Float = 1 {
        didSet { if playing { player?.rate = rate } }
    }

    @ObservationIgnored private var player: AVPlayer?
    @ObservationIgnored private var observer: Any?
    @ObservationIgnored private var ended: NSObjectProtocol?

    func toggle(_ path: String, url: URL) {
        if self.path == path, let player {
            if playing {
                player.pause()
                playing = false
            } else {
                player.rate = rate
                playing = true
            }
            return
        }
        stop()
        let item = AVPlayerItem(url: url)
        let player = AVPlayer(playerItem: item)
        self.player = player
        self.path = path
        observer = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.2, preferredTimescale: 600), queue: .main) { [weak self] time in
            MainActor.assumeIsolated {
                self?.time = time.seconds
                if let duration = player.currentItem?.duration.seconds, duration.isFinite { self?.duration = duration }
            }
        }
        ended = NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.playing = false
                self?.time = 0
                player.seek(to: .zero)
            }
        }
        player.rate = rate
        playing = true
    }

    func seek(to seconds: Double) {
        player?.seek(to: CMTime(seconds: seconds, preferredTimescale: 600))
        time = seconds
    }

    func stop() {
        player?.pause()
        if let observer { player?.removeTimeObserver(observer) }
        if let ended { NotificationCenter.default.removeObserver(ended) }
        observer = nil
        ended = nil
        player = nil
        path = nil
        playing = false
        time = 0
        duration = 0
    }
}

struct AudioStrip: View {
    @Environment(\.boardDensity) private var density
    let entry: DirEntry
    let workspace: Workspace
    private var playback: AudioPlayback { .shared }

    private var current: Bool { playback.path == entry.path }

    var body: some View {
        HStack(spacing: 10) {
            Button {
                if let url = try? workspace.fileURL(entry.path) { playback.toggle(entry.path, url: url) }
            } label: {
                Image(systemName: current && playback.playing ? "pause.fill" : "play.fill")
                    .font(.system(size: 13))
                    .foregroundStyle(Brand.onSlate)
                    .frame(width: density == .small ? 28 : 36, height: density == .small ? 28 : 36)
                    .background(Brand.slateDeep, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(current && playback.playing ? "Pause \(entry.name)" : "Play \(entry.name)")
            VStack(alignment: .leading, spacing: 6) {
                GeometryReader { proxy in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Brand.ink.opacity(0.15))
                        Capsule()
                            .fill(Brand.ember)
                            .frame(width: current && playback.duration > 0 ? proxy.size.width * playback.time / playback.duration : 0)
                    }
                }
                .frame(height: 4)
                if density != .small {
                    Text(current ? "\(Format.duration(playback.time)) / \(playback.duration > 0 ? Format.duration(playback.duration) : "…")" : "click to play")
                        .font(Brand.mono(density == .large ? 12 : 11))
                        .foregroundStyle(.secondary)
                }
            }
        }
        .padding(density == .small ? 7 : 10)
        .background(Brand.ink.opacity(0.05), in: RoundedRectangle(cornerRadius: density == .small ? 7 : 11, style: .continuous))
    }
}
