import AppKit
import SwiftUI
import UniformTypeIdentifiers
import VulcanusCore

/// The working folder as a live board, pinned over the statue of Vulcan: a pannable, zoomable
/// surface of paper clippings with explorer behavior, a viewer, and the folder's title label.
struct BoardColumn: View {
    @Environment(AppModel.self) private var model
    @State private var camera = BoardCamera()
    @State private var naming: NameRequest?
    @State private var breadcrumbDrop: String?
    @State private var width: CGFloat = 800

    /// Narrow boards stack the controls under the title label so they never overlap.
    private var narrow: Bool { width < 640 }

    var body: some View {
        if let backend = model.backend {
            board(backend.workspace)
        } else {
            StatueBackground()
        }
    }

    private func board(_ workspace: Workspace) -> some View {
        let board = model.board
        let actions = BoardActions(board: board, workspace: workspace, cwd: model.settings.cwd) { naming = $0 }
        let hasContent = model.settings.cwd != nil && !board.entries.isEmpty
        return ZStack(alignment: .topLeading) {
            StatueBackground()
            if hasContent {
                BoardGrid(camera: camera)
                ZoomCanvas(
                    camera: camera, zoom: camera.zoom,
                    backdrop: BoardBackdrop(camera: camera, board: board, actions: actions),
                    content: BoardContent(board: board, workspace: workspace, actions: actions, viewportWidth: camera.viewport.width),
                    wrap: { root in
                        AnyView(BoardKeyboard(board: board, camera: camera, actions: actions) { root }.environment(model))
                    }
                )
                .onChange(of: "\(model.settings.cwd ?? ""):\(board.path):\(board.entries.isEmpty)") {
                    camera.fittedFor = nil
                }
            } else {
                BoardState(board: board, hasFolder: model.settings.cwd != nil) { model.chooseWorkingFolder() }
            }
            if let cwd = model.settings.cwd {
                BoardTitle(
                    root: cwd, path: board.path, busy: model.chat.isRunning, dropTarget: breadcrumbDrop,
                    onEnter: { board.enter($0) },
                    onDrop: { urls, target in drop(urls, into: target, workspace: workspace, actions: actions) },
                    targeted: { breadcrumbDrop = $0 }
                )
                .frame(maxWidth: max(240, min(560, width - 56 - (narrow ? 0 : 300))), alignment: .leading)
                .padding(.leading, 28)
                .padding(.top, 22)
            }
            BoardControls(camera: camera, loading: board.loading, enabled: model.settings.cwd != nil) {
                board.refresh()
            } reveal: {
                actions.reveal(board.path)
            }
            .frame(maxWidth: .infinity, alignment: narrow ? .leading : .trailing)
            .padding(.leading, narrow ? 24 : 16)
            .padding(.trailing, 16)
            .padding(.top, narrow && model.settings.cwd != nil ? 132 : 16)
            VStack(spacing: 10) {
                Spacer()
                if !board.fresh.isEmpty && camera.userMoved && board.viewing == nil {
                    Button("\(board.fresh.count) new \(board.fresh.count == 1 ? "file" : "files") · show") {
                        camera.fit(animated: true)
                    }
                    .glassButton(prominent: true, tint: Brand.ember)
                    .foregroundStyle(Brand.onEmber)
                }
                if let toast = board.toast {
                    ToastView(toast: toast).transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.bottom, 20)
            .animation(.easeOut(duration: 0.2), value: board.toast)
            if let viewing = board.viewing {
                ViewerView(
                    entry: viewing, siblings: board.entries.filter { $0.kind != .folder }, workspace: workspace,
                    onStep: { next in
                        board.acknowledge(next.path)
                        board.viewing = next
                    },
                    onOpenWith: { actions.openWithDefaultApp(viewing.path) },
                    onClose: { board.viewing = nil }
                )
                .transition(.opacity.combined(with: .scale(scale: 0.98)))
            }
        }
        .animation(.easeOut(duration: 0.18), value: board.viewing?.path)
        .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { width = $0 }
        .sheet(item: $naming) { request in NameSheet(request: request) }
        .onChange(of: board.entries.count) { camera.follow() }
    }

    private func drop(_ urls: [URL], into target: String, workspace: Workspace, actions: BoardActions) {
        let paths = BoardDrop.paths(urls, workspace: workspace, board: model.board)
        guard !paths.isEmpty else { return }
        Task { await actions.move(paths, to: target) }
    }
}

// MARK: - Content

/// HTML pages first, as wide live cards; then the masonry columns of clippings.
struct BoardContent: View {
    let board: BoardModel
    let workspace: Workspace
    let actions: BoardActions
    let viewportWidth: CGFloat
    @State private var memory = Placement()
    @State private var dropTarget: String?

