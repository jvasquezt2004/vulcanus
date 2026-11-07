import * as React from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface NameDialogSpec {
	title: string;
	description?: string;
	label: string;
	initial: string;
	submit: string;
	/** Shown after the field, e.g. ".zip" when the extension is added for the person. */
	suffix?: string;
	/** Quick extensions for new files; picking one swaps the extension in the field. */
	extensions?: string[];
	/** Runs the action. Returns an error message to keep the dialog open, or null when it worked. */
	onSubmit: (name: string) => Promise<string | null>;
}

const stemEnd = (name: string) => {
	const dot = name.lastIndexOf(".");
	return dot > 0 ? dot : name.length;
};

/** One dialog for every "type a name" step: new file, new folder, rename, archive name. */
export function NameDialog({ spec, onClose }: { spec: NameDialogSpec | null; onClose: () => void }) {
	const [value, setValue] = React.useState("");
	const [error, setError] = React.useState<string | null>(null);
	const [busy, setBusy] = React.useState(false);
	const input = React.useRef<HTMLInputElement>(null);

	React.useEffect(() => {
		if (!spec) return;
		setValue(spec.initial);
		setError(null);
		setBusy(false);
	}, [spec]);

	const submit = async (event: React.FormEvent) => {
		event.preventDefault();
		if (!spec || busy) return;
		setBusy(true);
		const problem = await spec.onSubmit(value);
		setBusy(false);
		if (problem) setError(problem);
		else onClose();
	};

	const swapExtension = (ext: string) => {
		const stem = value.slice(0, stemEnd(value)) || "untitled";
		setValue(`${stem}${ext}`);
		setError(null);
		input.current?.focus();
	};

	return (
		<Dialog open={spec !== null} onOpenChange={(open) => !open && onClose()}>
			<DialogContent
				className="sm:max-w-md"
				onOpenAutoFocus={(event) => {
					// Select only the name part, so typing replaces it and the extension survives.
					event.preventDefault();
					const el = input.current;
					if (!el || !spec) return;
					el.focus();
					el.setSelectionRange(0, spec.extensions || spec.title === "Rename" ? stemEnd(spec.initial) : spec.initial.length);
				}}
			>
				<form onSubmit={submit} className="grid gap-4">
					<DialogHeader>
						<DialogTitle>{spec?.title}</DialogTitle>
						{spec?.description && <DialogDescription>{spec.description}</DialogDescription>}
					</DialogHeader>
					<div className="grid gap-2">
						<Label htmlFor="name-field">{spec?.label}</Label>
						<div className="flex items-center gap-2">
							<Input
								id="name-field"
								ref={input}
								value={value}
								onChange={(e) => {
									setValue(e.target.value);
									setError(null);
								}}
								aria-invalid={error ? true : undefined}
								aria-describedby={error ? "name-error" : undefined}
								autoComplete="off"
								spellCheck={false}
								className="font-mono"
							/>
							{spec?.suffix && <span className="font-mono text-sm text-muted-foreground">{spec.suffix}</span>}
						</div>
						{spec?.extensions && (
							<div className="flex flex-wrap gap-1.5" role="group" aria-label="Common extensions">
								{spec.extensions.map((ext) => (
									<Button key={ext} type="button" variant={value.toLowerCase().endsWith(ext) ? "default" : "secondary"} size="xs" className="font-mono" onClick={() => swapExtension(ext)}>
										{ext}
									</Button>
								))}
							</div>
						)}
						{error && (
							<p id="name-error" role="alert" className="text-sm text-destructive">
								{error}
							</p>
						)}
					</div>
					<DialogFooter>
						<Button type="button" variant="ghost" onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={busy || value.trim() === ""}>
							{spec?.submit}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
