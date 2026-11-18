import AVFoundation
import SwiftUI
import VulcanusCore

/// The face of a file card, designed around what the file is: pictures fill the card with their
/// name on a glass bar over them, documents read as a page, recordings show their waveform.
/// Kinds without a face here (archives, other files) keep the plain clipping layout.
struct FileFace: View {
    @Environment(\.boardDensity) private var density
    let entry: DirEntry
    let workspace: Workspace
    var writing = false
    var selected = false
    var settleCount = false
    /// The card's corner radius, so the face's inner corners follow it.
    let radius: CGFloat

    static func handles(_ kind: FileKind) -> Bool {
        switch kind {
        case .image, .video, .pdf, .html, .text, .audio: true
        default: false
        }
    }

    /// The thin band of glass left around the face, so the card's glass shows as its rim.
    private var rim: CGFloat { density == .small ? 3 : 5 }
    private var width: CGFloat { BoardLayout.width(entry.kind, density) - 2 * rim }
    private var inner: RoundedRectangle { RoundedRectangle(cornerRadius: max(radius - rim, 4), style: .continuous) }

    var body: some View {
        Group {
            switch entry.kind {
            case .image, .video, .pdf, .html: media
            case .text: page
            default: recording
            }
        }
        .padding(rim)
    }

    private var caption: some View {
        Caption(entry: entry, workspace: workspace, writing: writing, settleCount: settleCount, selected: selected, showsKind: false)
    }

    // MARK: - Pictures

    /// The picture edge to edge; the name and details on a glass bar over its lower edge.
    private var media: some View {
        MediaPicture(entry: entry, workspace: workspace, width: width)
            .overlay {
                if entry.kind == .video {
                    Image(systemName: "play.fill")
                        .font(.system(size: density == .small ? 10 : 13))
                        .foregroundStyle(Brand.ink)
                        .frame(width: density == .small ? 26 : 36, height: density == .small ? 26 : 36)
                        .glassBar(in: Circle(), tint: Brand.glassVeil)
                        .padding(.bottom, density == .small ? 18 : 56)
                }
            }
            .overlay(alignment: .topTrailing) {
                if density != .small { KindTab(entry: entry, glass: true).padding(8) }
            }
            .overlay(alignment: .bottom) {
                caption
                    .padding(.horizontal, density == .small ? 7 : 10)
                    .padding(.vertical, density == .small ? 5 : 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .glassBar(in: RoundedRectangle(cornerRadius: max(radius - rim - 4, 4), style: .continuous), tint: Brand.glassVeil)
                    .padding(density == .small ? 4 : 6)
            }
            .clipShape(inner)
    }

    // MARK: - Documents

    /// A page: the first line set as its title, then the opening lines in a reading face.
    private var page: some View {
        VStack(alignment: .leading, spacing: density == .small ? 6 : 10) {
            DocumentPreview(entry: entry, workspace: workspace)
                .frame(maxWidth: .infinity, alignment: .topLeading)
                .overlay(alignment: .topTrailing) {
                    if density != .small { KindTab(entry: entry) }
                }
            Divider().opacity(0.6)
            caption
        }
        .padding(density == .small ? 8 : 12)
        .frame(width: width, alignment: .leading)
        .background(Brand.paper, in: inner)
    }

    // MARK: - Recordings

    private var recording: some View {
        VStack(alignment: .leading, spacing: density == .small ? 6 : 10) {
            HStack(spacing: 10) {
                AudioButton(entry: entry, workspace: workspace)
                Waveform(entry: entry, workspace: workspace)
                    .frame(height: density == .small ? 26 : 40)
            }
            .overlay(alignment: .topTrailing) {
                if density != .small { KindTab(entry: entry).offset(y: -4) }
            }
            caption
        }
        .padding(density == .small ? 8 : 12)
        .frame(width: width, alignment: .leading)
        .background(Brand.paper, in: inner)
    }
}

extension View {
    /// A piece of Liquid Glass laid over content (a caption bar, a button on a picture). It reads
    /// as glass because what is behind it is a real image; before macOS 26 a thin material.
    @ViewBuilder
    func glassBar<S: Shape>(in shape: S, tint: Color) -> some View {
        if #available(macOS 26, *), !GlassDebug.fallback {
            self.glassEffect(Glass.regular.tint(tint), in: shape)
        } else {
            self.background(tint, in: shape).background(.ultraThinMaterial, in: shape)
                .overlay(shape.stroke(Color.white.opacity(0.4), lineWidth: 0.5))
        }
    }
}

