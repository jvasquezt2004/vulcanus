import AVFoundation
import PDFKit
import QuickLookThumbnailing
import SwiftUI
import VulcanusCore

/// One file or folder pinned to the board as a paper clipping with a torn edge.
struct ClippingView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let entry: DirEntry
    let workspace: Workspace
    var fresh = false
    var selected = false
    var cut = false
    var dropActive = false

    @State private var hovering = false
    @State private var landed = false

    private var isFolder: Bool { entry.kind == .folder }
    private var tilt: Double { BoardLayout.tilt(entry.name) }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ClippingBody(entry: entry, workspace: workspace)
            Caption(entry: entry)
        }
        .padding(.horizontal, 10)
        .padding(.top, isFolder ? 20 : 10)
        .padding(.bottom, 10)
        .frame(width: BoardLayout.width(entry.kind), alignment: .leading)
        // The card itself is the target: hover and clicks start at its edge, not at the paper
        // margin, shadow or stamp drawn around it.
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .foregroundStyle(isFolder ? Brand.onSlate : Brand.ink)
        .background(alignment: .topLeading) {
            if isFolder {
                // The folder's tab: a small torn strip on the top-left.
                TornPaper(variant: (Int(Brand.hash(entry.name) >> 5) + 2) % 6)
                    .fill(Brand.slate)
                    .frame(width: 64, height: 16)
                    .offset(x: 8, y: -12)
                    .allowsHitTesting(false)
            }
        }
        .paperBacking(isFolder ? Brand.slate : Brand.paper, variant: BoardLayout.paper(entry.name))
        .background {
            // Soft contact shadow that fades in on hover.
            RoundedRectangle(cornerRadius: 12)
                .fill(Color(.sRGB, red: 0.03, green: 0.06, blue: 0.12, opacity: 0.34))
                .padding(EdgeInsets(top: 6, leading: -4, bottom: -16, trailing: -4))
                .blur(radius: 14)
                .opacity(hovering ? 1 : 0)
                .allowsHitTesting(false)
        }
        .overlay(alignment: .topTrailing) {
            if fresh { NewStamp().offset(x: 12, y: -12).allowsHitTesting(false) }
        }
        .opacity(cut ? 0.5 : 1)
        .rotationEffect(.degrees(dropActive ? 0 : hovering ? tilt * 0.3 : tilt))
        .scaleEffect(dropActive ? 1.05 : hovering ? 1.014 : 1)
        .offset(y: hovering || dropActive ? -5 : 0)
        // The drop: new files fall onto the board from just above.
        .opacity(fresh && !landed ? 0 : 1)
        .offset(y: fresh && !landed ? -22 : 0)
        .scaleEffect(fresh && !landed ? 1.07 : 1)
        .overlay {
            // Selection is a plain ring; ember stays reserved for new files.
            if selected || dropActive {
                RoundedRectangle(cornerRadius: 6)
                    .stroke(Brand.tint, style: StrokeStyle(lineWidth: 2, dash: dropActive ? [6, 4] : []))
                    .padding(dropActive ? -10 : -8)
                    .allowsHitTesting(false)
            }
        }
        .padding(.leading, BoardLayout.nudge(entry.name))
        .zIndex(hovering ? 2 : 0)
        .animation(reduceMotion ? nil : .timingCurve(0.22, 1, 0.36, 1, duration: 0.3), value: hovering)
        .animation(reduceMotion ? nil : .timingCurve(0.22, 1, 0.36, 1, duration: 0.3), value: dropActive)
        .onAppear {
            guard fresh, !landed else { return }
            if reduceMotion {
                landed = true
            } else {
                withAnimation(.timingCurve(0.16, 1, 0.3, 1, duration: 0.5)) { landed = true }
            }
        }
        .help(entry.name)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(isFolder ? "Folder \(entry.name)" : entry.name)
        .accessibilityValue(Format.meta(entry) + (fresh ? ", new" : ""))
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// The NEW stamp: ember, mono, tilted, the board's one loud mark.
struct NewStamp: View {
    var body: some View {
        Text("NEW")
            .font(.system(size: 12, weight: .bold, design: .monospaced))
            .tracking(1)
            .foregroundStyle(Brand.onEmber)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(Brand.ember)
            .rotationEffect(.degrees(6))
            .shadow(color: .black.opacity(0.18), radius: 3, y: 2)
            .accessibilityHidden(true)
    }
}

