import Foundation
import VulcanusCore

/// Buffers a run's events off the main actor; the UI drains them in batches.
final class EventBuffer: Sendable {
    private let pending = Locked<[ChatEvent]>([])

    /// Returns `true` when the buffer was empty, so the caller schedules one drain.
    func push(_ event: ChatEvent) -> Bool {
        pending.withLock { events in
            events.append(event)
            return events.count == 1
        }
    }

    func drain() -> [ChatEvent] {
        pending.withLock { events in
            defer { events = [] }
            return events
        }
    }
}

extension AppModel {
    /// The saved chat on screen, once its first turn has started.
    var currentSummary: ChatSummary? { history.first { $0.id == chat.id } }

    var windowTitle: String { currentSummary?.title ?? "New Chat" }

    func refreshHistory() {
        guard let backend else { return }
        do {
            history = try backend.chats.list()
        } catch {
            Log.error("Cannot list chats: \(error.userMessage)")
        }
    }

    /// Starts a turn with the composer's text on the selected harness, model and effort.
    /// Sends `text`, with the files selected on the board attached as context.
    func send(_ text: String) {
        let files = board.contextEntries.map(\.path)
        let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let prompt = SelectedFiles.compose(typed, paths: files)
        guard let backend, !typed.isEmpty, !chat.isRunning, disabledReason == nil, let cwd = settings.cwd else { return }
        let request = RunRequest(
            chatID: chat.id, harness: settings.harness, prompt: prompt, cwd: cwd, model: model?.id, effort: effort?.id)
        let session = chat
        session.begin(prompt: prompt, runID: request.runID)
        if !files.isEmpty { board.selectionSent = true }
        let buffer = EventBuffer()
        do {
            try backend.harnesses.startRun(request) { [weak self] event in
                guard buffer.push(event) else { return }
                Task { @MainActor in
                    // Coalesce token-sized deltas: one render per ~50 ms, not per token.
                    try? await Task.sleep(for: .milliseconds(50))
                    for event in buffer.drain() {
                        session.apply(event)
                        if event.isTerminal { self?.turnEnded(session) }
                    }
                }
            }
        } catch {
            session.apply(.error(message: error.userMessage))
            turnEnded(session)
        }
        // The chat is recorded when the run begins; show it in the history right away.
        Task {
            try? await Task.sleep(for: .milliseconds(300))
            refreshHistory()
        }
    }

    func stop() {
        guard let runID = chat.runID else { return }
        backend?.harnesses.cancelRun(runID)
    }

    /// Saves the transcript after a turn ends (finished, failed or stopped).
    private func turnEnded(_ session: ChatSession) {
        guard let backend else { return }
        do {
            try backend.chats.saveMessages(session.id, session.messages)
        } catch {
            Log.error("Cannot save the chat: \(error.userMessage)")
        }
        refreshHistory()
        // Look at the folder once more in case a change slipped past the watcher.
        board.refresh()
    }

    /// Earlier chats stay saved; a new chat only gets a row once its first turn starts.
    func newChat() {
        guard !chat.isRunning else { return }
        chat = ChatSession()
    }

    /// Reopens a saved chat with its harness, folder, model and effort.
    func open(_ summary: ChatSummary) {
        guard let backend, summary.id != chat.id, !chat.isRunning else { return }
        do {
            guard let saved = try backend.chats.load(summary.id) else {
                refreshHistory()
                return
            }
            restore(saved.chat)
            chat = ChatSession(id: saved.chat.id, messages: saved.messages)
        } catch {
            Log.error("Cannot open the chat: \(error.userMessage)")
        }
    }

    func delete(_ summary: ChatSummary) {
        guard let backend else { return }
        do {
            try backend.chats.delete(summary.id)
            if summary.id == chat.id { chat = ChatSession() }
            refreshHistory()
        } catch {
            Log.error("Cannot delete the chat: \(error.userMessage)")
        }
    }

    /// A conversation belongs to one harness: picking another harness's model starts a new one.
    func pickModel(_ harness: HarnessID, _ id: String) {
        let switching = harness != settings.harness
        selectModel(harness, id)
        if switching && !chat.messages.isEmpty { newChat() }
    }
}