/// The file's picture cropped to fill the card: Quick Look thumbnails for images, video posters
/// and PDF first pages, a sealed snapshot for web pages.
private struct MediaPicture: View {
    @Environment(\.boardDensity) private var density
    let entry: DirEntry
    let workspace: Workspace
    let width: CGFloat
    @State private var image: NSImage?

    /// Tall enough to carry the caption bar, never taller than a portrait page.
    private var height: CGFloat {
        let ratio = image.map { $0.size.height / max($0.size.width, 1) } ?? 0.75
        // The caption bar takes the lower third, so the picture keeps most of the card.
        // The whole picture, at its own shape (video cards span two columns for this).
        return (width * min(max(ratio, 0.45), 1.3)).rounded()
    }

    var body: some View {
        ZStack {
            (entry.kind == .pdf || entry.kind == .html ? Color.white : Brand.ink.opacity(0.08))
            if let image {
                Image(nsImage: image).resizable().aspectRatio(contentMode: .fill)
                    .frame(width: width, height: height, alignment: entry.kind == .html || entry.kind == .pdf ? .topLeading : .center)
                    .transition(.opacity)
            }
        }
        .frame(width: width, height: height)
        .clipped()
        .task(id: "\(entry.path):\(entry.mtimeMs)") {
            let next: NSImage?
            if entry.kind == .html {
                next = await PageSnapshots.shared.image(workspace: workspace, path: entry.path, version: entry.mtimeMs)
            } else if let url = try? workspace.fileURL(entry.path) {
                // The large clipping's request, so every size shares one cached image.
                next = await ThumbnailCache.shared.image(for: url, key: "\(entry.path):\(entry.mtimeMs)", width: BoardLayout.width(entry.kind) - 20)
            } else {
                next = nil
            }
            withAnimation(.easeOut(duration: 0.2)) { image = next }
        }
        .accessibilityHidden(true)
    }
}

/// The first line of a text file as its title, then its opening lines, fading out.
private struct DocumentPreview: View {
    @Environment(\.boardDensity) private var density
    let entry: DirEntry
    let workspace: Workspace
    @State private var title = ""
    @State private var lines = ""

    private var code: Bool { ["py", "ts", "tsx", "js", "swift", "rs", "json", "csv", "sh", "yaml", "yml", "toml", "css"].contains(entry.ext) }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if !title.isEmpty {
                Text(title)
                    .font(.system(size: density == .large ? 14 : density == .medium ? 12.5 : 10.5, weight: .semibold))
                    .foregroundStyle(Brand.ink)
                    .lineLimit(2)
                    .padding(.trailing, density == .small ? 0 : 40)
            }
            Text(lines.isEmpty ? " " : lines)
                .font(code ? Brand.mono(density == .large ? 11 : 9.5) : .system(size: density == .large ? 12 : density == .medium ? 11 : 9))
                .foregroundStyle(Brand.ink.opacity(0.66))
                .lineSpacing(2)
                .lineLimit(title.isEmpty ? (density == .large ? 8 : density == .medium ? 6 : 4) : (density == .large ? 6 : density == .medium ? 5 : 3))
                .padding(.trailing, title.isEmpty && density != .small ? 36 : 0)
        }
        .mask {
            LinearGradient(stops: [.init(color: .black, location: 0.7), .init(color: .black.opacity(0.15), location: 1)], startPoint: .top, endPoint: .bottom)
        }
        .task(id: "\(entry.path):\(entry.mtimeMs)") {
            guard let data = try? await workspace.read(entry.path, prefix: 1200) else { return }
            let text = String(decoding: data, as: UTF8.self)
            var all = text.split(separator: "\n", omittingEmptySubsequences: true).map { String($0) }
            // A short first line followed by more text is the title (Markdown headings without
            // their marks); anything else is body text, as a transcript's single long line is.
            let first = all.first ?? ""
            if !code, all.count > 1, first.count <= 70 {
                all.removeFirst()
                title = first.trimmingCharacters(in: CharacterSet(charactersIn: "# ").union(.whitespaces))
            } else {
                title = ""
            }
            lines = all.prefix(10).joined(separator: "\n")
        }
    }
}

