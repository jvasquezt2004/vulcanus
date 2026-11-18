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

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.name).font(.headline).lineLimit(1).truncationMode(.middle)
                    Text((entry.path.contains("/") ? String(entry.path[..<entry.path.lastIndex(of: "/")!]) + " · " : "") + Format.bytes(entry.size))
                        .font(Brand.mono(11)).foregroundStyle(.secondary).lineLimit(1)
                }
                .help(entry.path)
                Spacer()
                if siblings.count > 1 {
                    ControlGroup {
                        Button { step(-1) } label: { Label("Previous File", systemImage: "chevron.left") }
                        Button { step(1) } label: { Label("Next File", systemImage: "chevron.right") }
                    }
                    .fixedSize()
                    Text("\(index + 1) of \(siblings.count)").font(Brand.mono(11)).foregroundStyle(.secondary).monospacedDigit()
                }
                Button("Open With Default App", systemImage: "arrow.up.forward.app", action: onOpenWith)
                    .labelStyle(.iconOnly)
                    .help("Open with the default app")
                Button("Close", systemImage: "xmark", action: onClose)
                    .labelStyle(.iconOnly)
                    .keyboardShortcut(.cancelAction)
                    .help("Close (Esc)")
            }
            .buttonStyle(.borderless)
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            Divider()
            ViewerContent(entry: entry, workspace: workspace, onOpenWith: onOpenWith)
                .id(entry.path)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(.background, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(.separator, lineWidth: 0.5))
        .shadow(color: Color(.sRGB, red: 0.03, green: 0.06, blue: 0.15, opacity: 0.45), radius: 30, y: 20)
        .padding(14)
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

/// Audio on a paper card: slate play button, seek bar, time and speed.
struct AudioCard: View {
    let entry: DirEntry
    let workspace: Workspace
    private var playback: AudioPlayback { .shared }
    private static let speeds: [Float] = [1, 1.25, 1.5, 2, 0.75]

    private var current: Bool { playback.path == entry.path }

    var body: some View {
        HStack(spacing: 16) {
            Button {
                if let url = try? workspace.fileURL(entry.path) { playback.toggle(entry.path, url: url) }
            } label: {
                Image(systemName: current && playback.playing ? "pause.fill" : "play.fill")
                    .font(.system(size: 22))
                    .foregroundStyle(Brand.onSlate)
                    .frame(width: 56, height: 56)
                    .background(Brand.slateDeep, in: Circle())
            }
            .buttonStyle(.plain)
            .keyboardShortcut(.space, modifiers: [.option])
            .accessibilityLabel(current && playback.playing ? "Pause" : "Play")
            VStack(alignment: .leading, spacing: 6) {
                Slider(
                    value: Binding(get: { current ? playback.time : 0 }, set: { playback.seek(to: $0) }),
                    in: 0...max(current ? playback.duration : 0, 0.1)
                )
                .tint(Brand.slateDeep)
                .disabled(!current)
                .accessibilityLabel("Seek")
                HStack {
                    Text("\(Format.duration(current ? playback.time : 0)) / \(Format.duration(current ? playback.duration : 0))")
                        .font(Brand.mono(12)).foregroundStyle(.secondary).monospacedDigit()
                    Spacer()
                    Button("\(playback.rate.formatted())×") {
                        let index = Self.speeds.firstIndex(of: playback.rate) ?? 0
                        playback.rate = Self.speeds[(index + 1) % Self.speeds.count]
                    }
                    .font(Brand.mono(12))
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .accessibilityLabel("Playback speed \(playback.rate.formatted())×, change")
                }
            }
        }
        .foregroundStyle(Brand.ink)
        .padding(.horizontal, 32)
        .padding(.vertical, 36)
        .frame(maxWidth: 460)
        .paperBacking(variant: 3, bleed: 12)
        .rotationEffect(.degrees(-0.6))
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Brand.slate.opacity(0.15))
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
            .padding(20)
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
