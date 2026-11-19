import SwiftUI
import VulcanusCore

/// One menu for every harness: models are grouped under the harness that reports them, and
/// picking one from another harness switches to it (starting a new chat).
struct ModelPicker: View {
    @Environment(AppModel.self) private var model
    /// A chat is under way; another harness's model will start a new one.
    var hasMessages: Bool
    var onSelect: (HarnessID, String) -> Void

    var body: some View {
        Menu {
            ForEach(HarnessID.allCases) { id in
                section(for: id)
            }
        } label: {
            PickerLabel {
                if let current = model.model {
                    Text(current.label)
                    Text(model.activeInfo?.name ?? model.activeHarness.displayName).foregroundStyle(.secondary)
                } else {
                    Text(model.modelsLoading ? "Loading models…" : "Choose a model").foregroundStyle(.secondary)
                }
            }
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .help("Model and harness")
    }

    @ViewBuilder
    private func section(for id: HarnessID) -> some View {
        let info = model.harnesses.first { $0.id == id }
        let catalog = model.catalogs[id] ?? Catalog()
        Section(header(info, id)) {
            if let info, !info.installed {
                Text("Not installed")
            } else if case .error(let message) = catalog.status {
                Button("Couldn't load models. Retry") {
                    Task { await model.loadModels(id, refresh: true) }
                }
                .help(message)
            } else if catalog.status == .loading && catalog.models.isEmpty {
                Text("Asking \(info?.name ?? id.displayName) for its models…")
            }
            let grouped = Dictionary(grouping: catalog.models.filter { $0.group != nil }, by: { $0.group! })
            ForEach(catalog.models.filter { $0.group == nil }) { item in
                button(item, id)
            }
            ForEach(grouped.keys.sorted(), id: \.self) { group in
                Menu(group) {
                    ForEach(grouped[group]!) { item in button(item, id) }
                }
            }
        }
    }

    private func header(_ info: HarnessInfo?, _ id: HarnessID) -> String {
        let name = info?.name ?? id.displayName
        return info?.version.map { "\(name) \($0)" } ?? name
    }

    private func button(_ item: ModelInfo, _ id: HarnessID) -> some View {
        let selected = id == model.activeHarness && item.id == model.model?.id
        let suffix = hasMessages && id != model.activeHarness ? " (new chat)" : ""
        return Button {
            onSelect(id, item.id)
        } label: {
            if selected {
                Label(item.label + suffix, systemImage: "checkmark")
            } else {
                Text(item.label + suffix)
            }
        }
        .help(item.description ?? "")
    }
}

/// Reasoning effort, when the selected model offers a choice.
struct EffortPicker: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let current = model.model, !current.efforts.isEmpty {
            let defaultLabel = current.efforts.first { $0.id == current.defaultEffort }?.label
            Menu {
                Button(defaultLabel.map { "Default (\($0))" } ?? "Default effort") { model.setEffort(nil) }
                Divider()
                ForEach(current.efforts) { effort in
                    Button {
                        model.setEffort(effort.id)
                    } label: {
                        if effort.id == model.effort?.id { Label(effort.label, systemImage: "checkmark") } else { Text(effort.label) }
                    }
                    .help(effort.description ?? "")
                }
            } label: {
                PickerLabel {
                    Text(model.effort?.label ?? defaultLabel.map { "Default (\($0))" } ?? "Default effort")
                }
            }
            .menuStyle(.button)
            .buttonStyle(.plain)
            .menuIndicator(.hidden)
            .fixedSize()
            .help("Reasoning effort")
        }
    }
}

/// A compact menu trigger for the composer: its content as written, a small chevron, and a
/// tonal hover so it reads as a control without a border.
struct PickerLabel<Content: View>: View {
    @ViewBuilder var content: Content
    @State private var hovering = false

    var body: some View {
        HStack(spacing: 5) {
            content
            Image(systemName: "chevron.up.chevron.down")
                .font(.system(size: 8.5, weight: .semibold))
                .foregroundStyle(.secondary)
        }
        .lineLimit(1)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(.quaternary.opacity(hovering ? 1 : 0), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.15), value: hovering)
    }
}
