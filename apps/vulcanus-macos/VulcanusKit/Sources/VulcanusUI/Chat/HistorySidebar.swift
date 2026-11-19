import SwiftUI
import VulcanusCore

/// Saved chats, most recently active first. Opening one switches to its harness, folder, model
/// and effort, and continues the harness's own session.
struct HistorySidebar: View {
    @Environment(AppModel.self) private var model
    @State private var deleting: ChatSummary?

    var body: some View {
        List(selection: Binding(get: { model.chat.id }, set: { id in
            if let id, let summary = model.history.first(where: { $0.id == id }) { model.open(summary) }
        })) {
            Section("Chats") {
                if model.history.isEmpty {
                    Text("Chats are saved after their first turn.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
                ForEach(model.history) { summary in
                    HistoryRow(summary: summary)
                        .tag(summary.id)
                        .contextMenu {
                            Button("Delete…", role: .destructive) { deleting = summary }
                        }
                }
            }
        }
        .listStyle(.sidebar)
        // Switching chats mid-turn would orphan the run.
        .disabled(model.chat.isRunning)
        .confirmationDialog(
            "Delete “\(deleting?.title ?? "")”?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible
        ) {
            Button("Delete Chat", role: .destructive) {
                if let deleting { model.delete(deleting) }
            }
        } message: {
            Text("The transcript is removed. Files the agent made in the folder stay where they are.")
        }
    }
}

struct HistoryRow: View {
    @Environment(AppModel.self) private var model
    let summary: ChatSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(summary.title)
                .lineLimit(1)
            Text(detail)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .padding(.vertical, 2)
        .help("\(summary.title)\n\(detail)")
    }

    private var detail: String {
        let harness = model.harnesses.first { $0.id == summary.harness }?.name ?? summary.harness.displayName
        let modelName = model.catalogs[summary.harness]?.models.first { $0.id == summary.model }?.label ?? summary.model ?? "default model"
        let folder = URL(filePath: summary.cwd).lastPathComponent
        let age = summary.updatedDate.formatted(.relative(presentation: .named))
        return [harness, modelName, folder, age].joined(separator: " · ")
    }
}
