import SwiftUI
import VulcanusCore

/// A file the message refers to: its kind's symbol and its name, on a small capsule.
struct FileChip: View {
    let path: String
    /// Shown in the composer: a button that takes the file out of the selection.
    var onRemove: (() -> Void)?

    private var name: String { String(path.split(separator: "/").last ?? Substring(path)) }

    static func symbol(_ kind: FileKind) -> String {
        switch kind {
        case .folder: "folder.fill"
        case .image: "photo"
        case .video: "film"
        case .audio: "waveform"
        case .pdf: "doc.richtext"
        case .text: "doc.text"
        case .html: "globe"
        case .archive: "archivebox"
        case .other: "doc"
        }
    }

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: Self.symbol(FileNames.kind(name, directory: !name.contains(".")))).font(.system(size: 10.5))
                .foregroundStyle(.secondary)
            Text(name).font(.system(size: 11.5, weight: .medium)).lineLimit(1).truncationMode(.middle)
            if let onRemove {
                Button(action: onRemove) {
                    Image(systemName: "xmark").font(.system(size: 8.5, weight: .bold))
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .accessibilityLabel("Don't attach \(name)")
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(Brand.tint.opacity(0.12), in: Capsule())
        .frame(maxWidth: 200)
        .help(path)
    }
}

/// The files a message carries, wrapping onto as many lines as they need.
struct FileChips: View {
    let paths: [String]
    var onRemove: ((String) -> Void)?
    /// More than this collapse into "+ n more".
    var limit = 6

    var body: some View {
        FlowLayout(spacing: 5) {
            ForEach(paths.prefix(limit), id: \.self) { path in
                FileChip(path: path, onRemove: onRemove.map { remove in { remove(path) } })
            }
            if paths.count > limit {
                Text("+ \(paths.count - limit) more").font(.system(size: 11.5)).foregroundStyle(.secondary)
                    .padding(.horizontal, 6).padding(.vertical, 4)
                    .help(paths.dropFirst(limit).joined(separator: "\n"))
            }
        }
    }
}

/// Lays its children out in rows, wrapping when a row is full.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        return CGSize(width: rows.map(\.width).max() ?? 0, height: rows.last.map { $0.y + $0.height } ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for row in arrange(width: bounds.width, subviews: subviews) {
            var x = bounds.minX
            for index in row.items {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(at: CGPoint(x: x, y: bounds.minY + row.y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
        }
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> [(items: [Int], y: CGFloat, width: CGFloat, height: CGFloat)] {
        var rows: [(items: [Int], y: CGFloat, width: CGFloat, height: CGFloat)] = []
        var current: [Int] = []
        var x: CGFloat = 0
        var y: CGFloat = 0
        var height: CGFloat = 0
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            if !current.isEmpty && x + size.width > width {
                rows.append((current, y, x - spacing, height))
                y += height + spacing
                current = []
                x = 0
                height = 0
            }
            current.append(index)
            x += size.width + spacing
            height = max(height, size.height)
        }
        if !current.isEmpty { rows.append((current, y, x - spacing, height)) }
        return rows
    }
}
