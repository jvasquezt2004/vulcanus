#if DEBUG
    import AppKit

    /// Development aid: `VULCANUS_SNAPSHOT=<file.png>` renders the main window to a PNG once the UI
    /// has settled, then quits; `VULCANUS_APPEARANCE=light|dark` forces an appearance and
    /// `VULCANUS_SNAPSHOT_SIZE=1440x900` the window size. An app may always draw its own window, so
    /// no screen-recording permission is involved. Live Liquid Glass refraction is composited by the
    /// window server and may not appear in the image.
    ///
    /// `VULCANUS_SNAPSHOT_FILM=<dir>` with `VULCANUS_SNAPSHOT_ACTION=enter:<folder>|up` captures a
    /// filmstrip of a board transition instead: frames before and during the action.
    extension String {
        fileprivate func appendLine(to url: URL) throws {
            if let handle = try? FileHandle(forWritingTo: url) {
                handle.seekToEndOfFile()
                handle.write(Data(utf8))
                try handle.close()
            } else {
                try Data(utf8).write(to: url)
            }
        }
    }

    @MainActor
    enum Snapshot {
        /// Runs `VULCANUS_SNAPSHOT_ACTION`; set by the app model once the board is ready.
        static var action: ((String) -> Void)?

        static func configure() {
            let environment = ProcessInfo.processInfo.environment
            switch environment["VULCANUS_APPEARANCE"] {
            case "dark": NSApp.appearance = NSAppearance(named: .darkAqua)
            case "light": NSApp.appearance = NSAppearance(named: .aqua)
            default: break
            }
            if let film = environment["VULCANUS_SNAPSHOT_FILM"], let action = environment["VULCANUS_SNAPSHOT_ACTION"] {
                let delay = Double(environment["VULCANUS_SNAPSHOT_DELAY"] ?? "") ?? 8
                // `VULCANUS_SNAPSHOT_PRE=<action>` sets the scene first (for example, enter a folder to film `up`).
                if let pre = environment["VULCANUS_SNAPSHOT_PRE"] {
                    DispatchQueue.main.asyncAfter(deadline: .now() + delay - 3) { self.action?(pre) }
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                    filmstrip(action, into: URL(filePath: film), size: environment["VULCANUS_SNAPSHOT_SIZE"])
                }
                return
            }
            guard let output = environment["VULCANUS_SNAPSHOT"] else { return }
            let delay = Double(environment["VULCANUS_SNAPSHOT_DELAY"] ?? "") ?? 8
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                capture(to: URL(filePath: output), size: environment["VULCANUS_SNAPSHOT_SIZE"])
                NSApp.terminate(nil)
            }
        }

        /// Frames are scheduled, not waited for in a loop: the board's own work (reading the folder)
        /// runs on the main queue and must be free to proceed between them.
        private static func filmstrip(_ action: String, into directory: URL, size: String?) {
            try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            capture(to: directory.appending(path: "0-before.png"), size: size)
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                self.action?(action)
                let start = DispatchTime.now()
                let times = (ProcessInfo.processInfo.environment["VULCANUS_SNAPSHOT_TIMES"] ?? "0.05,0.1,0.16,0.24,0.34,0.5,0.8,1.4").split(separator: ",").compactMap { Double($0) }
                for (index, time) in times.enumerated() {
                    DispatchQueue.main.asyncAfter(deadline: start + time) {
                        let began = DispatchTime.now()
                        capture(to: directory.appending(path: "\(index + 1)-\(Int(time * 1000))ms.png"), size: nil)
                        let late = Double(began.uptimeNanoseconds - start.uptimeNanoseconds) / 1e6
                        let took = Double(DispatchTime.now().uptimeNanoseconds - began.uptimeNanoseconds) / 1e6
                        try? "frame \(index + 1): at \(Int(late)) ms, capture took \(Int(took)) ms\n".appendLine(to: directory.appending(path: "timing.txt"))
                        if index == times.count - 1 { NSApp.terminate(nil) }
                    }
                }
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
