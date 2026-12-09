import AppKit
import SwiftUI
import Textual
import VulcanusCore

enum SettingsTab: Hashable {
    case capabilities, skills, sandbox
}

/// The Settings window (⌘,): capabilities, skills and the sandbox runtime.
struct SettingsView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        TabView(selection: $model.settingsTab) {
            CapabilitiesPane()
                .tabItem { Label("Capabilities", systemImage: "powerplug") }
                .tag(SettingsTab.capabilities)
            SkillsPane()
                .tabItem { Label("Skills", systemImage: "book.pages") }
                .tag(SettingsTab.skills)
            SandboxPane()
                .tabItem { Label("Sandbox", systemImage: "shippingbox") }
                .tag(SettingsTab.sandbox)
        }
        .frame(width: 660, height: 600)
        .tint(Brand.tint)
        .overlay(alignment: .bottom) {
            if let error = model.settingsError {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.red)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .glassSurface(in: Capsule())
                    .padding(12)
                    .onTapGesture { model.settingsError = nil }
            }
        }
    }
}

/// The top of a pane: its icon on a tinted tile, its name in the display face and what it is for.
private struct PaneHeader: View {
    let symbol: String
    let title: String
    let summary: String

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: symbol)
                .font(.system(size: 20, weight: .medium))
                .foregroundStyle(Brand.onTint)
                .frame(width: 44, height: 44)
                .background(Brand.tint, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(Brand.display(22))
                Text(summary).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

/// A capability's kind (MCP, CLI) as the board's mono pill.
private struct KindPill: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.system(size: 9.5, weight: .medium, design: .monospaced))
            .tracking(0.9)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background(Brand.ink.opacity(0.06), in: Capsule())
    }
}

/// The changes-apply note shared by both panes.
private struct ApplyNote: View {
    var body: some View {
        Text(
            "Changes apply on the next turn. Changing skills or CLI capabilities starts a fresh harness session; changing MCP capabilities does so for Codex. Previous messages stay visible, but the new session starts without earlier conversation context."
        )
        .font(.callout)
        .foregroundStyle(.secondary)
    }
}

// MARK: - Capabilities

struct CapabilitiesPane: View {
    @Environment(AppModel.self) private var model
    @State private var loading = true

    var body: some View {
        Form {
            Section {
                PaneHeader(
                    symbol: "powerplug", title: "Capabilities",
                    summary: "The tools the agent can use in every chat: MCP servers and command-line tools found on this Mac.")
                ApplyNote()
            }
            Section {
                if loading && model.capabilities.isEmpty {
                    ProgressView().controlSize(.small).frame(maxWidth: .infinity)
                } else if model.capabilities.isEmpty {
                    Text("No capabilities found.").foregroundStyle(.secondary)
                }
                ForEach(model.capabilities) { capability in
                    Toggle(isOn: Binding(get: { capability.enabled }, set: { model.setCapability(capability, enabled: $0) })) {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Text(capability.name).fontWeight(.medium)
                                if let kind = capability.kind { KindPill(text: kind.rawValue.uppercased()) }
                            }
                            Text(capability.description).font(.callout).foregroundStyle(.secondary)
                            if !capability.available {
                                Label("Unavailable\(capability.reason.map { ": \($0)" } ?? ".")", systemImage: "exclamationmark.triangle.fill")
                                    .font(.callout)
                                    .foregroundStyle(.orange)
                                    .textSelection(.enabled)
                            }
                        }
                    }
                    .toggleStyle(.switch)
                    .disabled(!capability.available)
                    if capability.available {
                        ForEach(capability.settings ?? [], id: \.key) { setting in
                            CapabilitySettingField(capability: capability, setting: setting)
                        }
                    }
                }
            } header: {
                HStack {
                    Text("Capabilities")
                    Spacer()
                    Button("Refresh", systemImage: "arrow.clockwise") { Task { await reload() } }
                        .buttonStyle(.borderless)
                        .disabled(loading)
                }
            }
            if let mcp = model.mcp, !mcp.available, let reason = mcp.reason {
                Section("Routing") {
                    Text(reason).font(.callout).foregroundStyle(.orange).textSelection(.enabled)
                }
            }
        }
        .formStyle(.grouped)
        .task { await reload() }
    }

    private func reload() async {
        loading = true
        await model.loadCapabilities()
        loading = false
    }
}

