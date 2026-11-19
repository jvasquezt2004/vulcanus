import * as React from "react";
import { ArrowLeftIcon, FolderInputIcon, PlusIcon } from "lucide-react";
import type { NewSkill, Skill, SkillCatalog, SkillDetail } from "../../../shared/harness";
import { errorMessage } from "../../../shared/errors";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/rpc";

type View = { kind: "list" } | { kind: "create" } | { kind: "detail"; id: string };

export function SkillLibrary({ catalog, loading, disabled, onToggle, onRefresh, onBusyChange }: {
	catalog: SkillCatalog;
	loading: boolean;
	disabled: boolean;
	onToggle: (skill: Skill, value: boolean) => void;
	onRefresh: () => void;
	onBusyChange: (busy: boolean) => void;
}) {
	const [view, setView] = React.useState<View>({ kind: "list" });
	const [detail, setDetail] = React.useState<SkillDetail | null>(null);
	const [reading, setReading] = React.useState(false);
	const [busy, setBusy] = React.useState(false);
	const [error, setError] = React.useState<string>();
	const [added, setAdded] = React.useState<string>();
	const heading = React.useRef<HTMLHeadingElement>(null);
	const titleId = React.useId();
	const selectedId = view.kind === "detail" ? view.id : null;

	React.useEffect(() => {
		onBusyChange(busy);
		return () => onBusyChange(false);
	}, [busy, onBusyChange]);

	React.useEffect(() => {
		if (!selectedId) return;
		let active = true;
		setDetail(null);
		setReading(true);
		setError(undefined);
		void api.readSkill({ id: selectedId }).then((result) => {
			if (active) setDetail(result);
		}).catch((cause: unknown) => {
			if (active) setError(`Could not read this skill: ${errorMessage(cause)}`);
		}).finally(() => { if (active) setReading(false); });
		return () => { active = false; };
	}, [selectedId, catalog]);

	const show = (next: View) => {
		setError(undefined);
		setAdded(undefined);
		if (next.kind === "detail") { setDetail(null); setReading(true); }
		setView(next);
		if (next.kind !== "create") requestAnimationFrame(() => heading.current?.focus());
	};
	const finishAdding = (id: string) => {
		setAdded(id);
		setDetail(null);
		setReading(true);
		setView({ kind: "detail", id });
		onRefresh();
		requestAnimationFrame(() => heading.current?.focus());
	};
	const importFolder = async () => {
		setBusy(true);
		setError(undefined);
		try {
			const result = await api.importSkill({});
			if (result.id) finishAdding(result.id);
		} catch (cause) {
			setError(`Could not import the skill: ${errorMessage(cause)}`);
		} finally { setBusy(false); }
	};
	const create = async (draft: NewSkill) => {
		setBusy(true);
		setError(undefined);
		try {
			const result = await api.createSkill(draft);
			finishAdding(result.id);
		} catch (cause) {
			setError(`Could not create the skill: ${errorMessage(cause)}`);
		} finally { setBusy(false); }
	};

	return (
		<section aria-labelledby={titleId} className="settings-group space-y-3">
			{view.kind !== "list" && <Button variant="ghost" size="sm" disabled={busy} onClick={() => show({ kind: "list" })}><ArrowLeftIcon /> All skills</Button>}
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h2 id={titleId} ref={heading} tabIndex={-1} className="font-display min-w-0 break-all text-[1.15rem] leading-tight outline-none">{view.kind === "create" ? "Create a skill" : view.kind === "detail" ? (detail?.skill.name ?? view.id) : "Skills"}</h2>
				{view.kind === "list" && <div className="flex flex-wrap gap-2">
					<Button variant="outline" size="sm" disabled={loading || disabled || busy} onClick={() => void importFolder()}><FolderInputIcon /> {busy ? "Importing…" : "Import folder"}</Button>
					<Button variant="outline" size="sm" disabled={loading || disabled || busy} onClick={() => show({ kind: "create" })}><PlusIcon /> Create skill</Button>
				</div>}
			</div>
			{error && <p role="alert" className="text-sm wrap-break-word text-destructive">{error}</p>}
			{added && <p role="status" className="text-sm text-muted-foreground">Skill added to Vulcanus. New skills are enabled by default; changes apply on your next turn.</p>}
			{view.kind === "list" && <>
				<p className="text-sm text-muted-foreground">Enabled skills are available for the agent to use automatically, only through Vulcanus.</p>
				{loading ? <p role="status" className="py-4 text-sm text-muted-foreground">Loading skills…</p> : <>
					{catalog.skills.length === 0 && <p className="py-4 text-sm text-muted-foreground">No skills yet. Create one here, or import a folder containing SKILL.md and its supporting files.</p>}
					<div className="divide-y divide-border">{catalog.skills.map((skill) => <SkillRow key={skill.id} skill={skill} disabled={disabled || busy} onView={() => show({ kind: "detail", id: skill.id })} onToggle={(value) => onToggle(skill, value)} />)}</div>
				</>}
				{catalog.roots.length > 0 && <details className="py-3 text-sm text-muted-foreground">
					<summary className="cursor-pointer">Skills folders</summary>
					<p className="pt-2">You can also add folders manually. Earlier folders take precedence when names match.</p>
					<ul className="list-disc space-y-2 py-2 pl-5">{catalog.roots.map((root) => <li key={root}><code className="break-all text-xs">{root}</code></li>)}</ul>
				</details>}
			</>}
			{view.kind === "create" && <SkillForm disabled={disabled || busy} saving={busy} onSubmit={(draft) => void create(draft)} onCancel={() => show({ kind: "list" })} />}
			{view.kind === "detail" && <>
				{reading && <p role="status" className="py-4 text-sm text-muted-foreground">Reading skill…</p>}
				{detail && <SkillContent detail={detail} />}
			</>}
		</section>
	);
}

