import SwiftUI
import VulcanusCore
import WebKit

/// An HTML file from the working folder, live and interactive but sealed off: served through a
/// private scheme with the Tauri app's sandboxing CSP (opaque origin, scripts on, no network,
/// storage or forms), an ephemeral data store, no navigation beyond the page and no pop-ups.
/// Nothing in the page can reach the app.
struct SandboxedWebView: NSViewRepresentable {
    let workspace: Workspace
    let path: String
    /// Changing it reloads the page.
    var reload = 0
    /// A preview on the board: the pointer passes through to the clipping.
    var interactive = true
    /// Page zoom (1 = actual size).
    var pageZoom: CGFloat = 1

    static let scheme = "vulcanus-page"

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(context.coordinator.handler, forURLScheme: Self.scheme)
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        let view = PageView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.allowsBackForwardNavigationGestures = false
        view.underPageBackgroundColor = .white
        return view
    }

    func updateNSView(_ view: WKWebView, context: Context) {
        (view as? PageView)?.passive = !interactive
        if view.pageZoom != pageZoom { view.pageZoom = pageZoom }
        let coordinator = context.coordinator
        coordinator.handler.workspace = workspace
        let key = "\(path)#\(reload)"
        guard coordinator.loaded != key else { return }
        coordinator.loaded = key
        var components = URLComponents()
        components.scheme = Self.scheme
        components.host = "page"
        components.path = "/" + path
        guard let url = components.url else { return }
        coordinator.allowed = url
        view.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    static func dismantleNSView(_ view: WKWebView, coordinator: Coordinator) {
        view.stopLoading()
    }

    /// Ignores the pointer when passive, so a board preview never takes clicks, drags or scrolls.
    final class PageView: WKWebView {
        var passive = false

        override func hitTest(_ point: NSPoint) -> NSView? {
            passive ? nil : super.hitTest(point)
        }
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let handler = PageSchemeHandler()
        var loaded: String?
        var allowed: URL?

        /// Only the page itself; links and redirects go nowhere.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url else { return .cancel }
            // The page itself, and blank frames a chart library may create; nothing else.
            return url == allowed || url.absoluteString == "about:blank" || url.absoluteString == "about:srcdoc" ? .allow : .cancel
        }

        /// No pop-ups or new windows.
        func webView(
            _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            nil
        }
    }
}

/// Serves files of the working folder to the sandboxed page, with the sandboxing CSP.
@MainActor
final class PageSchemeHandler: NSObject, WKURLSchemeHandler {
    weak var workspace: Workspace?
    private var tasks: [ObjectIdentifier: Task<Void, Never>] = [:]

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, let workspace else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let path = String(url.path.drop { $0 == "/" })
        let id = ObjectIdentifier(task)
        tasks[id] = Task {
            defer { tasks[id] = nil }
            do {
                let data = try await workspace.read(path, limit: 16 * 1024 * 1024)
                guard !Task.isCancelled else { return }
                let response = HTTPURLResponse(
                    url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                    headerFields: [
                        "Content-Type": FileNames.mime(path), "Content-Security-Policy": Workspace.htmlContentSecurityPolicy,
                        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                    ])!
                task.didReceive(response)
                task.didReceive(data)
                task.didFinish()
            } catch {
                guard !Task.isCancelled else { return }
                task.didFailWithError(URLError(.fileDoesNotExist))
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        tasks.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }
}
