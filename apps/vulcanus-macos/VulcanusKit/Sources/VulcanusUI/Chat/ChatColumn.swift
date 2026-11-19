import SwiftUI
import VulcanusCore

/// The conversation and its composer.
struct ChatColumn: View {
    @Environment(AppModel.self) private var model
    @State private var draft = ""

    static let starters = [
        "Transcribe the audio in this folder", "Summarize what is in this folder", "Redact personal names in the text files",
    ]

    var body: some View {
        Group {
            if model.chat.messages.isEmpty {
                EmptyThread(onStarter: { draft = $0 })
            } else {
                ThreadView(session: model.chat)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // The studio's own canvas: the window reads as one room, the photograph on the board side.
        .background(Brand.desk)
        // The composer floats over the conversation, which scrolls beneath its glass.
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Composer(
                text: $draft, busy: model.chat.isRunning, hasMessages: !model.chat.messages.isEmpty,
                onSubmit: {
                    let text = draft
                    draft = ""
                    model.send(text)
                },
                onStop: { model.stop() },
                onSelectModel: { harness, id in model.pickModel(harness, id) })
        }
    }
}

/// What the chat shows before the first message: a Funnel Display title, one quiet sentence and
/// the starter prompts.
struct EmptyThread: View {
    @Environment(AppModel.self) private var model
    var onStarter: (String) -> Void

    var body: some View {
        if model.harnessesLoaded, model.activeInfo?.installed == false {
            BrandEmptyState(
                title: "\(model.activeInfo?.name ?? "Harness") isn't available",
                description: Text(markdown: model.activeInfo?.error ?? "Install it, then restart the app."))
        } else if model.settings.cwd == nil {
            BrandEmptyState(title: "Choose a working folder", description: Text("The agent reads and edits files in the folder you pick.")) {
                Button("Choose Folder…") { model.chooseWorkingFolder() }
                    .glassButton(prominent: true, tint: Brand.tint)
            }
        } else {
            BrandEmptyState(title: "What should we work on?", description: description) {
                VStack(spacing: 8) {
                    ForEach(ChatColumn.starters, id: \.self) { starter in
                        Button(starter) { onStarter(starter) }
                            .glassButton()
                            .disabled(model.disabledReason != nil)
                    }
                }
                .glassGroup()
            }
        }
    }

    /// Who runs the turn and where. Capabilities are mentioned only when something is missing;
    /// the toolbar carries their normal state.
    private var description: Text {
        let folder = Brand.displayPath(model.settings.cwd ?? "")
        let lead = Text("Chatting with \(model.activeInfo?.name ?? "the agent") in ") + Text(folder).font(Brand.mono(12.5)) + Text(".")
        if let mcp = model.mcp, !mcp.available {
            return lead + Text("\n") + Text(mcp.reason ?? "Some capabilities are unavailable.").foregroundStyle(.orange)
        }
        return lead
    }
}
