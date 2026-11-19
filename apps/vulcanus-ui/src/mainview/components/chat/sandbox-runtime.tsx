import { BoxIcon } from "lucide-react";
import * as React from "react";
import { SectionHeader } from "./section-header";
import { errorMessage } from "../../../shared/errors";
import { HARNESS_IDS, type HarnessId, type SandboxStatus } from "../../../shared/harness";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/rpc";

export function SandboxRuntime({ onReady, onBusyChange, onStatus, external }: { onReady: () => Promise<void>; onBusyChange: (busy: boolean) => void; onStatus: (status: SandboxStatus) => void; external: SandboxStatus | null }) {
	const titleId = React.useId();
	const [status, setStatus] = React.useState<SandboxStatus>();
	const [checking, setChecking] = React.useState(true);
	const [busy, setBusy] = React.useState<"preparing" | "refreshing">();
	const [error, setError] = React.useState<string>();
	const [notice, setNotice] = React.useState<string>();
	const cancelled = React.useRef(false);
	// Startup preparation and its completion are tracked by the host hook.
	React.useEffect(() => { if (external) setStatus(external); }, [external]);

	React.useEffect(() => {
		let active = true;
		void api.sandboxStatus({}).then((result) => {
			if (active) { setStatus(result); onStatus(result); }
		}).catch((cause: unknown) => {
			if (active) setError(`Could not check the sandbox: ${errorMessage(cause)}. Refresh status to retry.`);
		}).finally(() => {
			if (active) setChecking(false);
		});
		return () => { active = false; };
	}, []);

	const update = async (prepare: boolean) => {
		setBusy(prepare ? "preparing" : "refreshing");
		onBusyChange(true);
		setError(undefined);
		setNotice(undefined);
		cancelled.current = false;
		try {
			const result = await (prepare ? api.prepareSandbox({}) : api.sandboxStatus({}));
			setStatus(result);
			onStatus(result);
			if (result.supported && result.ready) {
				try {
					await onReady();
				} catch (cause) {
					setError(`The sandbox is ready, but harness discovery could not refresh: ${errorMessage(cause)}. Refresh status to retry.`);
				}
			}
		} catch (cause) {
			if (prepare && cancelled.current) {
				setNotice("Preparation cancelled. Nothing is ready yet; prepare again when you want to resume.");
				return;
			}
			setError(`Could not ${prepare ? "prepare" : "check"} the sandbox: ${errorMessage(cause)}. ${prepare ? "Try preparation again after resolving the problem." : "Refresh status to retry."}`);
		} finally {
			setBusy(undefined);
			onBusyChange(false);
		}
	};

	const cancel = () => {
		cancelled.current = true;
		void api.cancelSandboxPrepare({}).catch(() => { cancelled.current = false; });
	};

	const preparing = busy === "preparing" || status?.preparing === true;
	const disabled = checking || busy !== undefined || status?.preparing === true;
	const commands = status?.supported ? HARNESS_IDS.flatMap((harness) => {
		const command = status.loginCommands?.[harness];
		return command ? [{ harness, command }] : [];
	}) : [];

	return (
		<section aria-labelledby={titleId} aria-busy={disabled} className="settings-group space-y-3">
			<SectionHeader id={titleId} icon={<BoxIcon />} title="Sandbox" summary="Agents run inside a Linux sandbox, with a private Python and their own sign-ins." />
			<p role="status" className="flex items-center gap-2 text-sm font-medium">
				{preparing && <span aria-hidden className="size-1.5 shrink-0 animate-pulse rounded-full bg-ember" />}
				{checking ? "Checking runtime…" : preparing ? "Preparing Python and packages… Keep this window open; the first download may take a few minutes." : busy === "refreshing" ? "Refreshing runtime and harness discovery…" : !status ? "Runtime status unavailable." : !status.supported ? "Not supported on this OS. Native containment is Linux-only; runs on this platform are not sandboxed." : status.ready ? "Ready. Harnesses and their tools run in the Linux sandbox." : "Not ready. Linux runs are blocked until sandbox prerequisites are available."}
			</p>
			{status?.reason && <p className="break-words text-sm text-muted-foreground">{status.reason}</p>}
			{notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
			{error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
			{status?.supported && !status.ready && (
				<p className="text-sm text-muted-foreground">Requires <code>bubblewrap</code>, <code>passt</code> (provides <code>pasta</code>), and <code>util-linux</code> (provides <code>setpriv</code>), plus bundled <code>uv</code>. Preparation downloads private Python, NumPy and pandas; it does not install OS packages.</p>
			)}
			{status?.supported && status.ready && status.python && (
				<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
					<dt className="text-muted-foreground">Python</dt><dd className="break-all font-mono text-xs">{status.python.version}</dd>
					<dt className="text-muted-foreground">NumPy</dt><dd className="break-all font-mono text-xs">{status.python.numpy}</dd>
					<dt className="text-muted-foreground">pandas</dt><dd className="break-all font-mono text-xs">{status.python.pandas}</dd>
				</dl>
			)}
			<div className="flex flex-wrap gap-2">
				{status?.supported && !status.ready && <Button size="sm" disabled={disabled} onClick={() => void update(true)}>{preparing ? "Preparing Python…" : "Prepare Python environment"}</Button>}
				{preparing && <Button variant="outline" size="sm" onClick={cancel}>Cancel</Button>}
				<Button variant="outline" size="sm" disabled={disabled} onClick={() => void update(false)}>Refresh status</Button>
			</div>
			{status?.supported && (
				<div className="space-y-3 pt-1">
					<h3 className="text-sm font-medium">Private harness logins</h3>
					<p className="text-sm text-muted-foreground">Host logins are not imported. Sign in separately using these commands in your terminal, then refresh status to reload harnesses and models.</p>
					{status.profileRoot && <p className="text-sm text-muted-foreground">Private profiles: <span className="break-all select-text font-mono text-xs">{status.profileRoot}</span></p>}
					{commands.map(({ harness, command }) => <LoginCommand key={harness} harness={harness} command={command} />)}
				</div>
			)}
		</section>
	);
}

function LoginCommand({ harness, command }: { harness: HarnessId; command: string }) {
	const id = React.useId();
	const [copied, setCopied] = React.useState(false);
	const [error, setError] = React.useState<string>();
	const copy = async () => {
		setError(undefined);
		try {
			await navigator.clipboard.writeText(command);
			setCopied(true);
		} catch {
			setError("Could not copy. Select the command and copy it manually.");
		}
	};
	return (
		<div className="space-y-1.5">
			<div className="flex items-center justify-between gap-3">
				<label htmlFor={id} className="text-sm capitalize">{harness}</label>
				<Button variant="ghost" size="sm" aria-label={`Copy ${harness} login command`} onClick={() => void copy()}>{copied ? "Copied" : "Copy command"}</Button>
			</div>
			<textarea id={id} aria-label={`${harness} private login command`} readOnly value={command} rows={2} onFocus={(event) => event.currentTarget.select()} className="block w-full resize-y rounded-md border border-input bg-muted/40 px-2 py-1.5 font-mono text-xs leading-relaxed select-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
			{copied && <span role="status" className="sr-only">{harness} login command copied.</span>}
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
		</div>
	);
}