/// One environment value for a capability (an API key, ...): saved on Return or when focus leaves.
struct CapabilitySettingField: View {
    @Environment(AppModel.self) private var model
    let capability: Capability
    let setting: CapabilitySetting
    @State private var draft = ""
    @FocusState private var focused: Bool

    private var saved: String { model.settings.capabilityEnv[capability.id]?[setting.key] ?? "" }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Group {
                if setting.secret {
                    SecureField(setting.label, text: $draft, prompt: Text("Not set"))
                } else {
                    TextField(setting.label, text: $draft, prompt: Text("Not set"))
                }
            }
            .font(.system(.callout, design: .monospaced))
            .focused($focused)
            .onSubmit(commit)
            .onChange(of: focused) { _, isFocused in if !isFocused { commit() } }
            if let help = setting.help {
                Text(help).font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(.leading, 2)
        .onAppear { draft = saved }
        .onChange(of: saved) { _, value in draft = value }
    }

    private func commit() {
        if draft.trimmingCharacters(in: .whitespacesAndNewlines) != saved {
            model.setCapabilityValue(capability, key: setting.key, value: draft)
        }
    }
}

// MARK: - Skills

struct SkillsPane: View {
    @Environment(AppModel.self) private var model
    @State private var viewing: String?
    @State private var creating = false
    @State private var added: String?

    var body: some View {
        Form {
            Section {
                PaneHeader(
                    symbol: "book.pages", title: "Skills",
                    summary: "Repeatable tasks written down for the agent. Enabled skills are used automatically, only through Vulcanus.")
                ApplyNote()
            }
            Section {
                if let added {
                    Label("“\(added)” was added. New skills are enabled by default; changes apply on your next turn.", systemImage: "checkmark.circle")
                        .foregroundStyle(.secondary)
                }
                if model.skills.skills.isEmpty {
                    Text("No skills yet. Create one here, or import a folder containing SKILL.md and its supporting files.")
                        .foregroundStyle(.secondary)
                }
                ForEach(model.skills.skills) { skill in
                    HStack(alignment: .top, spacing: 12) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(skill.name).fontWeight(.medium)
                            Text(skill.description.isEmpty ? (skill.reason ?? "") : skill.description)
                                .font(.callout).foregroundStyle(.secondary).lineLimit(3)
                            if !skill.available {
                                if !skill.description.isEmpty, let reason = skill.reason {
                                    Text("Unavailable: \(reason)").font(.callout).foregroundStyle(.orange)
                                }
                                Text(skill.path).font(Brand.mono(11)).foregroundStyle(.secondary).textSelection(.enabled)
                            }
                        }
                        Spacer()
                        Button("View") { viewing = skill.id }
                            .accessibilityLabel("View \(skill.name)")
                        Toggle("Enabled", isOn: Binding(get: { skill.enabled }, set: { model.setSkill(skill, enabled: $0) }))
                            .toggleStyle(.switch)
                            .labelsHidden()
                            .disabled(!skill.available)
                            .accessibilityLabel("Enable \(skill.name)")
                    }
                }
            } header: {
                HStack {
                    Text("Skills")
                    Spacer()
                    Button("Import Folder…", systemImage: "folder.badge.plus") { importFolder() }
                    Button("Create Skill…", systemImage: "plus") { creating = true }
                }
                .buttonStyle(.borderless)
            }
            if !model.skills.roots.isEmpty {
                Section {
                    DisclosureGroup("Skills folders") {
                        Text("You can also add folders manually. Earlier folders take precedence when names match.")
                            .font(.callout).foregroundStyle(.secondary)
                        ForEach(model.skills.roots, id: \.self) { root in
                            HStack {
                                Text(Brand.displayPath(root)).font(Brand.mono(11)).textSelection(.enabled)
                                Spacer()
                                Button("Show in Finder", systemImage: "folder") {
                                    let url = URL(filePath: root, directoryHint: .isDirectory)
                                    try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
                                    NSWorkspace.shared.open(url)
                                }
                                .labelStyle(.iconOnly)
                                .buttonStyle(.borderless)
                            }
                        }
                    }
                }
            }
        }
        .formStyle(.grouped)
        .task { model.loadSkills() }
        .sheet(item: Binding(get: { viewing.map(IdentifiedString.init) }, set: { viewing = $0?.value })) { item in
            SkillDetailSheet(id: item.value)
        }
        .sheet(isPresented: $creating) {
            SkillForm { id in
                added = id
                viewing = id
            }
        }
    }

    private func importFolder() {
        do {
            if let id = try model.importSkill() {
                added = id
                viewing = id
            }
        } catch {
            model.settingsError = "Could not import the skill: \(error.userMessage)"
        }
    }
}

