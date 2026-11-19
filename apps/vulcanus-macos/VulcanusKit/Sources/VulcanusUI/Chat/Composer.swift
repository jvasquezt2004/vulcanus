import SwiftUI
import VulcanusCore

/// The message field with the model and effort pickers and the send/stop button.
struct Composer: View {
    @Environment(AppModel.self) private var model
    @Binding var text: String
    var busy: Bool
    var hasMessages: Bool
    var onSubmit: () -> Void
    var onStop: () -> Void
    var onSelectModel: (HarnessID, String) -> Void
    @FocusState private var focused: Bool

    private var canSend: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !busy && model.disabledReason == nil && !model.modelsLoading
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            // The files selected on the board ride along with the next message.
            let attached = model.board.contextEntries
            if !attached.isEmpty {
                HStack(alignment: .top, spacing: 8) {
                    Label("Selected", systemImage: "paperclip").labelStyle(.iconOnly).font(.system(size: 11)).foregroundStyle(.secondary)
                        .padding(.top, 4)
                    FileChips(paths: attached.map(\.path)) { path in model.board.selection.remove(path) }
                    Spacer(minLength: 0)
                    Button("Don't Attach") { model.board.selectionSent = true }
                        .buttonStyle(.borderless).font(.system(size: 11)).foregroundStyle(.secondary)
                        .help("Send without the selected files")
                }
                .padding(.bottom, 2)
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
            ZStack(alignment: .topLeading) {
                if text.isEmpty {
                    Text(model.disabledReason ?? (model.board.contextEntries.isEmpty ? "Ask the agent…" : "Ask about the selected files…"))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .allowsHitTesting(false)
                }
                TextEditor(text: $text)
                    .font(.body)
                    .scrollContentBackground(.hidden)
                    .frame(minHeight: 40, maxHeight: 160)
                    .fixedSize(horizontal: false, vertical: true)
                    .focused($focused)
                    // The caret is ember, as in the Tauri composer.
                    .tint(Brand.ember)
                    .disabled(model.disabledReason != nil)
                    .accessibilityLabel("Message")
                    .onKeyPress(.return, phases: .down) { press in
                        // Return sends; Shift-Return (or Option-Return) inserts a new line.
                        guard press.modifiers.isDisjoint(with: [.shift, .option]) else { return .ignored }
                        if canSend { onSubmit() }
                        return .handled
                    }
            }
            HStack(spacing: 2) {
                ModelPicker(hasMessages: hasMessages, onSelect: onSelectModel)
                EffortPicker()
                Spacer()
                if busy {
                    Button(action: onStop) {
                        Image(systemName: "stop.fill")
                            .frame(width: 18, height: 18)
                    }
                    .glassButton(prominent: true, tint: Brand.tint)
                    .buttonBorderShape(.circle)
                    .help("Stop")
                    .keyboardShortcut(".", modifiers: .command)
                } else {
                    // Send is the one ember control (the Scarce Ember rule).
                    Button(action: onSubmit) {
                        Image(systemName: "arrow.up")
                            .fontWeight(.semibold)
                            .foregroundStyle(canSend ? Brand.onEmber : Color.secondary)
                            .frame(width: 18, height: 18)
                    }
                    .glassButton(prominent: true, tint: canSend ? Brand.ember : nil)
                    .buttonBorderShape(.circle)
                    .disabled(!canSend)
                    .help("Send")
                }
            }
            .font(.callout)
        }
        .padding(12)
        .animation(.snappy(duration: 0.2), value: model.board.contextEntries.map(\.path))
        .glassSurface(in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        // While the agent works, the composer sits on the forge light, as the file it writes does.
        .background { ForgeGlow(writing: busy, fresh: false, radius: 22) }
        .padding(.horizontal, 16)
        .padding(.bottom, 16)
        .onAppear { focused = true }
    }
}
