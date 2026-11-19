import SwiftUI
import VulcanusCore

/// A run of steps between replies: reasoning and tool calls, compact and expandable.
struct TraceGroup: View {
    let parts: [MessagePart]
    let streaming: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                switch part {
                case .reasoning(let text, let live):
                    ReasoningRow(text: text, running: live)
                case .tool(let tool):
                    ToolRow(tool: tool, streaming: streaming)
                default:
                    EmptyView()
                }
            }
        }
        .padding(.vertical, 2)
        .padding(.leading, 10)
        .overlay(alignment: .leading) {
            Rectangle().fill(.separator).frame(width: 1)
        }
    }
}

/// Open while the harness is thinking; collapses once the thought is complete.
struct ReasoningRow: View {
    let text: String
    let running: Bool
    @State private var expanded: Bool?

    var body: some View {
        DisclosureGroup(isExpanded: Binding(get: { expanded ?? running }, set: { expanded = $0 })) {
            Text(text)
                .font(.callout)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 2)
        } label: {
            TraceLine(icon: running ? nil : "checkmark.circle", title: Text(running ? "Thinking" : "Thought"), running: running)
        }
    }
}

struct ToolRow: View {
    let tool: ToolPart
    let streaming: Bool
    static let maxOutput = 8000

    var body: some View {
        let label = ToolLabel(name: tool.toolName, input: tool.input)
        if tool.isFinished {
            let failed = tool.state == .outputError
            DisclosureGroup {
                ToolOutput(text: truncate(failed ? (tool.errorText ?? "") : stringify(tool.output), Self.maxOutput))
            } label: {
                TraceLine(icon: failed ? "exclamationmark.circle" : label.icon, title: label.title, failed: failed)
            }
        } else {
            // No result yet: still running, or the turn ended before the tool reported back.
            TraceLine(icon: streaming ? nil : label.icon, title: label.title, running: streaming)
                .padding(.leading, 18)
        }
    }
}

/// One step: an icon (or a spinner while it runs) and its title.
struct TraceLine: View {
    let icon: String?
    let title: Text
    var running = false
    var failed = false

    var body: some View {
        HStack(spacing: 7) {
            Group {
                if running {
                    ProgressView().controlSize(.mini)
                } else if let icon {
                    Image(systemName: icon)
                }
            }
            .frame(width: 14)
            title.lineLimit(1).truncationMode(.middle)
        }
        .font(.callout)
        .foregroundStyle(failed ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
        .padding(.vertical, 2)
    }
}

struct ToolOutput: View {
    let text: String

    var body: some View {
        ScrollView {
            Text(text.isEmpty ? "(no output)" : text)
                .font(Brand.mono(11.5))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(10)
        }
        .frame(maxHeight: 240)
        .fixedSize(horizontal: false, vertical: true)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .padding(.top, 4)
    }
}

/// A friendly label for the many tool naming schemes the three harnesses use.
struct ToolLabel {
    let title: Text
    let icon: String

    init(name: String, input: JSONValue) {
        let arguments = input.object ?? [:]
        let first = arguments.keys.sorted().compactMap { arguments[$0]?.string }.first
        let detail = (input["command"].string ?? input["query"].string ?? input["file_path"].string ?? input["path"].string ?? first)?
            .split(separator: "\n", omittingEmptySubsequences: false).first.map(String.init)
        func titled(_ text: String) -> Text {
            guard let detail, !detail.isEmpty else { return Text(text) }
            return Text(text) + Text("  " + truncate(detail, 90)).font(Brand.mono(11.5))
        }
        // Claude: mcp__server__tool; Codex: server.tool
        if let match = name.wholeMatch(of: /mcp__(.+?)__(.+)/) ?? name.wholeMatch(of: /([\w-]+)\.([\w-]+)/) {
            title = titled("\(match.1) · \(match.2)")
            icon = "powerplug"
        } else if name.contains(/(?i)bash|shell|exec|command/) {
            title = titled("Ran")
            icon = "terminal"
        } else if name.contains(/(?i)edit|write|patch|notebook/) {
            title = titled(name)
            icon = "square.and.pencil"
        } else if name.contains(/(?i)grep|glob|search|find|fetch|web/) {
            title = titled(name)
            icon = "magnifyingglass"
        } else {
            title = titled(name)
            icon = "wrench.and.screwdriver"
        }
    }
}

func truncate(_ text: String, _ max: Int) -> String {
    text.count > max ? String(text.prefix(max)) + "…" : text
}
