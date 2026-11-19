import AVKit
import PDFKit
import SwiftUI
import VulcanusCore

/// A file opened on the board: a panel over it with the file's name, previous/next through the
/// folder's files (← →), "Open With" and close (Esc or Space, as in Quick Look).
struct ViewerView: View {
    let entry: DirEntry
    let siblings: [DirEntry]
    let workspace: Workspace
    var onStep: (DirEntry) -> Void
    var onOpenWith: () -> Void
    var onClose: () -> Void

    private var index: Int { siblings.firstIndex { $0.path == entry.path } ?? 0 }

    private func step(_ delta: Int) {
        guard siblings.count > 1 else { return }
        onStep(siblings[(index + delta + siblings.count) % siblings.count])
    }

    @State private var facts: MediaFacts.Facts?

    /// Folder · size · length or pages, as on the board card.
    private var detail: String {
        var parts: [String] = []
        if entry.path.contains("/") { parts.append(String(entry.path[..<entry.path.lastIndex(of: "/")!])) }
        parts.append(Format.bytes(entry.size))
        if let seconds = facts?.duration { parts.append(Format.duration(seconds)) }
        if let pages = facts?.pages, pages > 0 { parts.append("\(pages) \(pages == 1 ? "page" : "pages")") }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                KindTab(entry: entry)
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.name).font(.system(size: 14, weight: .semibold)).lineLimit(1).truncationMode(.middle)
                    Text(detail).font(Brand.mono(11)).foregroundStyle(.secondary).lineLimit(1)
                }
                .help(entry.path)
                Spacer(minLength: 12)
                // The viewer's controls as one glass group, as on the board.
                HStack(spacing: 2) {
                    if siblings.count > 1 {
                        Button { step(-1) } label: { Label("Previous File", systemImage: "chevron.left") }
                            .help("Previous file (←)")
                        Text("\(index + 1) of \(siblings.count)").font(Brand.mono(11)).foregroundStyle(.secondary).monospacedDigit()
                            .padding(.horizontal, 4)
                        Button { step(1) } label: { Label("Next File", systemImage: "chevron.right") }
                            .help("Next file (→)")
                        Divider().frame(height: 16).padding(.horizontal, 4)
                    }
                    Button("Open With Default App", systemImage: "arrow.up.forward.app", action: onOpenWith)
                        .help("Open with the default app")
                    Button("Close", systemImage: "xmark", action: onClose)
                        .keyboardShortcut(.cancelAction)
                        .help("Close (Esc)")
                }
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .glassSurface(in: Capsule())
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            ViewerContent(entry: entry, workspace: workspace, onOpenWith: onOpenWith)
                .id(entry.path)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Brand.desk.opacity(0.55))
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                .padding([.horizontal, .bottom], 8)
        }
        // A panel of the studio: warm ivory, softly rounded, lifted over the board.
        .background(Brand.paper, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .shadow(color: Brand.shadow.opacity(0.12), radius: 2, y: 1)
        .shadow(color: Brand.shadow.opacity(0.28), radius: 36, y: 22)
        .padding(16)
        .task(id: "\(entry.path):\(entry.mtimeMs)") {
            facts = entry.kind == .audio || entry.kind == .video || entry.kind == .pdf ? await MediaFacts.shared.facts(for: entry, in: workspace) : nil
        }
        .focusable()
        .focusEffectDisabled()
        .onKeyPress(.leftArrow) { step(-1); return .handled }
        .onKeyPress(.rightArrow) { step(1); return .handled }
        .onKeyPress(.space) { onClose(); return .handled }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Viewing \(entry.name)")
    }
}

struct ViewerContent: View {
    let entry: DirEntry
    let workspace: Workspace
    var onOpenWith: () -> Void

    var body: some View {
        switch entry.kind {
        case .image: ImageViewer(entry: entry, workspace: workspace)
        case .video: VideoViewer(url: try? workspace.fileURL(entry.path))
        case .audio: AudioCard(entry: entry, workspace: workspace)
        case .pdf: PDFViewer(url: try? workspace.fileURL(entry.path))
        case .html: SandboxedWebView(workspace: workspace, path: entry.path)
        case .text: TextViewer(entry: entry, workspace: workspace)
        case .folder, .archive, .other:
            VStack(spacing: 12) {
                Image(systemName: "doc").font(.system(size: 38, weight: .ultraLight)).foregroundStyle(.secondary)
                Text("No preview for \(entry.ext.isEmpty ? "this" : ".\(entry.ext)") files.").foregroundStyle(.secondary)
                Button("Open With Default App", action: onOpenWith)
            }
        }
    }
}

/// Fits the window; a click shows the actual size, another fits again.
struct ImageViewer: View {
    let entry: DirEntry
    let workspace: Workspace
    @State private var actual = false
    @State private var image: NSImage?
    @State private var failed = false

    var body: some View {
        Group {
            content
        }
        // Decoded once, off the main thread; not on every redraw.
        .task(id: entry.path) {
            guard let url = try? workspace.fileURL(entry.path) else {
                failed = true
                return
            }
            image = await Task.detached { NSImage(contentsOf: url) }.value
            failed = image == nil
        }
    }

    @ViewBuilder
    private var content: some View {
        if let image {
            ScrollView([.horizontal, .vertical]) {
                Image(nsImage: image)
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fit)
                    .frame(maxWidth: actual ? image.size.width : nil, maxHeight: actual ? image.size.height : nil)
                    .onTapGesture { actual.toggle() }
                    .help(actual ? "Fit to window" : "Show actual size")
                    .accessibilityLabel(entry.name)
                    .padding(16)
            }
            .scrollDisabled(!actual)
            .defaultScrollAnchor(.center)
        } else if failed {
            Text("This image could not be read.").foregroundStyle(.red)
        } else {
            ProgressView().controlSize(.small)
        }
    }
}

