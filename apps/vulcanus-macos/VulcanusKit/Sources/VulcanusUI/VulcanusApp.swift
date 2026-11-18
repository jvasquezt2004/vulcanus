import AppKit
import SwiftUI
import VulcanusCore

public struct VulcanusApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var model = AppModel()

    public init() {}

    public var body: some Scene {
        Window("Vulcanus", id: "main") {
            RootView()
                .environment(model)
                .frame(minWidth: 960, minHeight: 600)
                .task {
                    delegate.model = model
                    await model.start()
                }
        }
        .defaultSize(width: 1440, height: 900)

        Settings {
            SettingsView()
                .environment(model)
        }
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Chat") { model.newChat() }
                    .keyboardShortcut("n")
                    .disabled(model.backend == nil || model.chat.isRunning)
                Button("Choose Working Folder…") { model.chooseWorkingFolder() }
                    .keyboardShortcut("o")
                    .disabled(model.backend == nil)
            }
        }
    }
}

/// Stops runs, servers and host capabilities when the app quits.
final class AppDelegate: NSObject, NSApplicationDelegate {
    @MainActor var model: AppModel?

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    @MainActor
    func applicationDidFinishLaunching(_ notification: Notification) {
        #if DEBUG
            Snapshot.configure()
        #endif
    }

    @MainActor
    func applicationWillTerminate(_ notification: Notification) {
        model?.shutdown()
    }
}

extension AppModel {
    func chooseWorkingFolder() {
        guard !chat.isRunning, let path = FolderPicker.choose(title: "Choose working folder", startingAt: settings.cwd), path != settings.cwd else {
            return
        }
        setWorkingFolder(path)
        // A conversation belongs to one folder: changing it starts a new one.
        newChat()
    }
}