    final class Placement {
        var key = ""
        var placed: [String: Int] = [:]
    }

    var body: some View {
        let entries = board.entries
        let pages = entries.filter { $0.kind == .html }
        let grid = entries.filter { $0.kind != .html }
        let columns = BoardLayout.columnCount(entries: grid.count, viewportWidth: viewportWidth)
        let width =
            pages.isEmpty
            ? BoardLayout.boardWidth(columns: columns)
            : max(BoardLayout.boardWidth(columns: columns), min(1800, max(720, viewportWidth - 96)))
        let placement = placement(columns)
        VStack(alignment: .leading, spacing: 30) {
            ForEach(pages) { entry in
                HtmlCard(
                    entry: entry, workspace: workspace, width: width, fresh: board.fresh.contains(entry.path),
                    selected: board.selection.contains(entry.path), cut: isCut(entry)
                ) { actions.open(entry) }
                .modifier(ClippingInteraction(entry: entry, board: board, actions: actions, workspace: workspace, dropTarget: $dropTarget))
            }
            if !grid.isEmpty {
                HStack(alignment: .top, spacing: BoardLayout.gap) {
                    ForEach(Array(BoardLayout.distribute(grid, columns: columns, placed: &placement.placed).enumerated()), id: \.offset) {
                        index, column in
                        VStack(alignment: .leading, spacing: BoardLayout.spacing) {
                            ForEach(column) { entry in
                                ClippingView(
                                    entry: entry, workspace: workspace, fresh: board.fresh.contains(entry.path),
                                    selected: board.selection.contains(entry.path), cut: isCut(entry), dropActive: dropTarget == entry.path
                                )
                                .modifier(ClippingInteraction(entry: entry, board: board, actions: actions, workspace: workspace, dropTarget: $dropTarget))
                            }
                        }
                        .frame(width: BoardLayout.columnWidth, alignment: .leading)
                        .padding(.top, index % 2 == 1 ? BoardLayout.oddOffset : 0)
                    }
                }
            }
        }
        .frame(width: width, alignment: .leading)
    }

    /// Each clipping keeps its column while the folder and column count hold.
    private func placement(_ columns: Int) -> Placement {
        let key = "\(board.path):\(columns)"
        if memory.key != key {
            memory.key = key
            memory.placed = [:]
        }
        return memory
    }

    private func isCut(_ entry: DirEntry) -> Bool {
        board.clipboard?.cut == true && board.clipboard?.paths.contains(entry.path) == true
    }
}

/// Click selects (⌘ toggles, ⇧ extends), double-click opens, drag moves onto folders (or out
/// to Finder), right-click acts on the selection.
struct ClippingInteraction: ViewModifier {
    let entry: DirEntry
    let board: BoardModel
    let actions: BoardActions
    let workspace: Workspace
    @Binding var dropTarget: String?

