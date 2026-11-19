import AppKit
import Observation
import SwiftUI

/// Where the board's camera is: the visible origin, the zoom, and whether the person has taken
/// over the view. Drives the grid and the "show new files" button.
///
/// Zoom is applied in SwiftUI (`scaleEffect`), not with `NSScrollView` magnification: SwiftUI's
/// hover and click hit-testing inside a magnified scroll view does not follow the scale, so
/// clippings would answer for their neighbors. The scroll view only scrolls.
@MainActor
@Observable
final class BoardCamera {
    static let minZoom: CGFloat = 0.25
    static let maxZoom: CGFloat = 2.5
    /// Room above the clippings for the folder's title label, in screen points.
    static let defaultTopInset: CGFloat = 150
    /// The current room above the clippings: more on a narrow board, where the controls sit under
    /// the title label.
    var topInset: CGFloat = BoardCamera.defaultTopInset {
        didSet {
            guard topInset != oldValue else { return }
            scrollView?.contentInsets.top = topInset
            follow()
        }
    }
    static let sideInset: CGFloat = 48
    /// Padding inside the content: top, bottom.
    static let contentTop: CGFloat = 16
    static let contentBottom: CGFloat = 80
    /// The board content's coordinate space, for clipping frames.
    nonisolated static let space = "board"

    /// Visible origin of the scrolled document, in screen points.
    private(set) var origin: CGPoint = .zero
    private(set) var zoom: CGFloat = 1
    private(set) var viewport: CGSize = .zero
    /// The person has panned or zoomed since the last fit; layout changes leave the view alone.
    private(set) var userMoved = false

    @ObservationIgnored fileprivate weak var scrollView: NSScrollView?
    /// The board's size at 100%, padding included.
    @ObservationIgnored fileprivate var contentSize: CGSize = .zero
    /// Where to scroll once the document has been laid out at the new zoom.
    @ObservationIgnored fileprivate var pendingOrigin: CGPoint?

    fileprivate func observe(origin: CGPoint, viewport: CGSize) {
        if self.origin != origin { self.origin = origin }
        if self.viewport != viewport { self.viewport = viewport }
    }

    fileprivate func took() {
        glide?.cancel()
        userMoved = true
    }

    /// A running animated fit.
    @ObservationIgnored private var glide: Task<Void, Never>?
    /// Layout changes don't refit until then (a folder transition is playing).
    @ObservationIgnored private var holdUntil = Date.distantPast

