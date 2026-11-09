import * as React from "react";
import { errorMessage } from "../../../shared/errors";
import { Settings2Icon } from "lucide-react";
import type { Capability, SandboxStatus } from "../../../shared/harness";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SandboxRuntime } from "./sandbox-runtime";
import { api } from "@/lib/rpc";

export function CapabilitySettings({ onChange, onRuntimeReady, onSandboxStatus, sandbox }: { onChange: () => void; onRuntimeReady: () => Promise<void>; onSandboxStatus: (status: SandboxStatus) => void; sandbox: SandboxStatus | null }) {
	const [open, setOpen] = React.useState(false);
	const [loading, setLoading] = React.useState(false);
	const [saving, setSaving] = React.useState(false);
	const [runtimeBusy, setRuntimeBusy] = React.useState(false);
	const [capabilities, setCapabilities] = React.useState<Capability[]>([]);
	const [enabled, setEnabled] = React.useState<Record<string, boolean>>({});
	const [error, setError] = React.useState<string>();
	const [revision, setRevision] = React.useState(0);

	React.useEffect(() => {
		if (!open) return;
		setCapabilities([]);
		let active = true;
		setLoading(true);
		setError(undefined);
		void Promise.all([api.listCapabilities({}), api.getSettings({})]).then(([items, settings]) => {
			if (!active) return;
			setCapabilities(items);
			setEnabled(settings.capabilityEnabled ?? {});
			onChange();
		}).catch((cause: unknown) => {
			if (active) setError(`Could not load capabilities: ${errorMessage(cause)}`);
		}).finally(() => {
			if (active) setLoading(false);
		});
		return () => { active = false; };
	}, [open, revision, onChange]);

	const save = async (capability: Capability, value: boolean) => {
		const next = { ...enabled, [capability.id]: value };
		setSaving(true);
		setError(undefined);
		try {
			await api.saveSettings({ capabilityEnabled: next });
			setEnabled(next);
			setCapabilities((items) => items.map((item) => item.id === capability.id ? { ...item, enabled: value } : item));
			onChange();
		} catch (cause) {
			setError(`Could not save ${capability.name}: ${errorMessage(cause)}. Try again.`);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(next) => { if (!saving && !runtimeBusy) setOpen(next); }}>
			<Tooltip>
				<TooltipTrigger asChild>
					<DialogTrigger asChild>
						<Button variant="ghost" size="icon-sm" aria-label="Capability settings" className="text-white hover:bg-white/15 hover:text-white"><Settings2Icon /></Button>
					</DialogTrigger>
				</TooltipTrigger>
				<TooltipContent>Capability settings</TooltipContent>
			</Tooltip>
			<DialogContent className="flex max-h-[min(80vh,42rem)] flex-col sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>Capabilities</DialogTitle>
					<DialogDescription>Changes apply on the next turn, not during a running turn. With Codex, changing capabilities starts a new session without the previous conversation context.</DialogDescription>
				</DialogHeader>
				<div className="min-h-0 overflow-y-auto">
					{open && <SandboxRuntime external={sandbox} onBusyChange={setRuntimeBusy} onStatus={onSandboxStatus} onReady={async () => {
						setRevision((value) => value + 1);
						await onRuntimeReady();
					}} />}
					<h2 className="pt-5 text-sm font-medium">MCP capabilities</h2>
					{loading ? <p role="status" className="py-4 text-sm text-muted-foreground">Loading capabilities…</p> : (
						<>
							{error && <p role="alert" className="py-2 text-sm text-destructive">{error}</p>}
							{capabilities.length === 0 && !error && <p className="py-4 text-sm text-muted-foreground">No capabilities found.</p>}
							<div className="divide-y divide-border">
								{capabilities.map((capability) => <CapabilityRow key={capability.id} capability={capability} saving={saving} onChange={(value) => void save(capability, value)} />)}
							</div>
						</>
					)}
				</div>
				<div className="flex items-center justify-between gap-3 border-t pt-3">
					<span role="status" className="text-sm text-muted-foreground">{saving ? "Saving…" : ""}</span>
					<Button variant="outline" size="sm" disabled={loading || saving} onClick={() => setRevision((value) => value + 1)}>Refresh capabilities</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}

function CapabilityRow({ capability, saving, onChange }: { capability: Capability; saving: boolean; onChange: (value: boolean) => void }) {
	const id = React.useId();
	return (
		<div className="flex items-start justify-between gap-4 py-4">
			<div className="min-w-0 space-y-1">
				<label htmlFor={id} className="text-sm font-medium">{capability.name}</label>
				<p id={`${id}-description`} className="text-sm text-muted-foreground">{capability.description}</p>
				{!capability.available && <p id={`${id}-reason`} className="text-sm text-muted-foreground">Unavailable{capability.reason ? `: ${capability.reason}` : "."}</p>}
			</div>
			<Switch id={id} checked={capability.enabled} disabled={!capability.available || saving} aria-describedby={`${id}-description${!capability.available ? ` ${id}-reason` : ""}`} onCheckedChange={onChange} />
		</div>
	);
}
