import AppKit
import Foundation
import VulcanusCore

/// Capabilities, skills and the sandbox runtime, as the Settings window uses them.
/// Mirrors `capability-settings.tsx`, `skill-library.tsx` and `sandbox-runtime.tsx`.
extension AppModel {
    // MARK: - Capabilities

    func loadCapabilities() async {
        guard let backend else { return }
        do {
            capabilities = try await backend.harnesses.listCapabilities()
            settingsError = nil
        } catch {
            settingsError = "Could not load capabilities: \(error.userMessage)"
        }
        await refreshCapabilities()
    }

    func setCapability(_ capability: Capability, enabled: Bool) {
        guard let backend else { return }
        var flags = settings.capabilityEnabled
        flags[capability.id] = enabled
        do {
            settings = try backend.settings.save(capabilityEnabled: flags)
            if let index = capabilities.firstIndex(where: { $0.id == capability.id }) { capabilities[index].enabled = enabled }
            settingsError = nil
            Task { await refreshCapabilities() }
        } catch {
            settingsError = "Could not save \(capability.name): \(error.userMessage). Try again."
        }
    }

    /// Saves one environment value for a capability; a blank value removes it.
    func setCapabilityValue(_ capability: Capability, key: String, value: String) {
        guard let backend else { return }
        var all = settings.capabilityEnv
        var values = all[capability.id] ?? [:]
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { values[key] = nil } else { values[key] = trimmed }
        all[capability.id] = values.isEmpty ? nil : values
        do {
            settings = try backend.settings.save(capabilityEnv: all)
            settingsError = nil
            Task { await refreshCapabilities() }
        } catch {
            settingsError = "Could not save \(capability.name): \(error.userMessage). Try again."
        }
    }

    // MARK: - Skills

    func loadSkills() {
        guard let backend else { return }
        do {
            skills = try backend.harnesses.listSkills()
            settingsError = nil
        } catch {
            settingsError = "Could not load skills: \(error.userMessage)"
        }
    }

    func setSkill(_ skill: Skill, enabled: Bool) {
        guard let backend else { return }
        var flags = settings.skillEnabled
        flags[skill.id] = enabled
        do {
            settings = try backend.settings.save(skillEnabled: flags)
            loadSkills()
        } catch {
            settingsError = "Could not save \(skill.name): \(error.userMessage). Try again."
        }
    }

    func readSkill(_ id: String) throws -> SkillDetail {
        guard let backend else { throw VulcanusError("Vulcanus is still starting.") }
        return try backend.harnesses.readSkill(id)
    }

    /// Creates a skill; returns its id.
    func createSkill(_ draft: NewSkill) throws -> String {
        guard let backend else { throw VulcanusError("Vulcanus is still starting.") }
        let id = try backend.harnesses.createSkill(draft)
        loadSkills()
        return id
    }

    /// Asks for a folder containing SKILL.md and copies it into Vulcanus; `nil` when cancelled.
    func importSkill() throws -> String? {
        guard let backend else { throw VulcanusError("Vulcanus is still starting.") }
        guard let folder = FolderPicker.choose(title: "Choose a skill folder containing SKILL.md") else { return nil }
        let id = try backend.harnesses.importSkill(from: URL(filePath: folder, directoryHint: .isDirectory))
        loadSkills()
        return id
    }

    // MARK: - Sandbox runtime

    /// Checks the runtime again; when ready, reloads harnesses and models.
    func refreshSandbox() async {
        guard let backend else { return }
        sandboxBusy = .refreshing
        defer { sandboxBusy = nil }
        let status = await backend.harnesses.sandboxStatus()
        sandbox = status
        if status.ready { await refreshRuntime() }
    }

    /// Provisions the private Python runtime (may download packages).
    func prepareSandbox() async {
        guard let backend else { return }
        sandboxBusy = .preparing
        sandboxNotice = nil
        defer { sandboxBusy = nil }
        do {
            let status = try await backend.harnesses.prepareSandbox()
            sandbox = status
            settingsError = nil
            if status.ready { await refreshRuntime() }
        } catch {
            if sandboxCancelled {
                sandboxNotice = "Preparation cancelled. Nothing is ready yet; prepare again when you want to resume."
            } else {
                settingsError = "Could not prepare the sandbox: \(error.userMessage). Try again after resolving the problem."
            }
        }
        sandboxCancelled = false
    }

    func cancelSandboxPreparation() {
        guard let backend else { return }
        sandboxCancelled = backend.harnesses.cancelSandboxPrepare()
    }

    /// Opens Terminal running a harness's login inside the sandbox's private profile.
    func signIn(with command: String, harness: String) {
        let script = FileManager.default.temporaryDirectory.appending(path: "vulcanus-sign-in-\(harness).command")
        let body = "#!/bin/sh\nclear\necho 'Signing in to \(harness) inside the Vulcanus sandbox. Close this window when done.'\n\(command)\n"
        do {
            try Data(body.utf8).write(to: script, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: script.path)
            NSWorkspace.shared.open(script)
        } catch {
            settingsError = "Could not open Terminal: \(error.userMessage). Copy the command instead."
        }
    }
}

enum SandboxActivity: Equatable {
    case preparing
    case refreshing
}
