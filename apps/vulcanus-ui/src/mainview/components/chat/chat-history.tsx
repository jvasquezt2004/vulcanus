import * as React from "react";
import { HistoryIcon, Trash2Icon } from "lucide-react";
import type { ChatSummary } from "../../../shared/chats";
import { errorMessage } from "../../../shared/errors";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { HarnessState } from "@/hooks/use-harness";
import { api } from "@/lib/rpc";
import { cn } from "@/lib/utils";

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
	["year", 365 * 86_400_000],
	["month", 30 * 86_400_000],
	["week", 7 * 86_400_000],
	["day", 86_400_000],
	["hour", 3_600_000],
	["minute", 60_000],
];

function ago(at: number): string {
	const elapsed = Date.now() - at;
	for (const [unit, size] of UNITS) {
		if (elapsed >= size) return relative.format(-Math.floor(elapsed / size), unit);
	}
	return "just now";
}

const folderName = (path: string) => path.replace(/\/+$/, "").split("/").pop() || path;

/**
 * Saved chats, most recent first. Opening one restores its harness, folder, model and
 * effort, and continues the harness' own session.
 */
export function ChatHistory({
	harness,
	activeId,
	disabled,
	onOpen,
	onDeleted,
}: {
	harness: HarnessState;
	activeId: string;
	/** A turn is running; switching chats now would orphan it. */
	disabled: boolean;
	onOpen: (chat: ChatSummary) => Promise<void>;
	onDeleted: (chatId: string) => void;
}) {
	const [open, setOpen] = React.useState(false);
	const [chats, setChats] = React.useState<ChatSummary[] | null>(null);
	const [error, setError] = React.useState<string>();
	const [confirming, setConfirming] = React.useState<string | null>(null);

	React.useEffect(() => {
		if (!open) return;
		let active = true;
		setError(undefined);
		setConfirming(null);
		api
			.listChats({})
			.then((items) => active && setChats(items))
			.catch((cause: unknown) => active && setError(`Could not load chats: ${errorMessage(cause)}`));
		return () => {
			active = false;
		};
	}, [open]);

	const remove = async (chat: ChatSummary) => {
		try {
			await api.deleteChat({ chatId: chat.id });
			setChats((items) => items?.filter((item) => item.id !== chat.id) ?? null);
			onDeleted(chat.id);
		} catch (cause) {
			setError(`Could not delete “${chat.title}”: ${errorMessage(cause)}`);
		}
	};

	const pick = async (chat: ChatSummary) => {
		try {
			await onOpen(chat);
			setOpen(false);
		} catch (cause) {
			setError(`Could not open “${chat.title}”: ${errorMessage(cause)}`);
		}
	};

	const describe = (chat: ChatSummary) => {
		const info = harness.harnesses.find((h) => h.id === chat.harness);
		const model = harness.catalogs[chat.harness].models.find((m) => m.id === chat.model)?.label ?? chat.model ?? "default model";
		return [info?.name ?? chat.harness, model, folderName(chat.cwd), ago(chat.updatedAt)].join(" · ");
	};

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<Tooltip>
				<TooltipTrigger asChild>
					<DialogTrigger asChild>
						<Button variant="ghost" size="icon-sm" aria-label="Chat history" disabled={disabled} className="text-white hover:bg-white/15 hover:text-white disabled:text-white/50">
							<HistoryIcon />
						</Button>
					</DialogTrigger>
				</TooltipTrigger>
				<TooltipContent>Chat history</TooltipContent>
			</Tooltip>
			<DialogContent className="flex max-h-[min(80vh,42rem)] flex-col">
				<DialogHeader>
					<DialogTitle>Chats</DialogTitle>
					<DialogDescription>Opening a chat switches to its harness, folder and model, and continues where it left off.</DialogDescription>
				</DialogHeader>
				<div className="min-h-0 overflow-y-auto">
					{error && <p role="alert" className="py-2 text-sm text-destructive">{error}</p>}
					{chats === null && !error && <p role="status" className="py-4 text-sm text-muted-foreground">Loading chats…</p>}
					{chats?.length === 0 && <p className="py-4 text-sm text-muted-foreground">No saved chats yet. Chats are saved after their first turn.</p>}
					<ul className="divide-y divide-border">
						{chats?.map((chat) => (
							<li key={chat.id} className="flex items-center gap-2 py-1">
								<button
									type="button"
									onClick={() => void pick(chat)}
									aria-current={chat.id === activeId ? "true" : undefined}
									className={cn("min-w-0 flex-1 rounded-md px-2 py-2 text-left hover:bg-accent", chat.id === activeId && "bg-accent/60")}
								>
									<span className="block truncate text-sm font-medium">{chat.title}</span>
									<span className="block truncate text-xs text-muted-foreground">{describe(chat)}</span>
								</button>
								{confirming === chat.id ? (
									<Button variant="destructive" size="sm" onClick={() => void remove(chat)} onBlur={() => setConfirming(null)} autoFocus>
										Delete
									</Button>
								) : (
									<Button variant="ghost" size="icon-sm" aria-label={`Delete “${chat.title}”`} onClick={() => setConfirming(chat.id)}>
										<Trash2Icon />
									</Button>
								)}
							</li>
						))}
					</ul>
				</div>
			</DialogContent>
		</Dialog>
	);
}
