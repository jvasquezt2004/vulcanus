import * as React from "react";
import type { DynamicToolUIPart, ReasoningUIPart } from "ai";
import {
	CircleAlertIcon,
	CircleCheckIcon,
	FilePenLineIcon,
	LoaderCircleIcon,
	PlugIcon,
	SearchIcon,
	TerminalIcon,
	WrenchIcon,
} from "lucide-react";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import {
	TraceCollapsible,
	TraceCollapsibleContent,
	TraceCollapsibleTrigger,
	TraceIcon,
	TraceLine,
	TraceTitle,
} from "@/components/ui/trace";
import { stringify } from "@/lib/harness-transport";

const MAX_OUTPUT_CHARS = 8000;

export function ReasoningRow({ part }: { part: ReasoningUIPart }) {
	const running = part.state === "streaming";
	const [open, setOpen] = React.useState<boolean>();

	return (
		<TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
			<TraceCollapsibleTrigger>
				<TraceLine status={running ? "running" : undefined}>
					<TraceIcon>{running ? <LoaderCircleIcon className="animate-spin" /> : <CircleCheckIcon />}</TraceIcon>
					<TraceTitle>{running ? "Thinking" : "Thought"}</TraceTitle>
				</TraceLine>
			</TraceCollapsibleTrigger>
			<TraceCollapsibleContent className="whitespace-pre-wrap">{part.text}</TraceCollapsibleContent>
		</TraceCollapsible>
	);
}

interface ToolLabel {
	title: string;
	detail?: string;
	icon: React.ReactNode;
}

/** Friendly label for the many tool naming schemes the three harnesses use. */
function describeTool(name: string, input: unknown): ToolLabel {
	const args = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
	const firstString = Object.values(args).find((v): v is string => typeof v === "string");
	const detail = (typeof args.command === "string" ? args.command : typeof args.query === "string" ? args.query : typeof args.file_path === "string" ? args.file_path : firstString)?.split("\n")[0];

	// Claude: mcp__server__tool, Codex: server.tool
	const mcp = /^mcp__(.+?)__(.+)$/.exec(name) ?? /^([\w-]+)\.([\w-]+)$/.exec(name);
	if (mcp) return { title: `${mcp[1]} · ${mcp[2]}`, detail, icon: <PlugIcon /> };
	if (/bash|shell|exec|command/i.test(name)) return { title: "Ran", detail, icon: <TerminalIcon /> };
	if (/edit|write|patch|notebook/i.test(name)) return { title: name, detail, icon: <FilePenLineIcon /> };
	if (/grep|glob|search|find|fetch|web/i.test(name)) return { title: name, detail, icon: <SearchIcon /> };
	return { title: name, detail, icon: <WrenchIcon /> };
}

export function ToolRow({ part, streaming }: { part: DynamicToolUIPart; streaming: boolean }) {
	const label = describeTool(part.toolName, part.input);
	const title = (
		<>
			{label.title}
			{label.detail && <span className="ml-1.5 font-mono text-xs text-muted-foreground">{truncate(label.detail, 90)}</span>}
		</>
	);

	if (part.state === "output-available" || part.state === "output-error") {
		const failed = part.state === "output-error";
		const output = truncate(failed ? (part.errorText ?? "") : stringify(part.output), MAX_OUTPUT_CHARS);
		return (
			<TraceCollapsible>
				<TraceCollapsibleTrigger>
					<TraceLine status={failed ? "error" : undefined}>
						<TraceIcon>{failed ? <CircleAlertIcon /> : label.icon}</TraceIcon>
						<TraceTitle>{title}</TraceTitle>
					</TraceLine>
				</TraceCollapsibleTrigger>
				<TraceCollapsibleContent>
					<CodeBlock size="sm">
						<CodeBlockContent wrap className="max-h-64">
							{output || "(no output)"}
						</CodeBlockContent>
					</CodeBlock>
				</TraceCollapsibleContent>
			</TraceCollapsible>
		);
	}

	// No result yet: still running, or the turn ended before the tool reported back.
	return (
		<TraceLine status={streaming ? "running" : undefined}>
			<TraceIcon>{streaming ? <LoaderCircleIcon className="animate-spin" /> : label.icon}</TraceIcon>
			<TraceTitle>{title}</TraceTitle>
		</TraceLine>
	);
}

function truncate(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}