struct IdentifiedString: Identifiable {
    let value: String
    var id: String { value }
}

/// A skill as the agent sees it: its instructions rendered, the SKILL.md source and its files.
struct SkillDetailSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let id: String
    @State private var detail: SkillDetail?
    @State private var failure: String?

    /// SKILL.md without its YAML frontmatter.
    private var instructions: String {
        guard let content = detail?.content else { return "" }
        let pattern = /^(?:\u{FEFF})?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/
        return content.replacing(pattern, with: "", maxReplacements: 1).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(detail?.skill.name ?? id).font(Brand.display(24))
                Spacer()
                Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
            }
            .padding(20)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let failure {
                        Text(failure).foregroundStyle(.red)
                    } else if let detail {
                        if !detail.skill.available {
                            Label("Unavailable: \(detail.skill.reason ?? "")", systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                        }
                        Text(detail.skill.description).foregroundStyle(.secondary)
                        MarkdownText(instructions.isEmpty ? "This skill has no instructions yet." : instructions)
                        DisclosureGroup("SKILL.md source") {
                            Text(detail.content)
                                .font(Brand.mono(11.5))
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(10)
                                .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
                        }
                        DisclosureGroup("Bundled files (\(detail.files.count))") {
                            VStack(alignment: .leading, spacing: 3) {
                                ForEach(detail.files, id: \.self) { Text($0).font(Brand.mono(11.5)).foregroundStyle(.secondary) }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        Text(Brand.displayPath(detail.skill.path)).font(Brand.mono(11)).foregroundStyle(.secondary).textSelection(.enabled)
                    } else {
                        ProgressView().controlSize(.small)
                    }
                }
                .padding(20)
            }
        }
        .frame(width: 600, height: 560)
        .task {
            do { detail = try model.readSkill(id) } catch { failure = "Could not read this skill: \(error.userMessage)" }
        }
    }
}

/// Describe a repeatable task and how the agent should complete it.
struct SkillForm: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var onCreated: (String) -> Void
    @State private var name = ""
    @State private var description = ""
    @State private var instructions = ""
    @State private var failure: String?

    private var nameValid: Bool { name.wholeMatch(of: /[a-z0-9]+(-[a-z0-9]+)*/) != nil && name.utf8.count <= 64 }
    private var complete: Bool {
        nameValid && !description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(spacing: 0) {
            Form {
                Section {
                    Text("Describe a repeatable task and how the agent should complete it. Your skill is saved in Vulcanus and stays available across app launches.")
                        .font(.callout).foregroundStyle(.secondary)
                }
                Section {
                    TextField("Name", text: $name, prompt: Text("interview-summary"))
                        .font(Brand.mono(13))
                    Text("Lowercase letters, numbers and single hyphens, up to 64 characters.")
                        .font(.caption)
                        .foregroundStyle(name.isEmpty || nameValid ? AnyShapeStyle(.secondary) : AnyShapeStyle(.orange))
                    TextField(
                        "When should the agent use this?", text: $description,
                        prompt: Text("Use when asked to summarize interviews into themes and supporting quotes."), axis: .vertical
                    )
                    .lineLimit(2...4)
                }
                Section("Instructions") {
                    TextEditor(text: $instructions)
                        .font(.body)
                        .frame(minHeight: 180)
                        .overlay(alignment: .topLeading) {
                            if instructions.isEmpty {
                                Text("Describe the steps to follow, the output to produce, and when to ask for clarification. Markdown is supported.")
                                    .foregroundStyle(.secondary)
                                    .padding(.top, 1)
                                    .padding(.leading, 5)
                                    .allowsHitTesting(false)
                            }
                        }
                }
                if let failure {
                    Section { Label(failure, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red) }
                }
            }
            .formStyle(.grouped)
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Create Skill", action: create).keyboardShortcut(.defaultAction).disabled(!complete)
            }
            .padding(16)
        }
        .frame(width: 560, height: 600)
    }

    private func create() {
        do {
            let id = try model.createSkill(NewSkill(name: name, description: description, instructions: instructions))
            dismiss()
            onCreated(id)
        } catch {
            failure = "Could not create the skill: \(error.userMessage)"
        }
    }
}

// MARK: - Sandbox

struct SandboxPane: View {
    @Environment(AppModel.self) private var model
    @State private var copied: String?