/// Play and pause for a recording, as a glass disc.
private struct AudioButton: View {
    @Environment(\.boardDensity) private var density
    let entry: DirEntry
    let workspace: Workspace
    private var playback: AudioPlayback { .shared }
    private var current: Bool { playback.path == entry.path }

    var body: some View {
        Button {
            if let url = try? workspace.fileURL(entry.path) { playback.toggle(entry.path, url: url) }
        } label: {
            Image(systemName: current && playback.playing ? "pause.fill" : "play.fill")
                .font(.system(size: density == .small ? 11 : 14))
                .foregroundStyle(Brand.onSlate)
                .frame(width: density == .small ? 28 : 40, height: density == .small ? 28 : 40)
                .background(Brand.slateDeep, in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(current && playback.playing ? "Pause \(entry.name)" : "Play \(entry.name)")
    }
}

/// The recording's real waveform (peaks read once from the file), the played part in ember.
private struct Waveform: View {
    let entry: DirEntry
    let workspace: Workspace
    @State private var peaks: [Float] = []
    private var playback: AudioPlayback { .shared }

    var body: some View {
        let progress = playback.path == entry.path && playback.duration > 0 ? playback.time / playback.duration : 0
        Canvas { context, size in
            let bars = peaks.isEmpty ? Array(repeating: Float(0.15), count: 40) : peaks
            let step = size.width / CGFloat(bars.count)
            for (index, peak) in bars.enumerated() {
                let height = max(2, CGFloat(peak) * size.height)
                let rect = CGRect(x: CGFloat(index) * step + step * 0.2, y: (size.height - height) / 2, width: step * 0.6, height: height)
                let played = (CGFloat(index) + 0.5) / CGFloat(bars.count) <= progress
                context.fill(Path(roundedRect: rect, cornerRadius: step * 0.3), with: .color(played ? Brand.ember : Brand.ink.opacity(0.42)))
            }
        }
        .task(id: "\(entry.path):\(entry.mtimeMs)") {
            guard let url = try? workspace.fileURL(entry.path) else { return }
            peaks = await WaveformCache.shared.peaks(for: url, key: "\(entry.path):\(entry.mtimeMs)")
        }
        .accessibilityHidden(true)
    }
}

/// Waveform peaks per file version: 40 bars, each the loudest sample in its slice, normalised.
@MainActor
final class WaveformCache {
    static let shared = WaveformCache()
    private var known: [String: [Float]] = [:]

    func peaks(for url: URL, key: String) async -> [Float] {
        if let cached = known[key] { return cached }
        let peaks = await Task.detached(priority: .utility) { Self.read(url) }.value
        known[key] = peaks
        return peaks
    }

    nonisolated private static func read(_ url: URL, bars: Int = 40) -> [Float] {
        guard let file = try? AVAudioFile(forReading: url), file.length > 0,
            let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 16_384)
        else { return [] }
        let total = file.length
        let slice = max(Int64(1), total / Int64(bars))
        var peaks: [Float] = []
        for bar in 0..<bars {
            // Sample a short window at the start of each slice: enough for a shape, cheap for long files.
            file.framePosition = Int64(bar) * slice
            buffer.frameLength = 0
            guard (try? file.read(into: buffer, frameCount: AVAudioFrameCount(min(Int64(16_384), slice)))) != nil,
                let channel = buffer.floatChannelData?[0]
            else { break }
            var peak: Float = 0
            for frame in 0..<Int(buffer.frameLength) { peak = max(peak, abs(channel[frame])) }
            peaks.append(peak)
        }
        let loudest = peaks.max() ?? 0
        return loudest > 0 ? peaks.map { max(0.08, $0 / loudest) } : peaks
    }
}
