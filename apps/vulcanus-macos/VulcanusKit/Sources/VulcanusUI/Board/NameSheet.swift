import SwiftUI
import VulcanusCore

/// Create, rename or compress: one field, the name preselected without its extension (as in
/// Finder), quick extensions for new files, and errors shown in place.
struct NameSheet: View {
    @Environment(\.dismiss) private var dismiss
    let request: NameRequest
    @State private var name: String
    @State private var selection: TextSelection?
    @State private var problem: String?
    @State private var working = false

    init(request: NameRequest) {
        self.request = request
        _name = State(initialValue: request.initial)
    }

    private var stemEnd: String.Index {
        if request.suffix != nil || (request.title != "Rename" && request.extensions.isEmpty) { return name.endIndex }
        let stem = FileNames.split(name).stem
        return name.index(name.startIndex, offsetBy: stem.count, limitedBy: name.endIndex) ?? name.endIndex
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text(request.title).font(.headline)
                if let message = request.message { Text(message).foregroundStyle(.secondary) }
            }
            VStack(alignment: .leading, spacing: 6) {
                Text(request.label).font(.callout).foregroundStyle(.secondary)
                HStack(spacing: 4) {
                    TextField(request.label, text: $name, selection: $selection)
                        .textFieldStyle(.roundedBorder)
                        .labelsHidden()
                        .onSubmit(submit)
                    if let suffix = request.suffix { Text(suffix).font(Brand.mono(12)).foregroundStyle(.secondary) }
                }
                if !request.extensions.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(request.extensions, id: \.self) { ext in
                            Button(ext) {
                                let stem = FileNames.split(name).stem
                                name = (stem.isEmpty ? "untitled" : stem) + ext
                            }
                            .font(Brand.mono(11.5))
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                        }
                    }
                    .accessibilityLabel("Common extensions")
                }
                if let problem {
                    Label(problem, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red).font(.callout)
                }
            }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(request.submit, action: submit)
                    .keyboardShortcut(.defaultAction)
                    .disabled(working || name.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
        .padding(20)
        .frame(width: 400)
        .onAppear { selection = TextSelection(range: name.startIndex..<stemEnd) }
    }

    private func submit() {
        guard !working else { return }
        working = true
        Task {
            problem = await request.run(name)
            working = false
            if problem == nil { dismiss() }
        }
    }
}
