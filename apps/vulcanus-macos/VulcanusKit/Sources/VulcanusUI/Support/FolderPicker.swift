import AppKit

enum FolderPicker {
    /// Asks for a folder with the system panel; `nil` when cancelled.
    @MainActor
    static func choose(title: String, startingAt path: String? = nil) -> String? {
        let panel = NSOpenPanel()
        panel.title = title
        panel.prompt = "Choose"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = true
        if let path { panel.directoryURL = URL(filePath: path, directoryHint: .isDirectory) }
        return panel.runModal() == .OK ? panel.url?.path : nil
    }
}
