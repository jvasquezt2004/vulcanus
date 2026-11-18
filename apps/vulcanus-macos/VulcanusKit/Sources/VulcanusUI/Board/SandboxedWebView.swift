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

    static let scheme = "vulcanus-page"

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(context.coordinator.handler, forURLScheme: Self.scheme)
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.allowsBackForwardNavigationGestures = false
        view.underPageBackgroundColor = .white
        return view
    }

    func updateNSView(_ view: WKWebView, context: Context) {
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

/// HTML renders on the board itself as a wide live card; double-click or the expand button opens
/// it in the viewer. The header is the handle: the page below owns its own pointer events.
struct HtmlCard: View {
    let entry: DirEntry
    let workspace: Workspace
    let width: CGFloat
    var fresh = false
    var selected = false
    var cut = false
    var onExpand: () -> Void
    @State private var reload = 0

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "chevron.left.forwardslash.chevron.right")
                    .foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 1) {
                    Text(entry.name).font(.system(size: 13, weight: .medium)).lineLimit(1)
                    Text("\(Format.meta(entry)) · live preview").font(Brand.mono(11)).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 8)
                if fresh { NewStamp().scaleEffect(0.9) }
                Button {
                    reload += 1
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .buttonStyle(.borderless)
                .help("Reload the page")
                Button(action: onExpand) {
                    Image(systemName: "arrow.up.left.and.arrow.down.right")
                }
                .buttonStyle(.borderless)
                .help("Open in the viewer")
            }
            .foregroundStyle(Brand.ink)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(Brand.ink.opacity(0.05))
            Divider()
            SandboxedWebView(workspace: workspace, path: entry.path, reload: reload)
                .frame(height: BoardLayout.htmlHeight)
        }
        .background(Brand.paper)
        .frame(width: width)
        .paperBacking(variant: BoardLayout.paper(entry.name))
        .opacity(cut ? 0.5 : 1)
        // Subtler than small clippings: −1.9° … +1.9°.
        .rotationEffect(.degrees(Double(Brand.hash(entry.name) % 381) / 100 - 1.9))
        .overlay {
            if selected {
                RoundedRectangle(cornerRadius: 6).stroke(Brand.tint, lineWidth: 2).padding(-10)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Web page \(entry.name)")
    }
}
