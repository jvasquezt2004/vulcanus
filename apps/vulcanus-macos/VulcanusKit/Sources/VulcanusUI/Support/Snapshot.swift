#if DEBUG
    import AppKit

    /// Development aid: `VULCANUS_SNAPSHOT=<file.png>` renders the main window to a PNG once the UI
    /// has settled, then quits; `VULCANUS_APPEARANCE=light|dark` forces an appearance and
    /// `VULCANUS_SNAPSHOT_SIZE=1440x900` the window size. An app may always draw its own window, so
    /// no screen-recording permission is involved. Live Liquid Glass refraction is composited by the
    /// window server and may not appear in the image.
    @MainActor
    enum Snapshot {
        static func configure() {
            let environment = ProcessInfo.processInfo.environment
            switch environment["VULCANUS_APPEARANCE"] {
            case "dark": NSApp.appearance = NSAppearance(named: .darkAqua)
            case "light": NSApp.appearance = NSAppearance(named: .aqua)
            default: break
            }
            guard let output = environment["VULCANUS_SNAPSHOT"] else { return }
            let delay = Double(environment["VULCANUS_SNAPSHOT_DELAY"] ?? "") ?? 8
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                capture(to: URL(filePath: output), size: environment["VULCANUS_SNAPSHOT_SIZE"])
                NSApp.terminate(nil)
            }
        }

        private static func capture(to url: URL, size: String?) {
            // `VULCANUS_SNAPSHOT_SETTINGS=<tab>` captures the Settings window instead.
            let settings = ProcessInfo.processInfo.environment["VULCANUS_SNAPSHOT_SETTINGS"] != nil
            let candidates = NSApp.windows.filter { $0.isVisible && $0.contentView != nil }
            guard let window = settings ? (NSApp.keyWindow ?? candidates.last) : candidates.first else { return }
            if !settings, let size, let match = size.split(separator: "x").map({ Double($0) }) as [Double?]?, match.count == 2, let width = match[0], let height = match[1] {
                window.setContentSize(NSSize(width: width, height: height))
                window.layoutIfNeeded()
                RunLoop.main.run(until: Date().addingTimeInterval(1))
            }
            // The theme frame includes the title bar and toolbar.
            guard let view = window.contentView?.superview ?? window.contentView,
                let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)
            else { return }
            view.cacheDisplay(in: view.bounds, to: bitmap)
            try? bitmap.representation(using: .png, properties: [:])?.write(to: url)
        }
    }
#endif