struct Caption: View {
    let entry: DirEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(entry.name)
                .font(.system(size: 13, weight: .medium))
                .lineLimit(1)
                .truncationMode(.middle)
            Text(Format.meta(entry))
                .font(Brand.mono(12))
                .lineLimit(1)
                .opacity(entry.kind == .folder ? 0.95 : 0.65)
        }
    }
}

/// The part of a clipping that shows what the file is.
struct ClippingBody: View {
    let entry: DirEntry
    let workspace: Workspace

    var body: some View {
        switch entry.kind {
        case .folder:
            Image(systemName: "folder")
                .font(.system(size: 30, weight: .light))
                .opacity(0.9)
                .frame(height: 48, alignment: .leading)
        case .image, .video, .pdf:
            QuickLookThumbnail(entry: entry, workspace: workspace)
        case .audio:
            AudioStrip(entry: entry, workspace: workspace)
        case .text:
            TextExcerpt(entry: entry, workspace: workspace)
        case .archive, .other, .html:
            Label {
                Text(entry.ext.isEmpty ? (entry.kind == .archive ? "archive" : "file") : ".\(entry.ext)").font(Brand.mono(12))
            } icon: {
                Image(systemName: entry.kind == .archive ? "archivebox" : "doc").font(.system(size: 20, weight: .light))
            }
            .foregroundStyle(.secondary)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
            .background(Brand.ink.opacity(0.06))
        }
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
    let entry: DirEntry
    let workspace: Workspace
    @State private var image: NSImage?
    @State private var failed = false
    @State private var pages = 0

    var body: some View {
        ZStack {
            if let image {
                // Sized from the thumbnail's own aspect ratio, so the card hugs it.
                let width = BoardLayout.width(entry.kind) - 20
                let height = min(width * image.size.height / max(image.size.width, 1), entry.kind == .video ? 224 : 288)
                Image(nsImage: image)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(width: width, height: height)
                    .background(entry.kind == .pdf ? Color.white : Color.clear)
            } else if failed {
                Label(".\(entry.ext) could not be shown", systemImage: "doc")
                    .font(Brand.mono(12))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, minHeight: 64)
                    .background(Brand.ink.opacity(0.06))
            } else {
                Rectangle().fill(Brand.ink.opacity(0.08)).frame(height: 96)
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
        .overlay(alignment: .bottomTrailing) {
            if pages > 0 {
                Text("\(pages) p")
                    .font(Brand.mono(11))
                    .foregroundStyle(Brand.paper)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Brand.ink.opacity(0.8))
                    .padding(4)
            }
        }
        .task(id: "\(entry.path):\(entry.mtimeMs)") {
            guard let url = try? workspace.fileURL(entry.path) else {
                failed = true
                return
            }
            image = await ThumbnailCache.shared.image(for: url, key: "\(entry.path):\(entry.mtimeMs)", width: BoardLayout.width(entry.kind) - 20)
            failed = image == nil
            if entry.kind == .pdf { pages = await Task.detached { PDFDocument(url: url)?.pageCount ?? 0 }.value }
        }
    }
}

/// The first lines of a text file, fading out to the right and the bottom.
struct TextExcerpt: View {
    let entry: DirEntry
    let workspace: Workspace
    @State private var text = ""

    var body: some View {
        // Wrapped, not cut: transcripts are often one long line.
        Text(text.isEmpty ? " " : text)
            .font(Brand.mono(11.5))
            .foregroundStyle(.secondary)
            .lineSpacing(1)
            .lineLimit(9)
            .frame(maxWidth: .infinity, minHeight: 56, maxHeight: 144, alignment: .topLeading)
            .clipped()
            .padding(8)
            .background(Brand.ink.opacity(0.06))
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
                    .frame(width: 36, height: 36)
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
                Text(current ? "\(Format.duration(playback.time)) / \(playback.duration > 0 ? Format.duration(playback.duration) : "…")" : "click to play")
                    .font(Brand.mono(12))
                    .foregroundStyle(.secondary)
            }
        }
        .padding(10)
        .background(Brand.ink.opacity(0.06))
    }
}
