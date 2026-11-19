import SwiftUI
import VulcanusCore

/// The newest papers in a folder, sticking out of its top edge like the contents of a real
/// folder. They rise and fan when the pointer reaches for the folder, and open further while a
/// file is held over it. Drawn behind the folder's slate, so only their tops show.
struct FolderPeek: View {
    @Environment(\.boardDensity) private var density
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    private var reduceMotion: Bool { Motion.reduced(systemReduceMotion) }
    let folder: DirEntry
    let workspace: Workspace
    var hovering = false
    var dropActive = false
    /// The newest entries inside, shared with the folder's accessibility value.
    @Binding var newest: [DirEntry]
    /// The item count the stack was last drawn for.
    @State private var counted: Int?

    /// Where each paper sits along the top edge (clear of the tab on the left), newest last so it
    /// lands in front.
    private static let slots: [CGFloat] = [112, 68, 26]
    static let size = CGSize(width: 74, height: 70)

    var body: some View {
        ZStack(alignment: .topLeading) {
            ForEach(Array(newest.enumerated().reversed()), id: \.element.path) { index, entry in
                paper(entry, index: index)
            }
        }
        .frame(width: BoardLayout.width(.folder), height: 0, alignment: .topLeading)
        // Drawn for the large folder and scaled with it.
        .scaleEffect(BoardLayout.width(.folder, density) / BoardLayout.width(.folder), anchor: .topLeading)
        .animation(reduceMotion ? nil : .spring(duration: Motion.s(0.35), bounce: 0.2), value: hovering)
        .animation(reduceMotion ? nil : .spring(duration: Motion.s(0.35), bounce: 0.2), value: dropActive)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        // Re-read whenever the folder's contents change (count or modification time).
        .task(id: "\(folder.path):\(folder.children ?? 0):\(folder.mtimeMs)") {
            guard (folder.children ?? 0) > 0, let listing = try? await workspace.list(folder.path) else {
                newest = []
                counted = folder.children
                return
            }
            let next = Array(listing.entries.sorted { $0.mtimeMs > $1.mtimeMs }.prefix(3))
            guard next.map(\.path) != newest.map(\.path) else { return }
            // A file flying in lands first; then it shows at the front of the stack (with the bump).
            if !newest.isEmpty || counted != nil, (folder.children ?? 0) > (counted ?? 0), !reduceMotion {
                try? await Task.sleep(for: .seconds(Motion.s(0.35)))
                guard !Task.isCancelled else { return }
            }
            counted = folder.children
            // A new paper slides up out of the folder.
            withAnimation(reduceMotion ? nil : .spring(duration: Motion.s(0.45), bounce: 0.15)) { newest = next }
        }
    }

    private func paper(_ entry: DirEntry, index: Int) -> some View {
        let seed = Brand.hash(entry.name)
        let tilt = Double(seed % 1200) / 100 - 6
        // Resting, papers show their top 24 pt; reaching for the folder lifts and fans them;
        // holding a file over it opens it right up.
        let rise: CGFloat = dropActive ? 48 : hovering ? 34 : 24
        let fan: Double = dropActive ? 2.6 : hovering ? 1.8 : 1
        let spread: CGFloat = dropActive ? 14 : hovering ? 8 : 0
        let x = Self.slots[min(index, Self.slots.count - 1)] + CGFloat(seed % 9) - spread * CGFloat(index - 1)
        return PeekPaper(entry: entry, workspace: workspace)
            .rotationEffect(.degrees(tilt * fan), anchor: .bottom)
            .offset(x: x, y: -8 - rise)
            .transition(
                reduceMotion ? .opacity : .offset(y: Self.size.height * 0.8).combined(with: .opacity))
    }
}

/// One small paper: a thumbnail for pictures, video and PDFs, a few typed lines for text, a
/// slate card for a folder inside, otherwise the file's extension.
private struct PeekPaper: View {
    let entry: DirEntry
    let workspace: Workspace
    @State private var image: NSImage?
    @State private var text = ""

    var body: some View {
        content
            .frame(width: FolderPeek.size.width, height: FolderPeek.size.height, alignment: .topLeading)
            .background(entry.kind == .folder ? Brand.folderTone(entry.name) : Brand.paper)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .shadow(color: Color(.sRGB, red: 0.03, green: 0.06, blue: 0.12, opacity: 0.22), radius: 2, y: 1)
            .task(id: "\(entry.path):\(entry.mtimeMs)") { await load() }
    }

    @ViewBuilder private var content: some View {
        switch entry.kind {
        case .image, .video, .pdf:
            if let image {
                Image(nsImage: image).resizable().aspectRatio(contentMode: .fill)
                    .frame(width: FolderPeek.size.width, height: FolderPeek.size.height, alignment: .top)
            } else {
                Brand.ink.opacity(0.08)
            }
        case .text, .html:
            Text(text)
                .font(.system(size: 6, design: .monospaced))
                .foregroundStyle(Brand.ink.opacity(0.6))
                .lineSpacing(0.5)
                .padding(5)
        case .folder:
            Image(systemName: "folder.fill")
                .font(.system(size: 11))
                .foregroundStyle(Brand.onSlate.opacity(0.8))
                .padding(6)
        case .audio:
            Image(systemName: "waveform")
                .font(.system(size: 13, weight: .light))
                .foregroundStyle(Brand.ink.opacity(0.55))
                .padding(6)
        case .archive, .other:
            Text(entry.ext.isEmpty ? "file" : entry.ext.uppercased())
                .font(Brand.mono(8))
                .foregroundStyle(Brand.ink.opacity(0.6))
                .padding(6)
        }
    }

    private func load() async {
        switch entry.kind {
        case .image, .video, .pdf:
            guard let url = try? workspace.fileURL(entry.path) else { return }
            image = await ThumbnailCache.shared.image(for: url, key: "peek:\(entry.path):\(entry.mtimeMs)", width: FolderPeek.size.width)
        case .text, .html:
            guard let data = try? await workspace.read(entry.path, prefix: 400) else { return }
            text = String(decoding: data, as: UTF8.self).split(separator: "\n", omittingEmptySubsequences: false).prefix(8).joined(separator: "\n")
        default:
            break
        }
    }
}
