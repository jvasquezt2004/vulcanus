import AppKit
import SwiftUI
import UniformTypeIdentifiers
import VulcanusCore

/// The working folder as a live board on the empty side of the studio photograph of Vulcan: a
/// pannable, zoomable surface of cards with explorer behavior, a viewer, and the folder's title.
struct BoardColumn: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    private var reduceMotion: Bool { Motion.reduced(systemReduceMotion) }
    @State private var camera = BoardCamera()
    @State private var naming: NameRequest?
    @State private var breadcrumbDrop: String?
    @State private var width: CGFloat = 800
    /// Bottom of the floating controls, so a narrow board keeps its content below them.
    @State private var controlsBottom: CGFloat = 0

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
                ZoomCanvas(
                    camera: camera, zoom: camera.zoom,
                    backdrop: BoardBackdrop(camera: camera, board: board, actions: actions),
                    content: BoardContent(camera: camera, board: board, workspace: workspace, actions: actions, viewportWidth: camera.viewport.width),
                    wrap: { root in
                        AnyView(BoardKeyboard(board: board, camera: camera, actions: actions) { root }.environment(model))
                    }
                )
                // A new folder starts fitted, whatever the person did with the last one: right away
                // with Reduce Motion, otherwise once the dive into it has played.
                .onChange(of: board.navigations) {
                    if !reduceMotion { camera.settle(after: Motion.s(0.55)) }
                }
                .onChange(of: board.path) {
                    if reduceMotion { camera.fit() }
                }
                // A new size or order shows the whole board again once the cards have moved.
                .onChange(of: "\(board.density.rawValue):\(board.sort.rawValue)") {
                    camera.settle(after: reduceMotion ? 0 : Motion.s(0.45))
                }
            } else {
                BoardState(board: board, hasFolder: model.settings.cwd != nil) { model.chooseWorkingFolder() }
            }
            if let cwd = model.settings.cwd {
                BoardTitle(
                    root: cwd, path: board.path, busy: model.chat.isRunning, dropTarget: breadcrumbDrop, crumbTarget: board.crumbTarget,
                    onEnter: { board.enter($0) },
                    onDrop: { urls, target in drop(urls, into: target, workspace: workspace, actions: actions) },
                    targeted: { breadcrumbDrop = $0 }
                )
                .frame(maxWidth: max(240, min(560, width - 56 - (narrow ? 0 : 300))), alignment: .leading)
                .padding(.leading, 28)
                .padding(.top, 22)
                // The label changes with the dive instead of cutting ahead of it.
                .animation(reduceMotion ? .easeInOut(duration: 0.2) : .timingCurve(0.2, 0.7, 0.2, 1, duration: Motion.s(0.5)), value: board.path)
            }
            BoardControls(camera: camera, board: board, loading: board.loading, enabled: model.settings.cwd != nil) {
                board.refresh()
            } reveal: {
                actions.reveal(board.path)
            }
            .frame(maxWidth: .infinity, alignment: narrow ? .leading : .trailing)
            .padding(.leading, narrow ? 24 : 16)
            .padding(.trailing, 16)
            .padding(.top, narrow && model.settings.cwd != nil ? 132 : 16)
            .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .named("boardColumn")).maxY }) { controlsBottom = $0 }
            VStack(spacing: 10) {
                Spacer()
                if !board.fresh.isEmpty && camera.userMoved && board.viewing == nil {
                    Button("\(board.fresh.count) new \(board.fresh.count == 1 ? "file" : "files") · show") {
                        camera.fit(animated: !reduceMotion)
                    }
                    .glassButton(prominent: true, tint: Brand.ember)
                    .foregroundStyle(Brand.onEmber)
                }
                if let toast = board.toast {
                    ToastView(toast: toast).transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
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
        .coordinateSpace(.named("boardColumn"))
        .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { width = $0 }
        .onChange(of: narrow ? controlsBottom : 0, initial: true) { _, bottom in
            // The controls sit under the title on a narrow board; the clippings start below both.
            camera.topInset = max(BoardCamera.defaultTopInset, bottom + 18)
        }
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
    let camera: BoardCamera
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    private var reduceMotion: Bool { Motion.reduced(systemReduceMotion) }
    let board: BoardModel
    let workspace: Workspace
    let actions: BoardActions
    let viewportWidth: CGFloat
    @State private var memory = Placement()
    @State private var dropTarget: String?
    /// VoiceOver focus, moved to the first item when a folder opens.
    @AccessibilityFocusState private var focused: String?

    final class Placement {
        var key = ""
        var placed: [String: Int] = [:]
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            folder
                .id(board.path)
                .transition(FolderPassage.transition(deeper: board.passage.deeper, anchor: passageAnchor, reduceMotion: reduceMotion))
        }
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .timingCurve(0.2, 0.7, 0.2, 1, duration: Motion.s(0.5)), value: board.path)
        .onChange(of: board.path) { _, path in
            // Say where we are, then put VoiceOver on the first item (after the dive has played).
            let name = path.isEmpty ? "Working folder" : String(path.split(separator: "/").last ?? "")
            let count = board.entries.count
            AccessibilityNotification.Announcement("\(name), \(count) \(count == 1 ? "item" : "items")").post()
            let first = board.entries.first?.path
            Task {
                try? await Task.sleep(for: .seconds(Motion.s(0.55)))
                focused = first
            }
        }
    }

    /// The passage's point on the board itself (card frames include the canvas padding).
    private var passageAnchor: CGPoint? {
        board.passage.anchor.map { CGPoint(x: $0.x - BoardCamera.sideInset, y: $0.y - BoardCamera.contentTop) }
    }

    /// How a card is being carried: following a live drag, or parked where it was dropped.
    private func dragState(_ entry: DirEntry) -> ClippingView.Carry? {
        if let live = board.live, live.paths.contains(entry.path) {
            return .init(offset: live.translation, lifted: true, velocity: live.velocity)
        }
        if let parked = board.parked[entry.path] { return .init(offset: parked, lifted: parked != .zero || board.departures[entry.path] == nil, velocity: 0) }
        return nil
    }

    private func zIndex(_ entry: DirEntry) -> Double {
        if board.live?.paths.contains(entry.path) == true { return 5 }
        switch board.departures[entry.path] {
        case .into: return 3
        case .trash, .away: return -1
        case nil: return 0
        }
    }

    /// How a clipping leaves, as the action that removes it recorded.
    private func exit(_ entry: DirEntry) -> ClippingPassage.Exit {
        switch board.departures[entry.path] {
        case .trash: return .fall
        case .into(let folder):
            guard let from = BoardFrames.shared.center(entry.path), let to = BoardFrames.shared.center(folder) else { return .fade }
            // From where the card was dropped, when it was carried there.
            let carried = board.parked[entry.path] ?? .zero
            return .fly(CGSize(width: to.x - from.x - carried.width, height: to.y - from.y - carried.height))
        case .away, nil: return .fade
        }
    }

    @ViewBuilder private var folder: some View {
        let entries = board.entries
        let density = board.density
        // Columns are counted within the photograph's empty side, so the cards stop short of Vulcan.
        let columns = BoardLayout.columnCount(entries: entries.count, viewportWidth: viewportWidth * 0.66, density: density)
        let placement = placement(columns)
        if !entries.isEmpty {
            let tones = Brand.folderTones(for: entries.filter { $0.kind == .folder }.map(\.name))
            // Board order, each card with its column: rows interleave so a wide card is placed after
            // the cards above it in both of its columns.
            let arranged = BoardLayout.distribute(entries, columns: columns, placed: &placement.placed, density: density)
            let slots = arranged.enumerated()
                .flatMap { index, column in column.enumerated().map { (row: $0.offset, column: index, entry: $0.element) } }
                .sorted { ($0.row, $0.column) < ($1.row, $1.column) }
                .map { (column: $0.column, entry: $0.entry) }
            MasonryLayout(columns: columns, density: density) {
                ForEach(slots, id: \.entry.path) { slot in
                    let entry = slot.entry
                    ClippingView(
                        entry: entry, workspace: workspace, fresh: board.fresh.contains(entry.path),
                        selected: board.selection.contains(entry.path), cut: isCut(entry), dropActive: dropTarget == entry.path,
                        writing: board.writing.contains(entry.path), bump: board.bumps[entry.path] ?? 0, toneIndex: tones[entry.name],
                        drag: dragState(entry)
                    )
                    .modifier(ClippingInteraction(entry: entry, board: board, actions: actions, workspace: workspace, camera: camera, dropTarget: $dropTarget))
                    .accessibilityFocused($focused, equals: entry.path)
                    .layoutValue(key: MasonryLayout.Column.self, value: slot.column)
                    .layoutValue(key: MasonryLayout.Span.self, value: BoardLayout.span(entry.kind))
                    .layoutValue(key: MasonryLayout.Pinned.self, value: board.positions[entry.path])
                    .transition(ClippingPassage.transition(exit(entry), reduceMotion: reduceMotion))
                    // A card flying into a folder passes over the others; one falling or fading
                    // goes under the neighbour sliding into its place.
                    .zIndex(zIndex(entry))
                }
            }
            .environment(\.boardDensity, density)
            // Cards that change place, size or order glide there; arrivals and departures open
            // and close their gap.
            .animation(
                reduceMotion ? .easeInOut(duration: 0.2) : .spring(duration: Motion.s(0.5), bounce: 0.12),
                value: slots.map { "\($0.column):\($0.entry.path)" } + [density.rawValue, board.sort.rawValue]
                    + board.positions.sorted { $0.key < $1.key }.map { "\($0.key)@\(Int($0.value.x)),\(Int($0.value.y))" })
        }
    }

    /// "As it happens", each clipping keeps its column while the folder, size and column count hold
    /// (a new file lands on top of a column without shoving the rest). Strict orders are laid out
    /// fresh every time, so the order always holds.
    private func placement(_ columns: Int) -> Placement {
        let key = "\(board.path):\(columns):\(board.density.rawValue):\(board.sort.rawValue)"
        if memory.key != key || board.sort != .live {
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
    let camera: BoardCamera
    @Binding var dropTarget: String?
    /// Spring-loading: holding a file over a folder opens it, as in Finder.
    @State private var springLoad: Task<Void, Never>?

    func body(content: Content) -> some View {
        content
            .onTapGesture {
                let flags = NSEvent.modifierFlags
                board.click(entry, command: flags.contains(.command), shift: flags.contains(.shift))
            }
            .simultaneousGesture(TapGesture(count: 2).onEnded { actions.open(entry) })
            // Dragging moves the cards themselves: on the board they follow the pointer, a folder or
            // breadcrumb under them lights up, and they land where they are dropped (placed by hand,
            // or moved into the folder). Leaving the board hands the drag to the system (Finder).
            .gesture(
                DragGesture(minimumDistance: 4, coordinateSpace: .named(BoardCamera.space))
                    .onChanged { value in dragChanged(value) }
                    .onEnded { value in dragEnded(value) }
            )
            .pointerStyle(board.live != nil ? .grabActive : .grabIdle)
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
            .onChange(of: dropTarget == entry.path) { _, targeted in
                springLoad?.cancel()
                // Spring-loading is for system drags (from Finder); a card carried on the board would
                // vanish with the folder it came from.
                guard targeted, entry.kind == .folder, board.live == nil else { return }
                springLoad = Task {
                    try? await Task.sleep(for: .seconds(0.9))
                    guard !Task.isCancelled, dropTarget == entry.path else { return }
                    dropTarget = nil
                    actions.open(entry)
                }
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

extension ClippingInteraction {
    private func dragChanged(_ value: DragGesture.Value) {
        if board.live == nil {
            if !board.selection.contains(entry.path) { board.select([entry.path]) }
            let paths = board.selectedEntries.map(\.path).filter { BoardFrames.shared.frames[$0] != nil }
            board.live = BoardModel.LiveDrag(paths: paths.isEmpty ? [entry.path] : paths, translation: .zero, velocity: 0)
        }
        guard var live = board.live else { return }
        live.translation = value.translation
        live.velocity = value.velocity.width
        board.live = live
        // Off the board: the system takes over, so the files can go to Finder or another app.
        if let window = camera.windowRect(), let pointer = camera.windowPoint(fromBoard: value.location), !window.insetBy(dx: -2, dy: -2).contains(pointer) {
            let urls = live.paths.compactMap { try? workspace.absolute($0) }
            board.dragging = live.paths
            board.live = nil
            dropTarget = nil
            board.crumbTarget = nil
            camera.beginSystemDrag(urls)
            return
        }
        let target = folder(at: value.location, excluding: live.paths)
        if dropTarget != target { dropTarget = target }
        let crumb = target == nil ? camera.windowPoint(fromBoard: value.location).flatMap(BoardFrames.shared.crumb(at:)) : nil
        if board.crumbTarget != crumb { board.crumbTarget = crumb }
    }

    private func dragEnded(_ value: DragGesture.Value) {
        guard let live = board.live else { return }
        let paths = live.paths
        let target = dropTarget
        let crumb = board.crumbTarget
        dropTarget = nil
        board.crumbTarget = nil
        let parentOf = { (path: String) in path.contains("/") ? String(path[..<path.lastIndex(of: "/")!]) : "" }
        if let destination = target ?? crumb, destination != board.path || paths.contains(where: { parentOf($0) != destination }) {
            // Into a folder: the cards leave from where they were dropped.
            for path in paths { board.parked[path] = live.translation }
            board.live = nil
            Task {
                if await actions.move(paths, to: destination) == nil {
                    withAnimation(.spring(duration: 0.4, bounce: 0.2)) { for path in paths { board.parked[path] = nil } }
                }
            }
            return
        }
        // On empty board: placed by hand where they landed, without a jump.
        var origins: [String: CGPoint] = [:]
        for path in paths {
            guard let frame = BoardFrames.shared.frames[path] else { continue }
            origins[path] = CGPoint(
                x: frame.minX + live.translation.width - BoardCamera.sideInset, y: frame.minY + live.translation.height - BoardCamera.contentTop)
        }
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) {
            board.place(origins)
            board.live = nil
            for path in paths { board.parked[path] = .zero }
        }
        // …then they settle down from the lift.
        DispatchQueue.main.async {
            withAnimation(.spring(duration: 0.35, bounce: 0.3)) { for path in paths { board.parked[path] = nil } }
        }
    }

    /// The folder card under a board point, if it is not one of the cards being dragged.
    private func folder(at point: CGPoint, excluding paths: [String]) -> String? {
        board.entries.first { candidate in
            candidate.kind == .folder && !paths.contains(candidate.path) && (BoardFrames.shared.frames[candidate.path]?.contains(point) ?? false)
        }?.path
    }
}

/// Clipping frames on the board, for arrow-key navigation and for motion that starts or ends at
/// a card. Frames of folders left behind are remembered, so coming back out zooms to the right card.
@MainActor
final class BoardFrames {
    static let shared = BoardFrames()
    var frames: [String: CGRect] = [:]
    private(set) var remembered: [String: [String: CGRect]] = [:]
    /// Breadcrumb segments in window coordinates (their folder → frame), for live drags.
    var crumbs: [String: CGRect] = [:]

    func crumb(at point: CGPoint) -> String? {
        crumbs.first { $0.value.contains(point) }?.key
    }

    func remember(_ folder: String) {
        if !frames.isEmpty { remembered[folder] = frames }
    }

    func center(_ path: String) -> CGPoint? {
        frames[path].map { CGPoint(x: $0.midX, y: $0.midY) }
    }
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
        // A drag from the board carries everything that was selected when it began; it is read once.
        let dragging = board.dragging
        board.dragging = []
        if dropped.count == 1, dragging.contains(dropped[0]) { return dragging }
        if dropped.count == 1, board.selection.contains(dropped[0]) { return board.selectedEntries.map(\.path) }
        return dropped
    }
}

/// Empty board: click deselects, drag draws a selection box (⇧ or ⌘ adds to the selection),
/// ⌥-drag pans, right-click acts on the folder.
struct BoardBackdrop: View {
    let camera: BoardCamera
    let board: BoardModel
    let actions: BoardActions
    @State private var last: CGPoint?
    @State private var targeted = false
    /// The selection box, in document coordinates, while dragging.
    @State private var marquee: CGRect?
    /// The selection when the box started (kept when adding with ⇧ or ⌘).
    @State private var base: Set<String> = []
    @State private var panning = false
    /// Where the backdrop sits in the window, to turn the gesture's window points into its own.
    @State private var origin: CGPoint = .zero

    var body: some View {
        Color.clear
            .contentShape(Rectangle())
            .onTapGesture { board.clearSelection() }
            .overlay(alignment: .topLeading) {
                if let marquee {
                    Rectangle()
                        .fill(Brand.tint.opacity(0.12))
                        .strokeBorder(Brand.tint.opacity(0.8), lineWidth: 1)
                        .frame(width: marquee.width, height: marquee.height)
                        .offset(x: marquee.minX, y: marquee.minY)
                        .allowsHitTesting(false)
                }
            }
            .gesture(
                // Window coordinates: panning moves the backdrop under the pointer.
                DragGesture(minimumDistance: 4, coordinateSpace: .global)
                    .onChanged { value in
                        if marquee == nil && last == nil {
                            // Decided once per drag: ⌥ pans, anything else selects.
                            panning = NSEvent.modifierFlags.contains(.option)
                            let flags = NSEvent.modifierFlags
                            base = flags.contains(.shift) || flags.contains(.command) ? board.selection : []
                        }
                        if panning {
                            let previous = last ?? value.startLocation
                            camera.pan(by: CGSize(width: value.location.x - previous.x, height: value.location.y - previous.y))
                            // Panning moves the document under the pointer; track in screen terms.
                            last = value.location
                        } else {
                            let start = CGPoint(x: value.startLocation.x - origin.x, y: value.startLocation.y - origin.y)
                            let now = CGPoint(x: value.location.x - origin.x, y: value.location.y - origin.y)
                            select(in: CGRect(from: start, to: now))
                        }
                    }
                    .onEnded { _ in
                        last = nil
                        marquee = nil
                        panning = false
                    }
            )
            .onGeometryChange(for: CGPoint.self, of: { $0.frame(in: .global).origin }) { origin = $0 }
            .contextMenu { FolderMenu(board: board, actions: actions) }
            // Files dropped on empty board: cards of this folder are placed there by hand (purely
            // visual; the files stay put); files from elsewhere (a folder that sprang open, Finder)
            // move into the folder on screen.
            .onDrop(of: [.fileURL], isTargeted: $targeted) { providers, location in
                let anchor = board.dragAnchor
                board.dragAnchor = nil
                BoardDrop.load(providers) { urls in
                    let here = board.path
                    let parentOf = { (path: String) in path.contains("/") ? String(path[..<path.lastIndex(of: "/")!]) : "" }
                    let paths = BoardDrop.paths(urls, workspace: actions.workspace, board: board)
                    let local = paths.filter { path in parentOf(path) == here && board.entries.contains { $0.path == path } }
                    place(local, droppedAt: location, anchor: anchor)
                    let incoming = paths.filter { path in parentOf(path) != here && here != path && !here.hasPrefix(path + "/") }
                    guard !incoming.isEmpty else { return }
                    Task { await actions.move(incoming, to: here) }
                }
                return true
            }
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
            .onKeyPress(characters: CharacterSet(charactersIn: "123"), phases: .down) { press in
                guard press.modifiers == .command, let density = BoardDensity.allCases.first(where: { String($0.key) == press.characters })
                else { return .ignored }
                board.density = density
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

extension BoardBackdrop {
    /// Moves the dragged cards so the one grabbed is centred under the drop point; the others keep
    /// their places relative to it.
    private func place(_ paths: [String], droppedAt location: CGPoint, anchor: String?) {
        let frames = BoardFrames.shared.frames
        let lead = anchor.flatMap { paths.contains($0) ? $0 : nil } ?? paths.first
        guard let lead, let grabbed = frames[lead] else { return }
        let drop = camera.boardPoint(fromDocument: location)
        let delta = CGPoint(x: drop.x - grabbed.midX, y: drop.y - grabbed.midY)
        // Card frames are measured on the padded board; positions are in the masonry's own space.
        var origins: [String: CGPoint] = [:]
        for path in paths {
            guard let frame = frames[path] else { continue }
            origins[path] = CGPoint(x: frame.minX + delta.x - BoardCamera.sideInset, y: frame.minY + delta.y - BoardCamera.contentTop)
        }
        board.place(origins)
    }

    /// Selects every clipping the box touches, on top of the selection it started from.
    private func select(in box: CGRect) {
        marquee = box
        let start = camera.boardPoint(fromDocument: box.origin)
        let end = camera.boardPoint(fromDocument: CGPoint(x: box.maxX, y: box.maxY))
        let area = CGRect(from: start, to: end)
        let visible = Set(board.entries.map(\.path))
        let touched = BoardFrames.shared.frames.filter { path, frame in visible.contains(path) && frame.intersects(area) }.map(\.key)
        let next = base.union(touched)
        if next != board.selection { board.select(Array(next)) }
    }
}

extension CGRect {
    init(from a: CGPoint, to b: CGPoint) {
        self.init(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(b.x - a.x), height: abs(b.y - a.y))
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
        Button("Tidy Up", systemImage: "square.grid.3x3") { board.tidyUp() }
            .disabled(!board.hasHandPlacement)
        Divider()
        Button("Refresh", systemImage: "arrow.clockwise") { board.refresh() }
        Button("Show This Folder in Finder", systemImage: "folder") { actions.reveal(board.path) }
    }
}

// MARK: - Chrome

/// The folder's name set large in Funnel Display straight on the studio backdrop, with its path as
/// a mono breadcrumb beneath (each segment is a drop target). It sits on the photo's empty side.
struct BoardTitle: View {
    let root: String
    let path: String
    let busy: Bool
    let dropTarget: String?
    /// A breadcrumb under a live drag on the board.
    var crumbTarget: String? = nil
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
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Working folder")
    }

    private var label: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(segments.last ?? rootName)
                .font(Brand.display(46))
                .tracking(-1.2)
                .lineLimit(1)
                .contentTransition(.opacity)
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
            .font(Brand.mono(12))
            .foregroundStyle(Brand.ink.opacity(0.74))
            .padding(.leading, 2)
        }
        .foregroundStyle(Brand.ink)
        .padding(.vertical, 4)
    }

    private func crumb(_ title: String, target: String, last: Bool) -> some View {
        Button(title) { onEnter(target) }
            .buttonStyle(.plain)
            .fontWeight(last ? .semibold : .regular)
            .foregroundStyle(last ? Brand.ink : Brand.ink.opacity(0.74))
            .padding(.horizontal, 4)
            .padding(.vertical, 2)
            .background(dropTarget == target || crumbTarget == target ? Brand.tint.opacity(0.22) : .clear, in: RoundedRectangle(cornerRadius: 5))
            .background(WindowFrameProbe { BoardFrames.shared.crumbs[target] = $0 })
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
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    private var reduceMotion: Bool { Motion.reduced(systemReduceMotion) }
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

/// Floating controls over the statue, in two glass clusters that read as one group: how the
/// folder is arranged (refresh, order, size) and how it is viewed (zoom, fit, Finder).
struct BoardControls: View {
    let camera: BoardCamera
    let board: BoardModel
    let loading: Bool
    let enabled: Bool
    var refresh: () -> Void
    var reveal: () -> Void

    var body: some View {
        // Side by side when there is room, stacked on a narrow board.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                arrange
                view
            }
            VStack(alignment: .leading, spacing: 8) {
                arrange
                view
            }
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
        .disabled(!enabled)
        .glassGroup(spacing: 8)
    }

    /// Refresh, order and size.
    private var arrange: some View {
            HStack(spacing: 2) {
                Button("Refresh", systemImage: "arrow.clockwise", action: refresh)
                    .help("Refresh")
                    .symbolEffect(.rotate, isActive: loading)
                Menu {
                    Button("Tidy Up", systemImage: "square.grid.3x3") { board.tidyUp() }
                        .disabled(!board.hasHandPlacement)
                    Divider()
                    Picker("Order", selection: Binding(get: { board.sort }, set: { board.sort = $0 })) {
                        ForEach(BoardSort.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.inline)
                } label: {
                    Label("Order: \(board.sort.title)", systemImage: "arrow.up.arrow.down")
                }
                .menuIndicator(.hidden)
                .fixedSize()
                .help("Order: \(board.sort.title)")
                Picker("Size", selection: Binding(get: { board.density }, set: { board.density = $0 })) {
                    ForEach(BoardDensity.allCases) { density in
                        Label(density.title, systemImage: density.symbol).tag(density)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
                .help("Clipping size (⌘1, ⌘2, ⌘3)")
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .glassSurface(in: Capsule())
    }

    /// Zoom, fit and Finder.
    private var view: some View {
            HStack(spacing: 2) {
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
                    .padding(.horizontal, 14).padding(.vertical, 8).cardBacking(radius: 12)
            } else {
                card(BrandEmptyState(title: "Nothing pinned yet", description: Text("Files the agent creates in this folder will drop onto the board.")))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func card(_ content: some View) -> some View {
        content.foregroundStyle(Brand.ink).frame(maxWidth: 380).cardBacking(radius: 26)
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

/// Reports its frame in window coordinates whenever it is laid out (for hit-testing live drags
/// against views outside the board's own hierarchy).
struct WindowFrameProbe: NSViewRepresentable {
    var report: (CGRect) -> Void

    func makeNSView(context: Context) -> ProbeView { ProbeView(report: report) }
    func updateNSView(_ view: ProbeView, context: Context) { view.report = report }

    final class ProbeView: NSView {
        var report: (CGRect) -> Void
        init(report: @escaping (CGRect) -> Void) {
            self.report = report
            super.init(frame: .zero)
        }
        required init?(coder: NSCoder) { fatalError() }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
        override func layout() {
            super.layout()
            report(convert(bounds, to: nil))
        }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            report(convert(bounds, to: nil))
        }
    }
}