    /// Keeps the view still for a moment (while a folder transition plays), then glides to fit.
    func settle(after delay: TimeInterval) {
        glide?.cancel()
        userMoved = false
        holdUntil = Date().addingTimeInterval(delay)
        glide = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self, !self.userMoved else { return }
            self.holdUntil = .distantPast
            self.fit(animated: true)
        }
    }

    /// The document size at a zoom: the scaled board, and at least the visible panel.
    fileprivate func documentSize(at zoom: CGFloat) -> CGSize {
        CGSize(
            width: max(contentSize.width * zoom, viewport.width),
            height: max(contentSize.height * zoom, viewport.height - topInset))
    }

    /// A point of the scrolled document (the board's backdrop) in the board's own coordinates,
    /// the space clipping frames are measured in.
    func boardPoint(fromDocument point: CGPoint) -> CGPoint {
        CGPoint(x: (point.x - contentOffset(at: zoom)) / zoom, y: point.y / zoom)
    }

    /// A rectangle of the board in document coordinates.
    func documentRect(fromBoard rect: CGRect) -> CGRect {
        CGRect(x: rect.minX * zoom + contentOffset(at: zoom), y: rect.minY * zoom, width: rect.width * zoom, height: rect.height * zoom)
    }

    /// Where the scaled board starts inside the document: at its left edge, under the folder's
    /// title, on the empty side of the studio photograph (Vulcan stands on the right).
    private func contentOffset(at zoom: CGFloat) -> CGFloat { 0 }

    /// Fits the board's width to the panel; shrinks for height only down to 70%, beyond that the
    /// board scrolls. Never enlarges past 100%.
    func fit(animated: Bool = false) {
        guard viewport.width > 0, contentSize.width > 0 else { return }
        userMoved = false
        let byWidth = (viewport.width - 96) / contentSize.width
        let byHeight = max(0.7, (viewport.height - topInset - 50) / max(contentSize.height, 1))
        let target = min(max(min(1, byWidth, byHeight), Self.minZoom), 1)
        // The top inset keeps the first row clear of the title label.
        let x: CGFloat = 0
        let end = CGPoint(x: x, y: -topInset)
        // With Reduce Motion the camera always cuts straight to the fitted view.
        guard animated, !Motion.reduced(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion), abs(target - zoom) > 0.005 || hypot(end.x - origin.x, end.y - origin.y) > 2 else {
            glide?.cancel()
            apply(zoom: target, origin: end)
            return
        }
        // A short glide: the camera steps back (or forward) to the whole board instead of jumping.
        glide?.cancel()
        let (startZoom, startOrigin) = (zoom, origin)
        glide = Task { [weak self] in
            let steps = 22
            for step in 1...steps {
                try? await Task.sleep(for: .seconds(Motion.s(0.016)))
                guard !Task.isCancelled, let self else { return }
                let t = Double(step) / Double(steps)
                let eased = 1 - pow(1 - t, 3)
                self.apply(
                    zoom: startZoom + (target - startZoom) * eased,
                    origin: CGPoint(x: startOrigin.x + (end.x - startOrigin.x) * eased, y: startOrigin.y + (end.y - startOrigin.y) * eased))
            }
            self?.userMoved = false
        }
    }

    /// Refits after a layout change, unless the person has taken over the view or a transition
    /// is holding the camera still.
    func follow(animated: Bool = false) {
        if !userMoved && Date() >= holdUntil { fit(animated: animated) }
    }

    /// Zooms by `factor` around a point of the panel (its centre by default), keeping the board
    /// under that point in place.
    func zoom(by factor: CGFloat, at point: CGPoint? = nil) {
        guard contentSize.width > 0 else { return }
        glide?.cancel()
        userMoved = true
        let target = min(max(zoom * factor, Self.minZoom), Self.maxZoom)
        guard target != zoom else { return }
        let anchor = point ?? CGPoint(x: viewport.width / 2, y: viewport.height / 2)
        // The board point under the anchor, at 100%.
        let document = CGPoint(x: origin.x + anchor.x, y: origin.y + anchor.y)
        let board = CGPoint(x: (document.x - contentOffset(at: zoom)) / zoom, y: document.y / zoom)
        let next = CGPoint(x: board.x * target + contentOffset(at: target) - anchor.x, y: board.y * target - anchor.y)
        apply(zoom: target, origin: next)
    }

    private func apply(zoom target: CGFloat, origin next: CGPoint) {
        pendingOrigin = next
        if zoom != target {
            zoom = target  // The canvas re-lays out the document, then scrolls to `pendingOrigin`.
        } else {
            scrollToPending()
        }
    }

    fileprivate func scrollToPending() {
        guard let scrollView, let target = pendingOrigin else { return }
        pendingOrigin = nil
        let clip = scrollView.contentView
        clip.scroll(to: clip.constrainBoundsRect(NSRect(origin: target, size: clip.bounds.size)).origin)
        scrollView.reflectScrolledClipView(clip)
    }

    /// The visible panel in window coordinates, and a board point in window coordinates.
    func windowRect() -> NSRect? {
        guard let scrollView else { return nil }
        return scrollView.convert(scrollView.bounds, to: nil)
    }

    func windowPoint(fromBoard point: CGPoint) -> CGPoint? {
        guard let document = scrollView?.documentView else { return nil }
        let inDocument = documentRect(fromBoard: CGRect(origin: point, size: .zero)).origin
        return document.convert(inDocument, to: nil)
    }

    /// Hands a drag that left the board over to the system, so the files can be dropped in Finder
    /// or another app. Must be called while the mouse-dragged event is being handled.
    @discardableResult
    func beginSystemDrag(_ urls: [URL]) -> Bool {
        guard let view = scrollView?.documentView, let event = NSApp.currentEvent, event.type == .leftMouseDragged, !urls.isEmpty else {
            return false
        }
        let point = view.convert(event.locationInWindow, from: nil)
        let items = urls.enumerated().map { index, url -> NSDraggingItem in
            let item = NSDraggingItem(pasteboardWriter: url as NSURL)
            let icon = NSWorkspace.shared.icon(forFile: url.path)
            icon.size = NSSize(width: 64, height: 64)
            let shift = CGFloat(index) * 6
            item.setDraggingFrame(NSRect(x: point.x - 32 + shift, y: point.y - 32 - shift, width: 64, height: 64), contents: icon)
            return item
        }
        view.beginDraggingSession(with: items, event: event, source: SystemDragSource.shared)
        return true
    }

    /// Pans by a distance in screen points (dragging empty board).
    func pan(by delta: CGSize) {
        guard let scrollView else { return }
        glide?.cancel()
        userMoved = true
        let clip = scrollView.contentView
        var next = clip.bounds.origin
        next.x -= delta.width
        next.y -= delta.height
        clip.scroll(to: clip.constrainBoundsRect(NSRect(origin: next, size: clip.bounds.size)).origin)
        scrollView.reflectScrolledClipView(clip)
    }
}

