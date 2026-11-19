import * as React from "react";
import { useChat } from "@ai-sdk/react";
import type { UIMessage } from "ai";
import { FolderOpenIcon } from "lucide-react";
import { Board, type BoardSelectionHandle } from "@/components/board/board";
import { composeSelected } from "../../../shared/selected-files";
import { CapabilitiesProvider } from "@/lib/capabilities";
import { Button } from "@/components/ui/button";
import { EmptyContent } from "@/components/ui/empty";
import { MessageScrollerProvider } from "@/components/ui/message-scroller";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useDirectory } from "@/hooks/use-directory";
import { useHarness } from "@/hooks/use-harness";
import { HarnessTransport, type RunConfig } from "@/lib/harness-transport";
import { api } from "@/lib/rpc";
import type { ChatSummary } from "../../../shared/chats";
import type { HarnessId } from "../../../shared/harness";
import { ChatHistory } from "./chat-history";
import { Composer } from "./composer";
import { ChatHeader } from "./header";
import { Thread, ThreadEmpty } from "./thread";

const STARTERS = ["Transcribe the audio in this folder", "Summarize what is in this folder", "Redact personal names in the text files"];

export function ChatApp() {
	const harness = useHarness();
	const { settings } = harness;
	const active = harness.harness;
	const dir = useDirectory(settings.cwd);
	const [showBoard, setShowBoard] = React.useState(false);

	// The chat on screen. `messages` seeds `useChat` when the id changes (a reopened chat).
	const [chat, setChat] = React.useState<{ id: string; messages: UIMessage[] }>(() => ({ id: crypto.randomUUID(), messages: [] }));
	const [draft, setDraft] = React.useState("");
	// The files selected on the board ride along with the next message; once sent, not again
	// until the selection changes.
	const [selected, setSelected] = React.useState<string[]>([]);
	const [selectionSent, setSelectionSent] = React.useState(false);
	const boardSelection = React.useRef<BoardSelectionHandle | null>(null);
	const onSelectionChange = React.useCallback((paths: string[]) => {
		setSelected((prev) => {
			if (prev.length === paths.length && prev.every((p, i) => p === paths[i])) return prev;
			setSelectionSent(false);
			return paths;
		});
	}, []);
	const attached = selectionSent ? [] : selected;

	// The transport outlives renders; it reads the current selection when a turn starts.
	const config = React.useRef<RunConfig>({ harness: settings.harness, cwd: settings.cwd });
	config.current = { harness: settings.harness, cwd: settings.cwd, model: harness.model?.id, effort: harness.effort?.id };
	const transport = React.useMemo(() => new HarnessTransport(() => config.current), []);

	const { messages, sendMessage, status, stop, error } = useChat({ id: chat.id, messages: chat.messages, transport });
	const busy = status === "submitted" || status === "streaming";

	// Earlier chats stay saved; a new chat only gets a row once its first turn starts.
	const newChat = React.useCallback(() => {
		setChat({ id: crypto.randomUUID(), messages: [] });
		setDraft("");
	}, []);

	const openChat = async (summary: ChatSummary) => {
		if (summary.id === chat.id) return;
		const saved = await api.loadChat({ chatId: summary.id });
		if (!saved) throw new Error("This chat no longer exists.");
		harness.restoreChat(saved.chat);
		setChat({ id: saved.chat.id, messages: saved.messages as UIMessage[] });
		setDraft("");
	};

	// A conversation belongs to one harness and one folder, so changing either starts a new one.
	const selectModel = (id: HarnessId, modelId: string) => {
		const switching = id !== settings.harness;
		harness.selectModel(id, modelId);
		if (switching) newChat();
	};
	const pickFolder = async () => {
		const { path } = await api.pickFolder({});
		if (!path || path === settings.cwd) return;
		harness.setCwd(path);
		newChat();
	};

	// When a turn ends (finished, failed or stopped): save the transcript, and look at the
	// folder once more in case a change slipped past the watcher.
	const wasBusy = React.useRef(false);
	React.useEffect(() => {
		if (wasBusy.current && !busy) {
			void api.saveMessages({ chatId: chat.id, messages });
			dir.refresh();
		}
		wasBusy.current = busy;
	}, [busy, dir, chat.id, messages]);

	const disabledReason = !harness.ready
		? "Loading…"
		: !active?.installed
			? `${active?.name ?? "This harness"} is not installed`
			: !settings.cwd
				? "Choose a working folder to start"
				: undefined;

	const empty = !settings.cwd && harness.ready && active?.installed ? (
		<ThreadEmpty title="Choose a working folder" description="The agent reads and edits files in the folder you pick.">
			<EmptyContent>
				<Button onClick={pickFolder}>
					<FolderOpenIcon /> Choose folder
				</Button>
			</EmptyContent>
		</ThreadEmpty>
	) : harness.ready && !active?.installed ? (
		<ThreadEmpty title={`${active?.name ?? "Harness"} isn't available`} description={active?.error ?? "Install it, then restart the app."} />
	) : (
		<ThreadEmpty
			title="What should we work on?"
			description={
				<>
					Chatting with {active?.name ?? "the agent"}
					{settings.cwd ? (
						<>
							{" "}
							in <code className="font-mono text-[0.92em] [overflow-wrap:anywhere]">{settings.cwd}</code>
						</>
					) : null}
					. {harness.mcp?.available ? "Enabled capabilities are available for agent turns." : (harness.mcp?.reason ?? "Checking capabilities…")}
				</>
			}
		>
			{settings.cwd && (
				<EmptyContent className="flex-row flex-wrap justify-center gap-2">
					{STARTERS.map((text) => (
						<Button key={text} variant="secondary" size="sm" onClick={() => setDraft(text)} disabled={Boolean(disabledReason)}>
							{text}
						</Button>
					))}
				</EmptyContent>
			)}
		</ThreadEmpty>
	);

	return (
		<TooltipProvider>
			<CapabilitiesProvider>
			<MessageScrollerProvider>
				<div className="grid h-screen grid-cols-1 min-[900px]:grid-cols-[minmax(380px,2fr)_3fr]">
					<section className={`flex min-h-0 min-w-0 flex-col overflow-x-clip bg-desk ${showBoard ? "max-[899px]:hidden" : ""}`}>
						<ChatHeader
							harness={harness}
							onNewChat={newChat}
							canReset={messages.length > 0 && !busy}
							onToggleBoard={() => setShowBoard(true)}
							freshCount={dir.fresh.size}
							history={<ChatHistory harness={harness} activeId={chat.id} disabled={busy} onOpen={openChat} onDeleted={(id) => id === chat.id && newChat()} />}
						/>
						<main className="min-h-0 flex-1">
							<Thread messages={messages} busy={busy} error={status === "error" ? error : undefined} empty={empty} />
						</main>
						<Composer
							harness={harness}
							value={draft}
							onChange={setDraft}
							busy={busy}
							onStop={stop}
							onSelectModel={selectModel}
							hasMessages={messages.length > 0}
							disabledReason={disabledReason}
							attached={attached}
							onDetach={(path) => boardSelection.current?.deselect(path)}
							onDetachAll={() => setSelectionSent(true)}
							onSubmit={() => {
								const text = draft.trim();
								setDraft("");
								if (attached.length) setSelectionSent(true);
								void sendMessage({ text: composeSelected(text, attached) });
							}}
						/>
					</section>
					<section className={`relative min-h-0 min-w-0 ${showBoard ? "" : "max-[899px]:hidden"}`}>
						<Board dir={dir} cwd={settings.cwd} busy={busy} onPickFolder={pickFolder} onSelectionChange={onSelectionChange} selectionHandle={boardSelection} />
						<Button variant="secondary" size="sm" className="absolute bottom-4 left-4 z-30 min-[900px]:hidden" onClick={() => setShowBoard(false)}>
							Back to chat
						</Button>
					</section>
				</div>
			</MessageScrollerProvider>
			</CapabilitiesProvider>
		</TooltipProvider>
	);
}
