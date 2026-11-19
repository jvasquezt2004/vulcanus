import SwiftUI
import VulcanusCore

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        switch model.phase {
        case .starting:
            VStack(spacing: 14) {
                Text("Vulcanus").font(Brand.display(40))
                ProgressView().controlSize(.small)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(StatueBackground())
        case .failed(let message):
            ContentUnavailableView("Vulcanus could not start", systemImage: "exclamationmark.triangle", description: Text(message))
        case .ready:
            MainView()
                .tint(Brand.tint)
        }
    }
}

/// History, chat and the folder board side by side.
struct MainView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openSettings) private var openSettings
    @State private var columns = NavigationSplitViewVisibility.all

    var body: some View {
        NavigationSplitView(columnVisibility: $columns) {
            HistorySidebar()
                .navigationSplitViewColumnWidth(min: 200, ideal: 240, max: 320)
        } content: {
            ChatColumn()
                .navigationSplitViewColumnWidth(min: 360, ideal: 520)
        } detail: {
            BoardColumn()
        }
        .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { old, width in
            // Below 1180 pt the history tucks away (it can be reopened), keeping the board usable.
            if width < 1180, old >= 1180 || old == 0, columns == .all { columns = .doubleColumn }
        }
        .toolbar { MainToolbar() }
        // The board's label carries the folder; the window names the conversation.
        .navigationTitle(model.windowTitle)
        .onChange(of: model.snapshotSettings, initial: true) {
            if model.snapshotSettings { openSettings() }
        }
    }
}

struct MainToolbar: ToolbarContent {
    @Environment(AppModel.self) private var model

    var body: some ToolbarContent {
        ToolbarItem(placement: .navigation) {
            Button {
                model.chooseWorkingFolder()
            } label: {
                Label("Choose Working Folder", systemImage: "folder")
            }
            .help("Choose the folder the agent works in")
        }
        ToolbarItem(placement: .navigation) {
            Button {
                model.newChat()
            } label: {
                Label("New Chat", systemImage: "square.and.pencil")
            }
            .help("New chat (⌘N)")
            .disabled(model.chat.isRunning || model.chat.messages.isEmpty)
        }
        ToolbarItemGroup(placement: .primaryAction) {
            StatusBadge(
                title: model.mcpLabel, systemImage: "powerplug", healthy: model.mcp?.available ?? true, hint: model.mcpHint,
                settings: .capabilities)
            StatusBadge(
                title: model.sandboxLabel, systemImage: model.sandbox?.preparing == true ? "hourglass" : "shippingbox",
                healthy: model.sandbox.map { $0.ready || $0.preparing == true } ?? true, hint: model.sandboxHint, settings: .sandbox)
            StatusBadge(
                title: "Auto-approve", systemImage: "checkmark.shield", healthy: true,
                hint: "The agent runs commands and edits files in the chosen folder without asking.")
        }
    }
}

/// A status shown in the toolbar. A real toolbar button (so macOS 26 gives it its glass), which
/// explains itself when clicked.
struct StatusBadge: View {
    let title: String
    let systemImage: String
    let healthy: Bool
    let hint: String
    /// The Settings tab that manages this status, if any.
    var settings: SettingsTab?
    @Environment(AppModel.self) private var model
    @Environment(\.openSettings) private var openSettings
    @State private var explaining = false

    var body: some View {
        Button {
            explaining.toggle()
        } label: {
            Label(title, systemImage: systemImage)
                .labelStyle(.titleAndIcon)
                .foregroundStyle(healthy ? AnyShapeStyle(.primary) : AnyShapeStyle(.orange))
        }
        .help(hint)
        .popover(isPresented: $explaining, arrowEdge: .bottom) {
            VStack(alignment: .leading, spacing: 6) {
                Label(title, systemImage: systemImage).font(.headline)
                Text(hint).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                if let settings {
                    Button("Open Settings…") {
                        explaining = false
                        model.settingsTab = settings
                        openSettings()
                    }
                    .padding(.top, 4)
                }
            }
            .padding(14)
            .frame(width: 300, alignment: .leading)
        }
        .accessibilityLabel("\(title). \(hint)")
    }
}