function SkillRow({ skill, disabled, onView, onToggle }: { skill: Skill; disabled: boolean; onView: () => void; onToggle: (value: boolean) => void }) {
	const id = React.useId();
	return (
		<div className="flex items-start justify-between gap-4 py-4">
			<div className="min-w-0 space-y-1">
				<label htmlFor={id} className="break-all text-sm font-medium">{skill.name}</label>
				<p id={`${id}-description`} className="text-sm wrap-break-word text-muted-foreground">{skill.description || skill.reason}</p>
				{!skill.available && skill.description && <p className="text-sm text-muted-foreground">Unavailable: {skill.reason}</p>}
				{!skill.available && <p className="break-all font-mono text-xs text-muted-foreground">{skill.path}</p>}
			</div>
			<div className="flex shrink-0 items-center gap-2">
				<Button variant="ghost" size="sm" disabled={disabled} aria-label={`View ${skill.name}`} onClick={onView}>View</Button>
				<Switch id={id} checked={skill.enabled} disabled={disabled || !skill.available} aria-describedby={`${id}-description`} onCheckedChange={onToggle} />
			</div>
		</div>
	);
}

function SkillContent({ detail }: { detail: SkillDetail }) {
	const instructions = detail.content.replace(/^(?:\uFEFF)?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "").trim();
	return <div className="space-y-4 pb-2">
		{!detail.skill.available && <p role="alert" className="text-sm text-destructive">Unavailable: {detail.skill.reason}</p>}
		<p className="text-sm wrap-break-word text-muted-foreground">{detail.skill.description}</p>
		<Markdown>{instructions || "This skill has no instructions yet."}</Markdown>
		<details className="text-sm">
			<summary className="cursor-pointer font-medium">View SKILL.md source</summary>
			<pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-3 font-mono text-xs">{detail.content}</pre>
		</details>
		<details className="text-sm">
			<summary className="cursor-pointer font-medium">Bundled files ({detail.files.length})</summary>
			<ul className="mt-2 space-y-1">{detail.files.map((file) => <li key={file} className="break-all font-mono text-xs text-muted-foreground">{file}</li>)}</ul>
		</details>
		<p className="break-all font-mono text-xs text-muted-foreground">{detail.skill.path}</p>
	</div>;
}

function SkillForm({ disabled, saving, onSubmit, onCancel }: { disabled: boolean; saving: boolean; onSubmit: (draft: NewSkill) => void; onCancel: () => void }) {
	const id = React.useId();
	const [draft, setDraft] = React.useState<NewSkill>({ name: "", description: "", instructions: "" });
	return <form className="space-y-4 pb-2" onSubmit={(event) => { event.preventDefault(); onSubmit(draft); }}>
		<p className="text-sm text-muted-foreground">Describe a repeatable task and how the agent should complete it. Your skill is saved in Vulcanus and stays available across app launches.</p>
		<fieldset disabled={disabled} className="space-y-4">
			<div className="space-y-2">
				<Label htmlFor={`${id}-name`}>Name</Label>
				<Input id={`${id}-name`} autoFocus required maxLength={64} pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="interview-summary" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} aria-describedby={`${id}-name-hint`} />
				<p id={`${id}-name-hint`} className="text-xs text-muted-foreground">Use lowercase letters, numbers, and single hyphens, up to 64 characters.</p>
			</div>
			<div className="space-y-2">
				<Label htmlFor={`${id}-description`}>When should the agent use this?</Label>
				<Textarea id={`${id}-description`} required maxLength={1024} placeholder="Use when asked to summarize interviews into themes and supporting quotes." value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
			</div>
			<div className="space-y-2">
				<Label htmlFor={`${id}-instructions`}>Instructions</Label>
				<Textarea id={`${id}-instructions`} required className="min-h-48" placeholder="Describe the steps to follow, the output to produce, and when to ask for clarification. Markdown is supported." value={draft.instructions} onChange={(event) => setDraft({ ...draft, instructions: event.target.value })} />
			</div>
			<div className="flex flex-wrap justify-end gap-2">
				<Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
				<Button type="submit">{saving ? "Creating…" : "Create skill"}</Button>
			</div>
		</fieldset>
	</form>;
}
