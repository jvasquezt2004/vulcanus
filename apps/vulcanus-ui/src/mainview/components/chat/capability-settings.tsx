import * as React from "react";
import { SectionHeader } from "./section-header";
import { errorMessage } from "../../../shared/errors";
import { PlugZapIcon, Settings2Icon, TriangleAlertIcon } from "lucide-react";
import type { Capability, CapabilitySetting, SandboxStatus, SkillCatalog } from "../../../shared/harness";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SandboxRuntime } from "./sandbox-runtime";
import { SkillLibrary } from "./skill-library";
import { api } from "@/lib/rpc";

export function CapabilitySettings({ onChange, onRuntimeReady, onSandboxStatus, sandbox }: { onChange: () => void; onRuntimeReady: () => Promise<void>; onSandboxStatus: (status: SandboxStatus) => void; sandbox: SandboxStatus | null }) {
	const [open, setOpen] = React.useState(false);
	const [loading, setLoading] = React.useState(false);
	const [saving, setSaving] = React.useState(false);
	const [runtimeBusy, setRuntimeBusy] = React.useState(false);
	const [skillBusy, setSkillBusy] = React.useState(false);
	const [capabilities, setCapabilities] = React.useState<Capability[]>([]);
	const [enabled, setEnabled] = React.useState<Record<string, boolean>>({});
	const [capabilityEnv, setCapabilityEnv] = React.useState<Record<string, Record<string, string>>>({});
	const [skillCatalog, setSkillCatalog] = React.useState<SkillCatalog>({ roots: [], skills: [] });
	const [skillEnabled, setSkillEnabled] = React.useState<Record<string, boolean>>({});
	const [error, setError] = React.useState<string>();
	const [revision, setRevision] = React.useState(0);

	React.useEffect(() => {
		if (!open) return;
		setCapabilities([]);
		setSkillCatalog({ roots: [], skills: [] });
		let active = true;
		setLoading(true);
		setError(undefined);
		void Promise.all([api.listCapabilities({}), api.getSettings({}), api.listSkills({})]).then(([items, settings, catalog]) => {
			if (!active) return;
			setCapabilities(items);
			setEnabled(settings.capabilityEnabled ?? {});
			setCapabilityEnv(settings.capabilityEnv ?? {});
			setSkillCatalog(catalog);
			setSkillEnabled(settings.skillEnabled ?? {});
			onChange();
		}).catch((cause: unknown) => {
			if (active) setError(`Could not load capabilities and skills: ${errorMessage(cause)}`);
		}).finally(() => {
			if (active) setLoading(false);
		});
		return () => { active = false; };
	}, [open, revision, onChange]);

	const save = async (capability: Capability, value: boolean, kind: "capability" | "skill" = "capability") => {
		const next = { ...(kind === "skill" ? skillEnabled : enabled), [capability.id]: value };
		setSaving(true);
		setError(undefined);
		try {
			await api.saveSettings(kind === "skill" ? { skillEnabled: next } : { capabilityEnabled: next });
			if (kind === "skill") {
				setSkillEnabled(next);
				setSkillCatalog((catalog) => ({ ...catalog, skills: catalog.skills.map((item) => item.id === capability.id ? { ...item, enabled: value } : item) }));
			} else {
				setEnabled(next);
				setCapabilities((items) => items.map((item) => item.id === capability.id ? { ...item, enabled: value } : item));
			}
			onChange();
		} catch (cause) {
			setError(`Could not save ${capability.name}: ${errorMessage(cause)}. Try again.`);
		} finally {
			setSaving(false);
		}
	};

	const saveValue = async (capability: Capability, key: string, value: string) => {
		const values = { ...(capabilityEnv[capability.id] ?? {}) };
		if (value.trim()) values[key] = value.trim();
		else delete values[key];
		const next = { ...capabilityEnv, [capability.id]: values };
		setSaving(true);
		setError(undefined);
		try {
			const saved = await api.saveSettings({ capabilityEnv: next });
			setCapabilityEnv(saved.capabilityEnv ?? next);
			onChange();
		} catch (cause) {
			setError(`Could not save ${capability.name}: ${errorMessage(cause)}. Try again.`);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(next) => { if (!saving && !runtimeBusy && !skillBusy) setOpen(next); }}>
			<Tooltip>
				<TooltipTrigger asChild>
					<DialogTrigger asChild>
						<Button variant="ghost" size="icon-sm" aria-label="Capabilities and skills"><Settings2Icon /></Button>
					</DialogTrigger>
				</TooltipTrigger>
				<TooltipContent>Capabilities and skills</TooltipContent>
			</Tooltip>
			<DialogContent className="flex max-h-[min(84vh,46rem)] flex-col rounded-[26px] border-0 bg-paper sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle className="font-display text-[1.6rem] leading-tight">Capabilities and skills</DialogTitle>
					<DialogDescription>Changes apply on the next turn. Changing skills or CLI capabilities starts a fresh harness session; changing MCP capabilities does so for Codex. Previous messages stay visible, but the new session starts without earlier conversation context.</DialogDescription>
				</DialogHeader>
				<div className="-mx-2 min-h-0 space-y-4 overflow-y-auto px-2 pb-1">
					{open && <SandboxRuntime external={sandbox} onBusyChange={setRuntimeBusy} onStatus={onSandboxStatus} onReady={async () => {
						setRevision((value) => value + 1);
						await onRuntimeReady();
					}} />}
					<section className="settings-group">
					<SectionHeader icon={<PlugZapIcon />} title="Capabilities" summary="The tools the agent can use in every chat: MCP servers and command-line tools found on this computer." />
					{loading ? <p role="status" className="py-4 text-sm text-muted-foreground">Loading capabilities…</p> : (
						<>
							{error && <p role="alert" className="py-2 text-sm text-destructive">{error}</p>}
							{capabilities.length === 0 && !error && <p className="py-4 text-sm text-muted-foreground">No capabilities found.</p>}
							<div className="divide-y divide-border">
								{capabilities.map((capability) => <CapabilityRow key={capability.id} capability={capability} values={capabilityEnv[capability.id] ?? {}} saving={saving || skillBusy} onChange={(value) => void save(capability, value)} onValue={(key, value) => void saveValue(capability, key, value)} />)}
							</div>
						</>
					)}
					</section>
					<SkillLibrary catalog={skillCatalog} loading={loading} disabled={saving || runtimeBusy} onToggle={(skill, value) => void save(skill, value, "skill")} onRefresh={() => setRevision((value) => value + 1)} onBusyChange={setSkillBusy} />
				</div>
				<div className="flex items-center justify-between gap-3 border-t pt-3">
					<span role="status" className="text-sm text-muted-foreground">{saving ? "Saving…" : ""}</span>
					<Button variant="outline" size="sm" disabled={loading || saving || runtimeBusy || skillBusy} onClick={() => setRevision((value) => value + 1)}>Refresh</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}

function CapabilityRow({ capability, values, saving, onChange, onValue }: { capability: Capability; values: Record<string, string>; saving: boolean; onChange: (value: boolean) => void; onValue: (key: string, value: string) => void }) {
	const id = React.useId();
	return (
		<div className="flex items-start justify-between gap-4 py-4">
			<div className="min-w-0 flex-1 space-y-1">
				<label htmlFor={id} className="flex items-center gap-2 text-sm font-medium">{capability.name}{capability.kind && <span className="rounded-full bg-foreground/[0.06] px-[7px] py-[3px] font-mono text-[9.5px] leading-none font-medium tracking-[0.09em] text-muted-foreground">{capability.kind.toUpperCase()}</span>}</label>
				<p id={`${id}-description`} className="text-sm text-muted-foreground">{capability.description}</p>
				{!capability.available && <p id={`${id}-reason`} className="flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-400"><TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" />Unavailable{capability.reason ? `: ${capability.reason}` : "."}</p>}
				{capability.available && capability.settings?.map((setting) => <SettingField key={setting.key} setting={setting} value={values[setting.key] ?? ""} disabled={saving} onSave={(value) => onValue(setting.key, value)} />)}
			</div>
			<Switch id={id} checked={capability.enabled} disabled={!capability.available || saving} aria-describedby={`${id}-description${!capability.available ? ` ${id}-reason` : ""}`} onCheckedChange={onChange} />
		</div>
	);
}

/** One environment value for a capability: saved when the field loses focus or Enter is pressed. */
function SettingField({ setting, value, disabled, onSave }: { setting: CapabilitySetting; value: string; disabled: boolean; onSave: (value: string) => void }) {
	const id = React.useId();
	const [draft, setDraft] = React.useState(value);
	React.useEffect(() => setDraft(value), [value]);
	const commit = () => {
		if (draft.trim() !== value) onSave(draft);
	};
	return (
		<div className="space-y-1 pt-2">
			<label htmlFor={id} className="text-xs font-medium text-muted-foreground">{setting.label}</label>
			<Input
				id={id}
				type={setting.secret ? "password" : "text"}
				autoComplete="off"
				spellCheck={false}
				value={draft}
				disabled={disabled}
				placeholder={value ? undefined : "Not set"}
				aria-describedby={setting.help ? `${id}-help` : undefined}
				onChange={(event) => setDraft(event.target.value)}
				onBlur={commit}
				onKeyDown={(event) => { if (event.key === "Enter") commit(); }}
				className="h-8 max-w-sm font-mono text-xs"
			/>
			{setting.help && <p id={`${id}-help`} className="text-xs text-muted-foreground">{setting.help}</p>}
		</div>
	);
}