/// The board's surface: SwiftUI content in a scrolling `NSScrollView` (trackpad panning,
/// momentum and elastic edges are the system's own), scaled by the camera. Pinch and ⌘-scroll
/// zoom around the pointer. The document is at least as large as the panel, so all of it is board.
struct ZoomCanvas<Backdrop: View, Content: View>: NSViewRepresentable {
    let camera: BoardCamera
    /// Read here so a zoom change updates the canvas.
    let zoom: CGFloat
    /// Fills the whole document behind the content (empty board).
    var backdrop: Backdrop
    /// The board's content at 100%, measured to size the document.
    var content: Content
    /// Wraps the hosted root, which is its own SwiftUI hierarchy: environment, focus and commands
    /// for anything inside the board are attached here.
    var wrap: (AnyView) -> AnyView = { $0 }

    func makeCoordinator() -> Coordinator { Coordinator(camera: camera) }

    func makeNSView(context: Context) -> BoardScrollView {
        let scrollView = BoardScrollView()
        scrollView.camera = camera
        scrollView.drawsBackground = false
        scrollView.contentView.drawsBackground = false
        scrollView.hasVerticalScroller = true
        // No horizontal scroller (and so no corner piece); trackpads and ⇧-scroll still pan sideways.
        scrollView.hasHorizontalScroller = false
        scrollView.autohidesScrollers = true
        scrollView.scrollerStyle = .overlay
        scrollView.horizontalScrollElasticity = .allowed
        scrollView.verticalScrollElasticity = .allowed
        scrollView.automaticallyAdjustsContentInsets = false
        scrollView.contentInsets = NSEdgeInsets(top: camera.topInset, left: 0, bottom: 0, right: 0)
        let host = NSHostingView(rootView: AnyView(EmptyView()))
        host.sizingOptions = []
        scrollView.documentView = host
        camera.scrollView = scrollView
        context.coordinator.observe(scrollView)
        return scrollView
    }

