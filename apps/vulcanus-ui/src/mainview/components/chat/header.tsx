import * as React from "react";
import { BoxIcon, LayoutPanelLeftIcon, PlugZapIcon, ShieldAlertIcon, SquarePenIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { HarnessState } from "@/hooks/use-harness";
import { CapabilitySettings } from "./capability-settings";

const onSlate = "";

export function ChatHeader({
	harness,
	onNewChat,
	canReset,
	onToggleBoard,
	freshCount,
	history,
}: {
	harness: HarnessState;
	onNewChat: () => void;
	canReset: boolean;
	onToggleBoard: () => void;
	/** New files on the board, signalled on the narrow layout where the board is hidden. */
	freshCount: number;
	/** The chat history control. */
	history: React.ReactNode;
}) {
	const { mcp, sandbox } = harness;
	const sandboxLabel = !sandbox ? "Sandbox…" : sandbox.preparing ? "Preparing sandbox…" : !sandbox.supported ? "Not sandboxed" : sandbox.ready ? "Sandbox" : "Sandbox not ready";
	const sandboxHint = !sandbox
		? "Checking the Linux sandbox…"
		: sandbox.preparing
			? "Preparing Python, NumPy and pandas in the background. Agents can start once it is ready."
			: !sandbox.supported
			? "Native containment is Linux-only; agents on this platform run unconfined."
			: sandbox.ready
				? "Agents run in the Linux sandbox with Python, NumPy and pandas."
				: `${sandbox.reason ?? "The sandbox is not ready."} Open Capability settings to prepare it; agents cannot start until then.`;

	return (
		<header className="relative px-5 py-3">
			<div className="relative flex items-center gap-3">
				<h1 className="font-display text-[1.75rem] leading-none">Vulcanus</h1>

				<div className="ml-auto flex items-center gap-1.5">
					<Tooltip>
						<TooltipTrigger asChild>
							<Badge variant="outline" className="glass gap-1 rounded-full border-0 px-2.5 text-foreground">
								<PlugZapIcon />
								{mcp?.available ? "MCP" : "MCP incomplete"}
							</Badge>
						</TooltipTrigger>
						<TooltipContent>{mcp?.available ? "Enabled MCP commands and routing are configured. Check sandbox readiness in Capability settings." : (mcp?.reason ?? "Checking…")}</TooltipContent>
					</Tooltip>
					<Tooltip>
						<TooltipTrigger asChild>
							<Badge variant="outline" className="glass gap-1 rounded-full border-0 px-2.5 text-foreground">
								<BoxIcon />
								{sandboxLabel}
							</Badge>
						</TooltipTrigger>
						<TooltipContent>{sandboxHint}</TooltipContent>
					</Tooltip>
					<Tooltip>
						<TooltipTrigger asChild>
							<Badge variant="outline" className="glass gap-1 rounded-full border-0 px-2.5 text-foreground">
								<ShieldAlertIcon />
								Auto-approve
							</Badge>
						</TooltipTrigger>
						<TooltipContent>The agent runs commands and edits files in the chosen folder without asking.</TooltipContent>
					</Tooltip>
					<CapabilitySettings onChange={harness.refreshCapabilities} onRuntimeReady={harness.refreshRuntime} onSandboxStatus={harness.setSandbox} sandbox={harness.sandbox} />
					{history}
					<Tooltip>
						<TooltipTrigger asChild>
							<Button variant="ghost" size="icon-sm" onClick={onNewChat} disabled={!canReset} aria-label="New chat" className={`${onSlate} `}>
								<SquarePenIcon />
							</Button>
						</TooltipTrigger>
						<TooltipContent>New chat</TooltipContent>
					</Tooltip>
					<Tooltip>
						<TooltipTrigger asChild>
							<Button variant="ghost" size="icon-sm" onClick={onToggleBoard} aria-label={freshCount ? `Show folder board, ${freshCount} new files` : "Show folder board"} className={`relative min-[900px]:hidden ${onSlate}`}>
								<LayoutPanelLeftIcon />
								{freshCount > 0 && <span aria-hidden className="absolute top-0.5 right-0.5 size-2 rounded-full bg-ember" />}
							</Button>
						</TooltipTrigger>
						<TooltipContent>Show folder</TooltipContent>
					</Tooltip>
				</div>
			</div>
		</header>
	);
}
