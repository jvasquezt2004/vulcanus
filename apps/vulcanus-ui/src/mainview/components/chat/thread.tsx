import * as React from "react";
import { splitSelected } from "../../../shared/selected-files";
import { FileChips } from "./file-chips";
import type { UIMessage } from "ai";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Message, MessageContent } from "@/components/ui/message";
import {
	MessageScroller,
	MessageScrollerButton,
	MessageScrollerContent,
	MessageScrollerItem,
	MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { Trace } from "@/components/ui/trace";
import { Markdown } from "@/components/markdown";
import { ReasoningRow, ToolRow } from "./trace-rows";

type Part = UIMessage["parts"][number];
type Block = { kind: "trace"; parts: Part[] } | { kind: "text"; text: string };

/** Keeps the harness' own ordering: steps grouped into traces, replies rendered between them. */
function toBlocks(message: UIMessage): Block[] {
	const blocks: Block[] = [];
	for (const part of message.parts) {
		if (part.type === "text") {
			if (part.text) blocks.push({ kind: "text", text: part.text });
		} else if (part.type === "reasoning" || part.type === "dynamic-tool") {
			const last = blocks.at(-1);
			if (last?.kind === "trace") last.parts.push(part);
			else blocks.push({ kind: "trace", parts: [part] });
		}
	}
	return blocks;
}

/** The person's words, and the files they had selected on the board as chips beneath. */
function UserWords({ text }: { text: string }) {
	const { text: words, paths } = splitSelected(text);
	return (
		<BubbleContent className="flex flex-col items-end gap-2">
			<span className="whitespace-pre-wrap">{words}</span>
			{paths.length > 0 && (
				<span aria-label={`With ${paths.length} ${paths.length === 1 ? "file" : "files"} selected: ${paths.join(", ")}`}>
					<FileChips paths={paths} />
				</span>
			)}
		</BubbleContent>
	);
}

function userText(message: UIMessage): string {
	return message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

export function Thread({
	messages,
	busy,
	error,
	empty,
}: {
	messages: UIMessage[];
	busy: boolean;
	error?: Error;
	empty: React.ReactNode;
}) {
	if (messages.length === 0) return <>{empty}</>;

	return (
		<MessageScroller>
			<MessageScrollerViewport>
				<MessageScrollerContent aria-busy={busy} className="mx-auto w-full max-w-3xl gap-6 px-6 py-4">
					{messages.map((message, index) => {
						if (message.role === "user") {
							return (
								<MessageScrollerItem key={message.id} messageId={message.id} scrollAnchor>
									<Message align="end">
										<MessageContent>
											<Bubble align="end" variant="muted">
												<UserWords text={userText(message)} />
											</Bubble>
										</MessageContent>
									</Message>
								</MessageScrollerItem>
							);
						}

						const streaming = busy && index === messages.length - 1;
						return (
							<MessageScrollerItem key={message.id} messageId={message.id}>
								<Message>
									<MessageContent className="gap-3">
										{toBlocks(message).map((block, i) =>
											block.kind === "text" ? (
												<Markdown key={i}>{block.text}</Markdown>
											) : (
												<Trace key={i}>
													{block.parts.map((part, j) =>
														part.type === "reasoning" ? (
															<ReasoningRow key={j} part={part} />
														) : part.type === "dynamic-tool" ? (
															<ToolRow key={j} part={part} streaming={streaming} />
														) : null,
													)}
												</Trace>
											),
										)}
										{streaming && message.parts.length === 0 && <p className="text-sm text-muted-foreground">Working…</p>}
									</MessageContent>
								</Message>
							</MessageScrollerItem>
						);
					})}
					{error && (
						<MessageScrollerItem messageId="error">
							<p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
								{error.message}
							</p>
						</MessageScrollerItem>
					)}
				</MessageScrollerContent>
			</MessageScrollerViewport>
			<MessageScrollerButton />
		</MessageScroller>
	);
}

export function ThreadEmpty({
	title,
	description,
	children,
}: {
	title: string;
	description: React.ReactNode;
	children?: React.ReactNode;
}) {
	return (
		<Empty className="h-full">
			<EmptyHeader>
				<EmptyTitle className="font-display text-[1.65rem] leading-tight font-medium">{title}</EmptyTitle>
				<EmptyDescription>{description}</EmptyDescription>
			</EmptyHeader>
			{children}
		</Empty>
	);
}
