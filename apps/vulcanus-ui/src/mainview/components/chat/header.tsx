import * as React from "react";
import { LayoutPanelLeftIcon, PlugZapIcon, ShieldAlertIcon, SquarePenIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { HarnessState } from "@/hooks/use-harness";
import { paperMask } from "@/lib/paper";
import { CapabilitySettings } from "./capability-settings";

const onSlate = "text-white hover:bg-white/15 hover:text-white";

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
	const { mcp } = harness;

	return (
		<header className="relative px-5 py-3 text-white">
			{/* The slate column from the direction: a ragged paper strip, mirroring the board's title label. */}
			<span aria-hidden className="paper absolute -inset-x-3 -top-3 -bottom-1.5" style={{ "--paper-mask": paperMask(5), "--clip-paper": "var(--slate-deep)" } as React.CSSProperties} />
			<div className="relative flex items-center gap-3">
				<h1 className="font-display text-[1.75rem] leading-none font-medium">Vulcanus</h1>

				<div className="ml-auto flex items-center gap-1.5">
					<Tooltip>
						<TooltipTrigger asChild>
							<Badge variant="outline" className="gap-1 border-white/35 bg-white/10 text-white">
								<PlugZapIcon />
								{mcp?.available ? "MCP" : "MCP incomplete"}
							</Badge>
						</TooltipTrigger>
						<TooltipContent>{mcp?.available ? "Capability configuration is ready for agent turns." : (mcp?.reason ?? "Checking…")}</TooltipContent>
					</Tooltip>
					<Tooltip>
						<TooltipTrigger asChild>
							<Badge variant="outline" className="gap-1 border-white/35 bg-white/10 text-white">
								<ShieldAlertIcon />
								Auto-approve
							</Badge>
						</TooltipTrigger>
						<TooltipContent>The agent runs commands and edits files in the chosen folder without asking.</TooltipContent>
					</Tooltip>
					<CapabilitySettings onChange={harness.refreshCapabilities} />
					{history}
					<Tooltip>
						<TooltipTrigger asChild>
							<Button variant="ghost" size="icon-sm" onClick={onNewChat} disabled={!canReset} aria-label="New chat" className={`${onSlate} disabled:text-white/50`}>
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