    func updateNSView(_ scrollView: BoardScrollView, context: Context) {
        guard let host = scrollView.documentView as? NSHostingView<AnyView> else { return }
        let coordinator = context.coordinator
        let size = camera.contentSize
        host.rootView = wrap(
            AnyView(
                ZStack(alignment: .topLeading) {
                    backdrop.frame(maxWidth: .infinity, maxHeight: .infinity)
                    content
                        .fixedSize()
                        .padding(.top, BoardCamera.contentTop)
                        .padding(.horizontal, BoardCamera.sideInset)
                        .padding(.bottom, BoardCamera.contentBottom)
                        .onGeometryChange(for: CGSize.self, of: { $0.size }) { size in
                            coordinator.contentChanged(size)
                        }
                        .coordinateSpace(.named(BoardCamera.space))
                        .scaleEffect(zoom, anchor: .topLeading)
                        .frame(width: size.width * zoom, height: size.height * zoom, alignment: .topLeading)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            ))
        coordinator.layout()
    }

    @MainActor
    final class Coordinator: NSObject {
        let camera: BoardCamera
        private weak var scrollView: NSScrollView?
        private var observers: [NSObjectProtocol] = []

        init(camera: BoardCamera) {
            self.camera = camera
        }

        func observe(_ scrollView: NSScrollView) {
            self.scrollView = scrollView
            scrollView.contentView.postsBoundsChangedNotifications = true
            scrollView.postsFrameChangedNotifications = true
            let center = NotificationCenter.default
            observers = [
                center.addObserver(forName: NSView.boundsDidChangeNotification, object: scrollView.contentView, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.report() }
                },
                center.addObserver(forName: NSView.frameDidChangeNotification, object: scrollView, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated {
                        self?.report()
                        self?.layout()
                        self?.camera.follow()
                    }
                },
                center.addObserver(forName: NSScrollView.willStartLiveScrollNotification, object: scrollView, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.camera.took() }
                },
            ]
        }

        isolated deinit {
            observers.forEach(NotificationCenter.default.removeObserver)
        }

        /// The board's size at 100% (`fixedSize` content plus padding; measured before scaling).
        func contentChanged(_ size: CGSize) {
            guard size != camera.contentSize else { return }
            camera.contentSize = size
            layout()
            // Files arriving or growing change the board's size: glide to the new fit, don't cut.
            camera.follow(animated: true)
        }

        /// Sizes the document for the current zoom, then applies any scroll the camera asked for.
        func layout() {
            guard let scrollView, let document = scrollView.documentView else { return }
            report()
            let size = camera.documentSize(at: camera.zoom)
            if document.frame.size != size { document.setFrameSize(size) }
            camera.scrollToPending()
            report()
        }

        private func report() {
            guard let scrollView else { return }
            camera.observe(origin: scrollView.contentView.bounds.origin, viewport: scrollView.frame.size)
        }
    }
}

/// Pinch and ⌘-scroll (or Control-scroll) zoom around the pointer, as on the Tauri board.
final class BoardScrollView: NSScrollView {
    weak var camera: BoardCamera?

    /// The pointer in the visible panel's coordinates (top-left origin, below the inset).
    private func anchor(_ event: NSEvent) -> CGPoint {
        let point = contentView.convert(event.locationInWindow, from: nil)
        return CGPoint(x: point.x - contentView.bounds.origin.x, y: point.y - contentView.bounds.origin.y)
    }

    override func scrollWheel(with event: NSEvent) {
        if event.modifierFlags.contains(.command) || event.modifierFlags.contains(.control), let camera {
            let delta = event.hasPreciseScrollingDeltas ? event.scrollingDeltaY : event.scrollingDeltaY * 8
            let point = anchor(event)
            MainActor.assumeIsolated { camera.zoom(by: exp(delta * 0.01), at: point) }
            return
        }
        super.scrollWheel(with: event)
    }

    override func magnify(with event: NSEvent) {
        guard let camera else { return super.magnify(with: event) }
        let point = anchor(event)
        MainActor.assumeIsolated { camera.zoom(by: 1 + event.magnification, at: point) }
    }

    override func smartMagnify(with event: NSEvent) {
        // Two-finger double-tap fits the board, like the 0 key.
        MainActor.assumeIsolated { camera?.fit() }
    }
}

/// Files dragged out of the board: copied by other apps (Finder moves within the same volume when
/// asked to with ⌘), moved when dropped back onto the board.
@MainActor
final class SystemDragSource: NSObject, NSDraggingSource {
    static let shared = SystemDragSource()

    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        context == .outsideApplication ? [.copy, .move, .generic] : [.move, .generic]
    }
}