struct VideoViewer: NSViewRepresentable {
    let url: URL?

    func makeNSView(context: Context) -> AVPlayerView {
        let view = AVPlayerView()
        view.controlsStyle = .inline
        view.allowsPictureInPicturePlayback = true
        view.showsFullScreenToggleButton = true
        if let url {
            view.player = AVPlayer(url: url)
            view.player?.play()
        }
        return view
    }

    func updateNSView(_ view: AVPlayerView, context: Context) {}

    static func dismantleNSView(_ view: AVPlayerView, coordinator: ()) {
        view.player?.pause()
    }
}

struct PDFViewer: NSViewRepresentable {
    let url: URL?

    func makeNSView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displaysPageBreaks = true
        view.backgroundColor = .clear
        if let url { view.document = PDFDocument(url: url) }
        return view
    }

    func updateNSView(_ view: PDFView, context: Context) {}
}

/// A recording: its real waveform large (click it to seek), a slate play disc, the time and the speed.
struct AudioCard: View {
    let entry: DirEntry
    let workspace: Workspace
    private var playback: AudioPlayback { .shared }
    private static let speeds: [Float] = [1, 1.25, 1.5, 2, 0.75]

    private var current: Bool { playback.path == entry.path }

    var body: some View {
        VStack(spacing: 22) {
            Waveform(entry: entry, workspace: workspace)
                .frame(height: 96)
                .contentShape(Rectangle())
                .gesture(
                    SpatialTapGesture().onEnded { tap in
                        // The bars span the view's width; seek to the tapped point.
                        guard current, playback.duration > 0 else { return }
                        playback.seek(to: playback.duration * min(max(tap.location.x / 520, 0), 1))
                    }
                )
                .frame(width: 520)
                .accessibilityLabel("Waveform")
            HStack(spacing: 18) {
                Text(Format.duration(current ? playback.time : 0))
                    .font(Brand.mono(13)).foregroundStyle(.secondary).monospacedDigit().frame(width: 64, alignment: .trailing)
                Button {
                    if let url = try? workspace.fileURL(entry.path) { playback.toggle(entry.path, url: url) }
                } label: {
                    Image(systemName: current && playback.playing ? "pause.fill" : "play.fill")
                        .font(.system(size: 22))
                        .foregroundStyle(Brand.onTint)
                        .frame(width: 60, height: 60)
                        .background(Brand.tint, in: Circle())
                }
                .buttonStyle(.plain)
                .keyboardShortcut(.space, modifiers: [.option])
                .accessibilityLabel(current && playback.playing ? "Pause" : "Play")
                Text(Format.duration(current ? playback.duration : 0))
                    .font(Brand.mono(13)).foregroundStyle(.secondary).monospacedDigit().frame(width: 64, alignment: .leading)
            }
            Button("\(playback.rate.formatted())×") {
                let index = Self.speeds.firstIndex(of: playback.rate) ?? 0
                playback.rate = Self.speeds[(index + 1) % Self.speeds.count]
            }
            .font(Brand.mono(12))
            .glassButton()
            .controlSize(.small)
            .accessibilityLabel("Playback speed \(playback.rate.formatted())×, change")
        }
        .foregroundStyle(Brand.ink)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onAppear {
            if let url = try? workspace.fileURL(entry.path), !current { playback.toggle(entry.path, url: url) }
        }
    }
}

/// Markdown rendered, plain text wrapped, code highlighted (below 150 KB), first 1 MB only.
struct TextViewer: View {
    let entry: DirEntry
    let workspace: Workspace
    @State private var text: String?
    @State private var failed = false
    static let limit = 1_000_000

    var body: some View {
        ScrollView {
            Group {
                if failed {
                    Text("This file could not be read.").foregroundStyle(.red)
                } else if let text {
                    VStack(alignment: .leading, spacing: 12) {
                        switch entry.ext {
                        case "md", "markdown":
                            MarkdownText(text).frame(maxWidth: 620)
                        case "txt":
                            // A readable measure (about 75 characters), not the panel's full width.
                            Text(text).lineSpacing(3).textSelection(.enabled).frame(maxWidth: 620, alignment: .leading)
                        default:
                            if text.utf8.count < 150_000 {
                                MarkdownText("```\(entry.ext)\n\(text)\n```")
                            } else {
                                Text(text).font(Brand.mono(12)).textSelection(.enabled)
                            }
                        }
                        if entry.size > Int64(Self.limit) {
                            Text("Showing the first \(Format.bytes(Int64(Self.limit))).")
                                .font(Brand.mono(11)).foregroundStyle(.secondary).frame(maxWidth: .infinity)
                        }
                    }
                } else {
                    ProgressView().controlSize(.small)
                }
            }
            .padding(.horizontal, 44)
            .padding(.vertical, 36)
            .frame(maxWidth: 720, alignment: .leading)
            // The page itself, on the studio canvas.
            .background(Brand.paper, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .shadow(color: Brand.shadow.opacity(0.08), radius: 1, y: 1)
            .shadow(color: Brand.shadow.opacity(0.1), radius: 14, y: 6)
            .padding(24)
            .frame(maxWidth: .infinity)
        }
        .task {
            do {
                let data = try await workspace.read(entry.path, prefix: Self.limit)
                text = String(decoding: data, as: UTF8.self)
            } catch {
                failed = true
            }
        }
    }
}