    func body(content: Content) -> some View {
        content
            .onTapGesture {
                let flags = NSEvent.modifierFlags
                board.click(entry, command: flags.contains(.command), shift: flags.contains(.shift))
            }
            .simultaneousGesture(TapGesture(count: 2).onEnded { actions.open(entry) })
            .onDrag {
                if !board.selection.contains(entry.path) { board.select([entry.path]) }
                guard let url = try? workspace.absolute(entry.path) else { return NSItemProvider() }
                return NSItemProvider(object: url as NSURL)
            }
            .onDrop(
                of: entry.kind == .folder ? [.fileURL] : [],
                isTargeted: Binding(get: { dropTarget == entry.path }, set: { dropTarget = $0 ? entry.path : (dropTarget == entry.path ? nil : dropTarget) })
            ) { providers in
                BoardDrop.load(providers) { urls in
                    let paths = BoardDrop.paths(urls, workspace: workspace, board: board).filter { $0 != entry.path }
                    guard !paths.isEmpty else { return }
                    Task { await actions.move(paths, to: entry.path) }
                }
                return true
            }
            .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .named(BoardCamera.space)) }) { frame in
                BoardFrames.shared.frames[entry.path] = frame
            }
            .contextMenu { ItemMenu(entry: entry, board: board, actions: actions) }
            .accessibilityAction { actions.open(entry) }
            .accessibilityAction(named: "Rename") { actions.rename(entry) }
            .accessibilityAction(named: "Move to Trash") {
                board.select([entry.path])
                Task { await actions.trash() }
            }
    }
}

/// Clipping frames on the board, for arrow-key navigation.
@MainActor
final class BoardFrames {
    static let shared = BoardFrames()
    var frames: [String: CGRect] = [:]
}

/// Dropped file URLs that belong to the working folder, as board paths. A dragged item that is
/// part of the selection carries the whole selection with it.
enum BoardDrop {
    static func load(_ providers: [NSItemProvider], then: @escaping @MainActor ([URL]) -> Void) {
        let urls = Locked<[URL]>([])
        let group = DispatchGroup()
        for provider in providers where provider.canLoadObject(ofClass: URL.self) {
            group.enter()
            _ = provider.loadObject(ofClass: URL.self) { url, _ in
                if let url { urls.withLock { $0.append(url) } }
                group.leave()
            }
        }
        group.notify(queue: .main) {
            let loaded = urls.withLock { $0 }
            MainActor.assumeIsolated { then(loaded) }
        }
    }

    @MainActor
    static func paths(_ urls: [URL], workspace: Workspace, board: BoardModel) -> [String] {
        guard let root = workspace.rootPath else { return [] }
        let dropped = urls.compactMap { url -> String? in
            let path = (try? canonicalPath(url.path)) ?? url.path
            guard path.hasPrefix(root + "/") else { return nil }
            return String(path.dropFirst(root.count + 1))
        }
        if dropped.count == 1, board.selection.contains(dropped[0]) { return board.selectedEntries.map(\.path) }
        return dropped
    }
}

/// Empty board: click deselects, drag pans, right-click acts on the folder.
struct BoardBackdrop: View {
    let camera: BoardCamera
    let board: BoardModel
    let actions: BoardActions
    @State private var last: CGPoint?

    var body: some View {
        Color.clear
            .contentShape(Rectangle())
            .onTapGesture { board.clearSelection() }
            .gesture(
                DragGesture(minimumDistance: 4, coordinateSpace: .global)
                    .onChanged { value in
                        let previous = last ?? value.startLocation
                        camera.pan(by: CGSize(width: value.location.x - previous.x, height: value.location.y - previous.y))
                        last = value.location
                    }
                    .onEnded { _ in last = nil }
            )
            .contextMenu { FolderMenu(board: board, actions: actions) }
    }
}

/// Finder-style keys for the board (the hosted board is its own SwiftUI hierarchy, so its
/// focus and commands live here).
struct BoardKeyboard<Content: View>: View {
    let board: BoardModel
    let camera: BoardCamera
    let actions: BoardActions
    @ViewBuilder var content: Content
    @FocusState private var focused: Bool

    private var only: DirEntry? {
        let selected = board.selectedEntries
        return selected.count == 1 ? selected[0] : nil
    }

