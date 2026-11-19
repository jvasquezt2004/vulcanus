import * as React from "react";
import { ArrowUpIcon, PaperclipIcon, RefreshCwIcon, SquareIcon } from "lucide-react";
import { FileChips } from "./file-chips";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { HarnessState } from "@/hooks/use-harness";
import { HARNESS_IDS, type HarnessId } from "../../../shared/harness";

const triggerClass = "h-7 border-0 bg-transparent px-2 text-xs text-foreground/80 shadow-none hover:bg-accent hover:text-foreground dark:bg-transparent dark:hover:bg-accent";
const SEP = "::";

/**
 * One dropdown for every harness: models are grouped under the harness that reports them,
 * and picking one from another harness switches to it.
 */
function ModelSelect({ harness, onSelect, hasMessages }: { harness: HarnessState; onSelect: (harness: HarnessId, model: string) => void; hasMessages: boolean }) {
	const { settings, model, harnesses, catalogs } = harness;
	const activeName = harnesses.find((h) => h.id === settings.harness)?.name;

	return (
		<Select
			value={model ? `${settings.harness}${SEP}${model.id}` : ""}
			onValueChange={(value) => {
				const at = value.indexOf(SEP);
				onSelect(value.slice(0, at) as HarnessId, value.slice(at + SEP.length));
			}}
		>
			<SelectTrigger size="sm" className={triggerClass} aria-label="Model and harness">
				<SelectValue placeholder="Choose a model">
					{model && (
						<span className="flex items-baseline gap-1.5">
							<span className="text-foreground">{model.label}</span>
							<span className="text-muted-foreground">{activeName}</span>
						</span>
					)}
				</SelectValue>
			</SelectTrigger>
			<SelectContent align="start" position="popper" className="max-h-96 min-w-64">
				{HARNESS_IDS.map((id, i) => {
					const info = harnesses.find((h) => h.id === id);
					const catalog = catalogs[id];
					return (
						<SelectGroup key={id}>
							{i > 0 && <SelectSeparator />}
							<SelectLabel className="flex items-center justify-between">
								<span>{info?.name ?? id}</span>
								{info?.version && <span className="font-mono text-[11px] font-normal opacity-70">{info.version}</span>}
							</SelectLabel>
							{!info?.installed && info && <p className="px-2 py-1.5 text-xs text-muted-foreground">Not installed</p>}
							{info?.installed && catalog.status === "loading" && catalog.models.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">Asking {info.name} for its models…</p>}
							{info?.installed && catalog.status === "error" && (
								<button
									type="button"
									className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-xs text-destructive hover:underline"
									title={catalog.error}
									onPointerDown={(e) => e.preventDefault()}
									onClick={() => harness.refreshModels(id)}
								>
									<RefreshCwIcon className="size-3" /> Couldn't load models. Retry
								</button>
							)}
							{catalog.models.map((m) => (
								<SelectItem key={m.id} value={`${id}${SEP}${m.id}`}>
									{m.label}
									{m.group && <span className="ml-2 font-mono text-[11px] opacity-60">{m.group}</span>}
									{hasMessages && id !== settings.harness && <span className="ml-2 text-[11px] text-muted-foreground">new chat</span>}
								</SelectItem>
							))}
						</SelectGroup>
					);
				})}
			</SelectContent>
		</Select>
	);
}

function EffortSelect({ harness }: { harness: HarnessState }) {
	const { model, effort } = harness;
	if (!model || model.efforts.length === 0) return null;
	const defaultLabel = model.efforts.find((e) => e.id === model.defaultEffort)?.label;

	return (
		<Select value={effort?.id ?? "default"} onValueChange={(v) => harness.setEffort(v === "default" ? undefined : v)}>
			<SelectTrigger size="sm" className={triggerClass} aria-label="Effort">
				<SelectValue />
			</SelectTrigger>
			<SelectContent align="start" position="popper">
				<SelectItem value="default">{defaultLabel ? `Default (${defaultLabel})` : "Default effort"}</SelectItem>
				{model.efforts.map((e) => (
					<SelectItem key={e.id} value={e.id}>
						{e.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

export function Composer({
	harness,
	value,
	onChange,
	onSubmit,
	onStop,
	onSelectModel,
	hasMessages,
	busy,
	disabledReason,
	attached = [],
	onDetach,
	onDetachAll,
}: {
	harness: HarnessState;
	value: string;
	onChange: (value: string) => void;
	onSubmit: () => void;
	onStop: () => void;
	onSelectModel: (harness: HarnessId, model: string) => void;
	/** A chat is under way; picking another harness' model will start a new one. */
	hasMessages: boolean;
	busy: boolean;
	/** Why sending is blocked (shown as the placeholder), or undefined when it can proceed. */
	disabledReason?: string;
	/** Files selected on the board, attached to the next message. */
	attached?: readonly string[];
	onDetach?: (path: string) => void;
	onDetachAll?: () => void;
}) {
	const loading = harness.catalogs[harness.settings.harness].status === "loading" && !harness.model;
	const canSend = value.trim().length > 0 && !busy && !disabledReason && !loading;

	return (
		<form
			className="relative px-5 pb-5"
			onSubmit={(event) => {
				event.preventDefault();
				if (canSend) onSubmit();
			}}
		>
			{/* While the agent works, the composer sits on the forge light, as the file it writes does. */}
			<span aria-hidden className="forge" data-state={busy ? "writing" : undefined} style={{ "--card-radius": "22px", inset: "6px 20px 14px" } as React.CSSProperties} />
			<InputGroup className="glass relative rounded-[22px] border-0">
				{attached.length > 0 && (
					// The files selected on the board ride along with the next message.
					<InputGroupAddon align="block-start" className="flex items-start gap-2 pb-0">
						<PaperclipIcon aria-hidden className="mt-1 size-3 shrink-0 text-muted-foreground" />
						<FileChips paths={attached} onRemove={onDetach} />
						<button type="button" onClick={onDetachAll} className="ml-auto shrink-0 pt-0.5 text-[11px] text-muted-foreground hover:text-foreground" title="Send without the selected files">
							Don't attach
						</button>
					</InputGroupAddon>
				)}
				<InputGroupTextarea
					value={value}
					onChange={(event) => onChange(event.target.value)}
					placeholder={disabledReason ?? (attached.length ? "Ask about the selected files…" : "Ask the agent…")}
					aria-label="Message"
					disabled={Boolean(disabledReason)}
					className="min-h-14 placeholder:text-foreground/60"
					onKeyDown={(event) => {
						if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
							event.preventDefault();
							if (canSend) onSubmit();
						}
					}}
				/>
				<InputGroupAddon align="block-end" className="gap-0.5 pt-1">
					<ModelSelect harness={harness} onSelect={onSelectModel} hasMessages={hasMessages} />
					<EffortSelect harness={harness} />
					{busy ? (
						<InputGroupButton type="button" variant="default" size="icon-sm" className="ml-auto" onClick={onStop}>
							<SquareIcon />
							<span className="sr-only">Stop</span>
						</InputGroupButton>
					) : (
						<InputGroupButton type="submit" variant="default" size="icon-sm" disabled={!canSend} className="ml-auto bg-ember text-ember-foreground hover:bg-ember/85 disabled:border disabled:border-border disabled:bg-secondary disabled:text-foreground/50">
							<ArrowUpIcon />
							<span className="sr-only">Send</span>
						</InputGroupButton>
					)}
				</InputGroupAddon>
			</InputGroup>
		</form>
	);
}
