import Foundation
import Testing
@testable import VulcanusCore

// Ported from the tests in `skills.rs`.
@Suite struct SkillTests {
    @discardableResult
    func writeSkill(_ root: URL, _ name: String, _ description: String) throws -> URL {
        let directory = root.appending(path: name, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data("---\nname: \(name)\ndescription: >-\n  \(description)\nlicense: MIT\n---\nRead the references when relevant.\n".utf8)
            .write(to: directory.appending(path: "SKILL.md"))
        return directory
    }

    func write(_ text: String, to url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(text.utf8).write(to: url)
    }

    func read(_ url: URL) throws -> String { try String(contentsOf: url, encoding: .utf8) }

    func count(_ url: URL) throws -> Int { try FileManager.default.contentsOfDirectory(atPath: url.path).count }

    @Test func discoversValidSkillsAndReportsInvalidOnesWithPrecedence() throws {
        let temp = try temporaryDirectory()
        let local = temp.appending(path: "local")
        let bundled = temp.appending(path: "bundled")
        try writeSkill(bundled, "interviews", "Bundled workflow.")
        try writeSkill(local, "interviews", "User workflow.")
        let invalid = try writeSkill(local, "broken", "Will fail validation.")
        try write("---\nname: another-name\ndescription: Wrong folder.\n---\n", to: invalid.appending(path: "SKILL.md"))
        try writeSkill(bundled, "broken", "Must not replace an invalid local override.")
        try write("Not a skill", to: local.appending(path: "README.md"))
        let skills = SkillCatalogStore(roots: [local, bundled, temp.appending(path: "missing")])
        let listed = try skills.list(settings: AppSettings(skillEnabled: ["interviews": false])).skills
        #expect(listed.count == 2)
        #expect(listed[0].available == false)
        #expect(listed[0].reason?.contains("match its folder") == true)
        #expect(listed[1].description == "User workflow.")
        #expect(listed[1].enabled == false)
    }

    @Test func snapshotsExcludeDisabledSkillsAndCaptureResourcesUntilReleased() throws {
        let temp = try temporaryDirectory()
        let source = temp.appending(path: "source")
        let skill = try writeSkill(source, "interviews", "Analyze interviews.")
        try write("original", to: skill.appending(path: "references/template.md"))
        try writeSkill(source, "disabled", "Never mounted.")
        let skills = SkillCatalogStore(roots: [source])
        let settings = AppSettings(skillEnabled: ["disabled": false])
        let snapshots = temp.appending(path: "snapshots")
        var snapshot: SkillSnapshot? = try skills.snapshot(in: snapshots, settings: settings)
        let path = snapshot!.directory
        let fingerprint = snapshot!.fingerprint
        #expect(!FileManager.default.fileExists(atPath: path.appending(path: "disabled").path))
        #expect(try read(path.appending(path: "interviews/references/template.md")) == "original")
        var reused: SkillSnapshot? = try skills.snapshot(in: snapshots, settings: settings)
        #expect(reused === snapshot)
        try write("changed but still disabled", to: source.appending(path: "disabled/SKILL.md"))
        #expect(try skills.snapshot(in: snapshots, settings: settings).fingerprint == fingerprint)
        try write("updated", to: skill.appending(path: "references/template.md"))
        let updated = try skills.snapshot(in: snapshots, settings: settings)
        #expect(updated.fingerprint != fingerprint)
        #expect(try read(path.appending(path: "interviews/references/template.md")) == "original")
        let none = try skills.snapshot(in: snapshots, settings: AppSettings(skillEnabled: ["interviews": false, "disabled": false]))
        #expect(try count(none.directory) == 0)
        #expect(none.fingerprint != updated.fingerprint)
        #expect(none.entries.isEmpty)
        snapshot = nil
        #expect(FileManager.default.fileExists(atPath: path.path))
        reused = nil
        #expect(!FileManager.default.fileExists(atPath: path.path))
        // No harness discovery folders were created next to the sources.
        for name in [".agents", ".claude", ".opencode"] {
            #expect(!FileManager.default.fileExists(atPath: source.appending(path: name).path))
        }
    }

    @Test func metadataHandlesYAMLAndRejectsMissingOrMalformedFields() throws {
        let parsed = try SkillCatalogStore.metadata(Data("---\r\nname: report\r\ndescription: 'Create reports: use evidence.'\r\n---\r\nBody".utf8))
        #expect(parsed.description == "Create reports: use evidence.")
        let folded = try SkillCatalogStore.metadata(Data("\u{feff}---\nname: report\ndescription: >-\n  Folded\n  text.\nlicense: MIT\n---\n".utf8))
        #expect(folded.description == "Folded text.")
        for text in [
            "no frontmatter", "---\nname: report\n---", "---\nname: report\ndescription: ''\n---", "---\nname: ../escape\ndescription: bad\n---",
            "---\nname: report\ndescription: [bad]\n---", "---\nname: report",
        ] {
            #expect(throws: VulcanusError.self, "\(text)") { try SkillCatalogStore.metadata(Data(text.utf8)) }
        }
    }

    @Test func createdSkillsPersistWithSafeMetadataAndCanBeReadAndMounted() throws {
        let temp = try temporaryDirectory()
        let user = temp.appending(path: "user-skills")
        let skills = SkillCatalogStore(roots: [user])
        let description = "Use when asked for notes: preserve quotes.\n---\nname: unwanted"
        let instructions = "# Workflow\n\nRead the notes, then save a report.\n"
        #expect(try skills.create(NewSkill(name: "meeting-notes", description: description, instructions: instructions)) == "meeting-notes")
        // Reopening the catalog proves persistence beyond this instance.
        let reopened = SkillCatalogStore(roots: [user])
        let listed = try reopened.list(settings: .default).skills
        #expect(listed[0].enabled && listed[0].available)
        let detail = try reopened.read("meeting-notes", settings: .default)
        #expect(detail.skill.description == description)
        #expect(detail.files == ["SKILL.md"])
        #expect(detail.content.contains(instructions.trimmingCharacters(in: .whitespacesAndNewlines)))
        let parsed = try SkillCatalogStore.metadata(Data(detail.content.utf8))
        #expect(parsed == SkillCatalogStore.Metadata(name: "meeting-notes", description: description))
        let snapshot = try reopened.snapshot(in: temp.appending(path: "snapshots"), settings: .default)
        #expect(try read(snapshot.directory.appending(path: "meeting-notes/SKILL.md")) == detail.content)
        let original = try Data(contentsOf: user.appending(path: "meeting-notes/SKILL.md"))
        #expect(throws: VulcanusError.self) {
            try reopened.create(NewSkill(name: "meeting-notes", description: "Replacement", instructions: "Replace it"))
        }
        #expect(try Data(contentsOf: user.appending(path: "meeting-notes/SKILL.md")) == original)
        #expect(throws: VulcanusError.self) { try reopened.create(NewSkill(name: "../escape", description: "Invalid", instructions: "x")) }
        #expect(throws: VulcanusError.self) { try reopened.create(NewSkill(name: "empty", description: "", instructions: "x")) }
        #expect(throws: VulcanusError("Add instructions describing what this skill should do.")) {
            try reopened.create(NewSkill(name: "empty", description: "Description", instructions: "  "))
        }
        #expect(throws: VulcanusError("Skill not found. Refresh the skills list and try again.")) {
            try reopened.read("../escape", settings: .default)
        }
        #expect(try count(user) == 1)
    }

    @Test func importsCompleteFoldersWithoutOverwritingSourcesOrBundledSkills() throws {
        let temp = try temporaryDirectory()
        let user = temp.appending(path: "user-skills")
        let bundled = temp.appending(path: "bundled")
        let incoming = temp.appending(path: "incoming")
        let source = try writeSkill(incoming, "interviews", "Use for interviews.")
        try write("Group by topic.", to: source.appending(path: "references/outline.md"))
        let skills = SkillCatalogStore(roots: [user, bundled])
        #expect(try skills.importFolder(source) == "interviews")
        #expect(try skills.read("interviews", settings: .default).files == ["SKILL.md", "references/outline.md"])
        #expect(try read(user.appending(path: "interviews/references/outline.md")) == "Group by topic.")
        try write("Updated original.", to: source.appending(path: "references/outline.md"))
        #expect(try read(user.appending(path: "interviews/references/outline.md")) == "Group by topic.")
        #expect(throws: VulcanusError.self) { try skills.importFolder(source) }
        try writeSkill(bundled, "reports", "Bundled workflow.")
        let duplicate = try writeSkill(incoming, "reports", "Incoming duplicate.")
        #expect(throws: VulcanusError.self) { try skills.importFolder(duplicate) }
        #expect(!FileManager.default.fileExists(atPath: user.appending(path: "reports").path))
        let invalid = try writeSkill(incoming, "broken", "Invalid metadata.")
        try write("Missing frontmatter", to: invalid.appending(path: "SKILL.md"))
        #expect(throws: VulcanusError.self) { try skills.importFolder(invalid) }
        #expect(!FileManager.default.fileExists(atPath: user.appending(path: "broken").path))
        #expect(try count(user) == 1, "staging folders must not remain")
        // A folder with malformed metadata remains inspectable when added manually.
        try FileManager.default.moveItem(at: invalid, to: user.appending(path: "broken"))
        #expect(try skills.read("broken", settings: .default).content == "Missing frontmatter")
    }

    @Test func importsPreserveScriptPermissionsAndRejectSymlinkResources() throws {
        let temp = try temporaryDirectory()
        let user = temp.appending(path: "user-skills")
        let incoming = temp.appending(path: "incoming")
        let source = try writeSkill(incoming, "report", "Create reports.")
        try write("#!/bin/sh\nprintf report\n", to: source.appending(path: "run.sh"))
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: source.appending(path: "run.sh").path)
        let skills = SkillCatalogStore(roots: [user])
        _ = try skills.importFolder(source)
        #expect(FileManager.default.isExecutableFile(atPath: user.appending(path: "report/run.sh").path))
        let unsafeSource = try writeSkill(incoming, "unsafe-skill", "Should not be imported.")
        try FileManager.default.createSymbolicLink(at: unsafeSource.appending(path: "external"), withDestinationURL: temp)
        #expect(throws: VulcanusError("Skill folders cannot contain symlinks; copy the files instead")) { try skills.importFolder(unsafeSource) }
        #expect(!FileManager.default.fileExists(atPath: user.appending(path: "unsafe-skill").path))
    }

    @Test func preservesExecutableScriptsAndRejectsSymlinks() throws {
        let temp = try temporaryDirectory()
        let source = temp.appending(path: "source")
        let skill = try writeSkill(source, "report", "Create a report.")
        let script = skill.appending(path: "scripts/run.sh")
        try write("#!/bin/sh\nprintf report\n", to: script)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: script.path)
        let skills = SkillCatalogStore(roots: [source])
        let snapshots = temp.appending(path: "snapshots")
        let snapshot = try skills.snapshot(in: snapshots, settings: .default)
        #expect(FileManager.default.isExecutableFile(atPath: snapshot.directory.appending(path: "report/scripts/run.sh").path))
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: script.path)
        #expect(try skills.snapshot(in: snapshots, settings: .default).fingerprint != snapshot.fingerprint)
        try write("outside the skill", to: temp.appending(path: "secret"))
        try FileManager.default.createSymbolicLink(at: skill.appending(path: "leaked"), withDestinationURL: temp.appending(path: "secret"))
        let listed = try skills.list(settings: .default).skills
        #expect(listed[0].available == false)
        #expect(listed[0].reason?.contains("symlink") == true)
        let rejected = try skills.snapshot(in: snapshots, settings: .default)
        #expect(!FileManager.default.fileExists(atPath: rejected.directory.appending(path: "report").path))
    }

    @Test func noticeListsEachSkillWithItsSnapshotPath() throws {
        let temp = try temporaryDirectory()
        let source = temp.appending(path: "source")
        try writeSkill(source, "report", "Create a report.")
        let snapshot = try SkillCatalogStore(roots: [source]).snapshot(in: temp.appending(path: "snapshots"), settings: .default)
        let notice = snapshot.notice
        #expect(notice.contains("[Skills available through Vulcanus for this run]"))
        #expect(notice.contains(#""name":"report""#))
        #expect(notice.contains(snapshot.directory.appending(path: "report/SKILL.md").path))
    }

    @Test func theBundledChartSkillIsValid() throws {
        let checkout = try #require(AppPaths.developmentCheckout())
        let skills = SkillCatalogStore(roots: [checkout.appending(path: "skills")])
        let chart = try #require(try skills.list(settings: .default).skills.first { $0.id == "chart-selection" })
        #expect(chart.available, "\(chart.reason ?? "")")
    }
}