    var body: some View {
        content
            .focusable()
            .focusEffectDisabled()
            .focused($focused)
            .simultaneousGesture(TapGesture().onEnded { focused = true })
            .onCopyCommand { providers(cut: false) }
            .onCutCommand { providers(cut: true) }
            .onPasteCommand(of: [.fileURL]) { _ in Task { await actions.paste(into: board.path) } }
            .onCommand(#selector(NSResponder.selectAll(_:))) { board.selectAll() }
            .onExitCommand { board.clearSelection() }
            .onMoveCommand { direction in move(direction) }
            .onKeyPress(.return) {
                // Return renames, as in Finder.
                guard let only else { return .ignored }
                actions.rename(only)
                return .handled
            }
            .onKeyPress(.space) {
                guard let only else { return .ignored }
                actions.open(only)
                return .handled
            }
            .onKeyPress(keys: [.delete, .downArrow, .upArrow], phases: .down) { press in
                guard press.modifiers.contains(.command) else { return .ignored }
                switch press.key {
                case .delete: Task { await actions.trash() }
                case .downArrow: if let only { actions.open(only) }
                case .upArrow: if let parent = board.parent { board.enter(parent) }
                default: return .ignored
                }
                return .handled
            }
            .onKeyPress(characters: CharacterSet(charactersIn: "+=-0"), phases: .down) { press in
                guard press.modifiers.isEmpty else { return .ignored }
                switch press.characters {
                case "+", "=": camera.zoom(by: 1.2)
                case "-": camera.zoom(by: 1 / 1.2)
                default: camera.fit(animated: true)
                }
                return .handled
            }
            .onAppear { focused = true }
    }

    private func providers(cut: Bool) -> [NSItemProvider] {
        let paths = board.selectedEntries.map(\.path)
        guard !paths.isEmpty else { return [] }
        board.clipboard = (cut, paths)
        return actions.selectedPaths.compactMap { path in
            (try? actions.workspace.absolute(path)).map { NSItemProvider(object: $0 as NSURL) }
        }
    }

    /// The clipping nearest to the selected one in an arrow's direction, as on a grid.
    private func move(_ direction: MoveCommandDirection) {
        let frames = BoardFrames.shared.frames.filter { path, _ in board.entries.contains { $0.path == path } }
        guard !frames.isEmpty else { return }
        let from = frames.first { board.selection.contains($0.key) } ?? frames.min { ($0.value.minY, $0.value.minX) < ($1.value.minY, $1.value.minX) }!
        if board.selection.isEmpty {
            board.select([from.key])
            return
        }
        let center = CGPoint(x: from.value.midX, y: from.value.midY)
        var best: (path: String, score: CGFloat)?
        for (path, frame) in frames where path != from.key {
            let dx = frame.midX - center.x
            let dy = frame.midY - center.y
            let ahead: CGFloat
            let across: CGFloat
            switch direction {
            case .right: (ahead, across) = (dx, abs(dy))
            case .left: (ahead, across) = (-dx, abs(dy))
            case .down: (ahead, across) = (dy, abs(dx))
            case .up: (ahead, across) = (-dy, abs(dx))
            @unknown default: return
            }
            guard ahead >= 8 else { continue }
            let score = ahead + across * 2.5
            if best == nil || score < best!.score { best = (path, score) }
        }
        if let best { board.select([best.path]) }
    }
}

// MARK: - Menus

/// The right-click menu for a clipping: it acts on the selection when the clipping is part of
/// it, otherwise on the clipping alone (selecting it first, as an explorer does).
struct ItemMenu: View {
    let entry: DirEntry
    let board: BoardModel
    let actions: BoardActions

    private func targeting() {
        if !board.selection.contains(entry.path) { board.select([entry.path]) }
    }