    private var status: SandboxStatus? { model.sandbox }
    private var preparing: Bool { model.sandboxBusy == .preparing || status?.preparing == true }
    private var busy: Bool { model.sandboxBusy != nil || status?.preparing == true }

    private var summary: String {
        guard let status else { return "Checking runtime…" }
        if preparing { return "Preparing Python and packages… The first download may take a few minutes." }
        if model.sandboxBusy == .refreshing { return "Refreshing runtime and harness discovery…" }
        if !status.supported { return "Not supported on this system; runs here are not sandboxed." }
        return status.ready
            ? "Ready. Harnesses and their tools run in the macOS sandbox."
            : "Not ready. Agent runs are blocked until the private Python runtime is prepared."
    }

    var body: some View {
        Form {
            Section {
                PaneHeader(
                    symbol: "shippingbox", title: "Sandbox",
                    summary: "Agents run inside macOS's built-in sandbox, with a private Python and their own sign-ins.")
            }
            Section("Status") {
                Label {
                    Text(summary).fontWeight(.medium)
                } icon: {
                    if preparing {
                        // Working: the forge light's pulse, as everywhere else in the app.
                        WorkingDot().frame(width: 16)
                    } else if busy {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: status?.ready == true ? "checkmark.seal.fill" : "exclamationmark.triangle.fill")
                            .foregroundStyle(status?.ready == true ? AnyShapeStyle(Brand.tint) : AnyShapeStyle(.orange))
                    }
                }
                if let reason = status?.reason, status?.ready != true {
                    Text(reason).font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
                }
                if let notice = model.sandboxNotice {
                    Text(notice).font(.callout).foregroundStyle(.secondary)
                }
                if status?.supported == true && status?.ready != true {
                    Text("Agents run inside macOS's built-in sandbox, which needs nothing installed. Preparation downloads a private Python with NumPy and pandas; it changes nothing else on this Mac.")
                        .font(.callout).foregroundStyle(.secondary)
                }
                if let python = status?.python, status?.ready == true {
                    LabeledContent("Python") { Text(python.version).font(Brand.mono(12)) }
                    LabeledContent("NumPy") { Text(python.numpy).font(Brand.mono(12)) }
                    LabeledContent("pandas") { Text(python.pandas).font(Brand.mono(12)) }
                }
                HStack {
                    if status?.supported == true && status?.ready != true {
                        Button(preparing ? "Preparing Python…" : "Prepare Python Environment") { Task { await model.prepareSandbox() } }
                            .buttonStyle(.borderedProminent)
                            .disabled(busy)
                    }
                    if preparing {
                        Button("Cancel") { model.cancelSandboxPreparation() }
                    }
                    Spacer()
                    Button("Refresh Status") { Task { await model.refreshSandbox() } }
                        .disabled(busy)
                }
            }
            if status?.supported == true {
                Section {
                    Text("Agents sign in to their own private profiles, separate from your normal logins. Sign in once per harness, then refresh status to reload harnesses and models.")
                        .font(.callout).foregroundStyle(.secondary)
                    // Only harnesses installed on this Mac.
                    ForEach(model.harnesses.filter(\.installed).map(\.id)) { harness in
                        if let command = status?.loginCommands?[harness.rawValue] {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(harness.displayName).fontWeight(.medium)
                                    Spacer()
                                    Button(copied == harness.rawValue ? "Copied" : "Copy Command") {
                                        NSPasteboard.general.clearContents()
                                        NSPasteboard.general.setString(command, forType: .string)
                                        copied = harness.rawValue
                                    }
                                    Button("Sign In in Terminal") { model.signIn(with: command, harness: harness.rawValue) }
                                }
                                // Shown with the home folder as ~ (the copied command stays complete).
                                Text(Brand.displayPath(command.replacingOccurrences(of: "'", with: "")))
                                    .font(Brand.mono(11))
                                    .foregroundStyle(.secondary)
                                    .textSelection(.enabled)
                                    .lineLimit(1)
                                    .truncationMode(.head)
                                    .help(command)
                            }
                        }
                    }
                    if let root = status?.profileRoot {
                        LabeledContent("Private profiles") {
                            Text(Brand.displayPath(root)).font(Brand.mono(11)).textSelection(.enabled)
                        }
                    }
                } header: {
                    Text("Private harness logins")
                }
            }
        }
        .formStyle(.grouped)
        .task { if model.sandbox == nil { await model.refreshSandbox() } }
    }
}
