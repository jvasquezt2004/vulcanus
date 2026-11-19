import SwiftUI
import Textual
import VulcanusCore

/// The conversation: user messages as bubbles, replies as Markdown with the harness's steps
/// (reasoning and tool calls) grouped into traces between them, in the harness's own order.
struct ThreadView: View {
    @Environment(AppModel.self) private var model
    let session: ChatSession

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                // Not lazy: the bottom anchor needs real heights, and transcripts are a few dozen blocks.
                VStack(alignment: .leading, spacing: 22) {
                    ForEach(Array(session.messages.enumerated()), id: \.element.id) { index, message in
                        if message.role == .user {
                            UserBubble(text: message.plainText)
                        } else if message.role == .assistant {
                            ReplyView(message: message, streaming: session.isRunning && index == session.messages.count - 1)
                        }
                    }
                    if let failure = session.failure {
                        FailureRow(message: failure)
                    }
                    Color.clear.frame(height: 1).id(ThreadView.bottom)
                }
                // A reading measure (about 70 characters of body text), whatever the column's width.
                .frame(maxWidth: 640)
                .padding(.horizontal, 24)
                .padding(.vertical, 20)
                .frame(maxWidth: .infinity)
            }
            // Opens at the newest message and stays pinned to it while it grows, unless the
            // person scrolled up.
            .defaultScrollAnchor(.bottom)
            .defaultScrollAnchor(.bottom, for: .sizeChanges)
            .onChange(of: session.messages.count) {
                withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(ThreadView.bottom, anchor: .bottom) }
            }
        }
    }

    private static let bottom = "bottom"
}

struct UserBubble: View {
    let text: String

    var body: some View {
        // The files attached on the board show as chips under the person's words.
        let (words, files) = SelectedFiles.split(text)
        VStack(alignment: .trailing, spacing: 8) {
            Text(words).textSelection(.enabled)
            if !files.isEmpty {
                FileChips(paths: files)
                    .accessibilityLabel("With \(files.count) \(files.count == 1 ? "file" : "files") selected: \(files.joined(separator: ", "))")
            }
        }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(Brand.paper, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .shadow(color: Brand.shadow.opacity(0.08), radius: 1, y: 1)
            .shadow(color: Brand.shadow.opacity(0.08), radius: 10, y: 4)
            .frame(maxWidth: 520, alignment: .trailing)
            .frame(maxWidth: .infinity, alignment: .trailing)
            .accessibilityElement(children: .combine)
    }
}

/// One assistant message: text blocks and trace blocks in the order the harness produced them.
struct ReplyView: View {
    let message: ChatMessage
    let streaming: Bool

    private enum Block {
        case text(String)
        case trace([MessagePart])
    }

    private var blocks: [Block] {
        var blocks: [Block] = []
        for part in message.parts {
            switch part {
            case .text(let text, _) where !text.isEmpty:
                blocks.append(.text(text))
            case .reasoning, .tool:
                if case .trace(let parts) = blocks.last {
                    blocks[blocks.count - 1] = .trace(parts + [part])
                } else {
                    blocks.append(.trace([part]))
                }
            default:
                break
            }
        }
        return blocks
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            let blocks = self.blocks
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                switch block {
                case .text(let text):
                    MarkdownText(text)
                case .trace(let parts):
                    TraceGroup(parts: parts, streaming: streaming)
                }
            }
            if streaming && blocks.isEmpty {
                WorkingLine()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Markdown with GitHub tables and highlighted code, selectable.
struct MarkdownText: View {
    let text: String

    init(_ text: String) { self.text = text }

    var body: some View {
        StructuredText(markdown: text)
            .textual.structuredTextStyle(.gitHub)
            .textual.textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Before the first output arrives. The pulse is ember: something is running.
struct WorkingLine: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false

    var body: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(Brand.ember)
                .frame(width: 7, height: 7)
                .opacity(pulse ? 0.35 : 1)
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.8).repeatForever(autoreverses: true), value: pulse)
            Text("Working…").foregroundStyle(.secondary)
        }
        .onAppear { pulse = true }
        .accessibilityElement(children: .combine)
    }
}

struct FailureRow: View {
    let message: String

    var body: some View {
        Label {
            Text(markdown: message).textSelection(.enabled)
        } icon: {
            Image(systemName: "exclamationmark.triangle.fill")
        }
        .foregroundStyle(.red)
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(.red.opacity(0.25), lineWidth: 0.5))
        .accessibilityAddTraits(.isStaticText)
    }
}