    var body: some View {
        let targets = board.selection.contains(entry.path) ? board.selectedEntries : [entry]
        let single = targets.count == 1 ? targets[0] : nil
        let folders = board.entries.filter { $0.kind == .folder && !targets.map(\.path).contains($0.path) }
        if let single {
            Button(single.kind == .folder ? "Open Folder" : "Open", systemImage: single.kind == .folder ? "folder" : "doc") { actions.open(single) }
            if single.kind != .folder {
                Button("Open With Default App", systemImage: "arrow.up.forward.app") { actions.openWithDefaultApp(single.path) }
            }
            Button("Show in Finder", systemImage: "folder.badge.gearshape") { actions.reveal(single.path) }
            Divider()
        }
        Button("Cut", systemImage: "scissors") {
            targeting()
            actions.copy(cut: true)
        }
        Button("Copy", systemImage: "doc.on.doc") {
            targeting()
            actions.copy(cut: false)
        }
        if let single, single.kind == .folder {
            Button("Paste Into Folder", systemImage: "doc.on.clipboard") { Task { await actions.paste(into: single.path) } }
                .disabled(board.clipboard == nil)
        }
        if let single {
            Button("Rename…", systemImage: "pencil") { actions.rename(single) }
        }
        Menu("Move To", systemImage: "folder") {
            if let parent = board.parent {
                Button("Parent Folder") {
                    targeting()
                    Task { await actions.move(targets.map(\.path), to: parent) }
                }
            }
            ForEach(folders) { folder in
                Button(folder.name) {
                    targeting()
                    Task { await actions.move(targets.map(\.path), to: folder.path) }
                }
            }
            if board.parent == nil && folders.isEmpty { Text("No other folders here") }
        }
        Divider()
        Button("Compress to .zip…", systemImage: "archivebox") {
            targeting()
            actions.compress()
        }
        if let single, single.kind == .archive {
            Button("Extract", systemImage: "shippingbox.and.arrow.backward") { Task { await actions.extract(single) } }
        }
        if let single {
            Button("Copy Path", systemImage: "link") { actions.copyPath(single) }
        }
        Divider()
        Button(targets.count > 1 ? "Move \(targets.count) Items to Trash" : "Move to Trash", systemImage: "trash", role: .destructive) {
            targeting()
            Task { await actions.trash() }
        }
    }
}

/// The right-click menu for empty board: acts on the folder on screen.
struct FolderMenu: View {
    let board: BoardModel
    let actions: BoardActions

    var body: some View {
        Button("New File…", systemImage: "doc.badge.plus") { actions.newFile() }
        Button("New Folder…", systemImage: "folder.badge.plus") { actions.newFolder() }
        Divider()
        Button("Paste", systemImage: "doc.on.clipboard") { Task { await actions.paste(into: board.path) } }
            .disabled(board.clipboard == nil)
        Button("Select All", systemImage: "checkmark.circle") { board.selectAll() }
        Divider()
        Button("Refresh", systemImage: "arrow.clockwise") { board.refresh() }
        Button("Show This Folder in Finder", systemImage: "folder") { actions.reveal(board.path) }
    }
}

// MARK: - Chrome

/// The signature label: the folder's name in Bodoni on a torn slate strip, with a breadcrumb in
/// mono beneath (each segment is a drop target), tilted by hand. Legible over any part of the statue.
struct BoardTitle: View {
    let root: String
    let path: String
    let busy: Bool
    let dropTarget: String?
    var onEnter: (String) -> Void
    var onDrop: ([URL], String) -> Void
    var targeted: (String?) -> Void

    private var rootName: String { URL(filePath: root).lastPathComponent }
    private var segments: [String] { path.isEmpty ? [] : path.split(separator: "/").map(String.init) }

    var body: some View {
        // Hugs the folder name; truncates only when the board has no room for all of it.
        ViewThatFits(in: .horizontal) {
            label.fixedSize()
            label.frame(maxWidth: .infinity, alignment: .leading)
        }
        .rotationEffect(.degrees(-0.8), anchor: .topLeading)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Working folder")
    }

    private var label: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(segments.last ?? rootName)
                .font(Brand.display(34))
                .lineLimit(1)
            HStack(spacing: 2) {
                if segments.isEmpty {
                    Text(Brand.displayPath(root)).lineLimit(1).truncationMode(.head).textSelection(.enabled)
                } else {
                    crumb(rootName, target: "", last: false)
                    ForEach(Array(segments.enumerated()), id: \.offset) { index, segment in
                        Text("/").opacity(0.6)
                        crumb(segment, target: segments[...index].joined(separator: "/"), last: index == segments.count - 1)
                    }
                }
                if busy {
                    WorkingDot().padding(.leading, 8)
                    Text("agent working")
                }
            }
            .font(Brand.mono(11.5))
            .opacity(0.9)
        }
        .foregroundStyle(Brand.onSlate)
        .padding(.horizontal, 24)
        .padding(.vertical, 16)
        .paperBacking(Brand.slateDeep, variant: 2, bleed: 0)
    }

    private func crumb(_ title: String, target: String, last: Bool) -> some View {
        Button(title) { onEnter(target) }
            .buttonStyle(.plain)
            .fontWeight(last ? .semibold : .regular)
            .padding(.horizontal, 4)
            .padding(.vertical, 2)
            .background(dropTarget == target ? Color.white.opacity(0.3) : .clear, in: RoundedRectangle(cornerRadius: 4))
            .onDrop(
                of: [.fileURL],
                isTargeted: Binding(get: { dropTarget == target }, set: { targeted($0 ? target : nil) })
            ) { providers in
                BoardDrop.load(providers) { onDrop($0, target) }
                return true
            }
            .accessibilityAddTraits(last ? .isSelected : [])
    }
}

