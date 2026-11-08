let loginPath: Promise<string> | undefined;

/**
 * PATH as a login + interactive shell sees it. A desktop app launched from a launcher
 * does not inherit the user's shell profile, so tools installed through mise, nvm, uv,
 * ~/.local/bin, etc. would otherwise be invisible to it. Resolved once per app run.
 */
function resolveLoginPath(): Promise<string> {
	loginPath ??= (async () => {
		const fallback = process.env.PATH ?? "";
		const shell = process.env.SHELL || "/bin/sh";
		try {
			const proc = Bun.spawn([shell, "-ilc", 'printf "__VPATH__%s__VEND__" "$PATH"'], {
				stdout: "pipe",
				stderr: "ignore",
				stdin: "ignore",
			});
			const timer = setTimeout(() => proc.kill(), 5000);
			const out = await new Response(proc.stdout).text();
			clearTimeout(timer);
			const match = out.match(/__VPATH__(.*?)__VEND__/s);
			if (!match?.[1]) return fallback;
			// Keep anything the app was launched with, then add the shell's view.
			return [...new Set([...match[1].split(":"), ...fallback.split(":")])].filter(Boolean).join(":");
		} catch {
			return fallback;
		}
	})();
	return loginPath;
}

/** Environment for every spawned harness: the app's env with the login-shell PATH. */
export async function harnessEnv(extra: Record<string, string> = {}): Promise<Record<string, string>> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined) env[key] = value;
	}
	env.PATH = await resolveLoginPath();
	return { ...env, ...extra };
}

/** Finds an executable on the login-shell PATH. */
export async function which(bin: string): Promise<string | null> {
	return Bun.which(bin, { PATH: await resolveLoginPath() });
}