/// The ember pulse: something is running.
struct WorkingDot: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false

    var body: some View {
        Circle()
            .fill(Brand.ember)
            .frame(width: 6, height: 6)
            .opacity(pulse ? 0.35 : 1)
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.8).repeatForever(autoreverses: true), value: pulse)
            .onAppear { pulse = true }
    }
}

/// Floating controls over the statue: glass, the specific effect it is for.
struct BoardControls: View {
    let camera: BoardCamera
    let loading: Bool
    let enabled: Bool
    var refresh: () -> Void
    var reveal: () -> Void

    var body: some View {
        HStack(spacing: 2) {
            Button("Refresh", systemImage: "arrow.clockwise", action: refresh)
                .help("Refresh")
                .symbolEffect(.rotate, isActive: loading)
            Divider().frame(height: 16).padding(.horizontal, 4)
            Button("Zoom Out", systemImage: "minus") { camera.zoom(by: 1 / 1.2) }
                .help("Zoom out (-)")
            Text("\(Int((camera.zoom * 100).rounded()))%")
                .font(Brand.mono(11))
                .foregroundStyle(.secondary)
                .monospacedDigit()
                .frame(width: 40)
            Button("Zoom In", systemImage: "plus") { camera.zoom(by: 1.2) }
                .help("Zoom in (+)")
            Button("Fit to Window", systemImage: "arrow.up.left.and.down.right.magnifyingglass") { camera.fit(animated: true) }
                .help("Fit to window (0)")
            Divider().frame(height: 16).padding(.horizontal, 4)
            Button("Show in Finder", systemImage: "folder", action: reveal)
                .help("Show this folder in Finder")
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
        .disabled(!enabled)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .glassSurface(in: Capsule())
    }
}

/// What the board says when there is nothing to show: no folder, loading, failure or empty.
struct BoardState: View {
    let board: BoardModel
    let hasFolder: Bool
    var choose: () -> Void

    var body: some View {
        Group {
            if !hasFolder {
                card(BrandEmptyState(title: "Pick a folder to pin", description: Text("Everything inside it appears here, and updates while the agent works.")) {
                    Button("Choose Folder…", action: choose).glassButton(prominent: true, tint: Brand.tint)
                })
            } else if let error = board.error {
                card(BrandEmptyState(title: "Can't read this folder", description: Text(error)) {
                    Button("Try Again") { board.refresh() }
                })
            } else if board.loading && board.listing == nil {
                Text("Reading folder…").font(Brand.mono(12)).foregroundStyle(Brand.ink.opacity(0.7))
                    .padding(.horizontal, 14).padding(.vertical, 8).paperBacking(variant: 4, bleed: 4)
            } else {
                card(BrandEmptyState(title: "Nothing pinned yet", description: Text("Files the agent creates in this folder will drop onto the board.")))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func card(_ content: some View) -> some View {
        content.foregroundStyle(Brand.ink).frame(maxWidth: 360).paperBacking(variant: 4, bleed: 12)
    }
}

struct ToastView: View {
    let toast: BoardModel.Toast

    var body: some View {
        Label(toast.message, systemImage: toast.failed ? "exclamationmark.triangle.fill" : "checkmark.circle")
            .foregroundStyle(toast.failed ? AnyShapeStyle(.red) : AnyShapeStyle(.primary))
            .padding(.horizontal, 16)
            .padding(.vertical, 9)
            .glassSurface(in: Capsule())
            .accessibilityAddTraits(.updatesFrequently)
    }
}
