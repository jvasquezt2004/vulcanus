import { dlopen, FFIType } from "bun:ffi";

/**
 * On Linux, GTK sends file dialogs through the XDG desktop portal. Electrobun gives the portal
 * a parent-window handle it cannot use ("Unhandled parent window type"), so the dialog never
 * appears and `Utils.openFileDialog` blocks forever. Telling GTK to skip the portal makes it
 * open a regular GTK file chooser instead, which works. Must run before the first dialog.
 */
export function disableGtkPortal(): void {
	if (process.platform !== "linux") return;
	try {
		const libc = dlopen("libc.so.6", { setenv: { args: [FFIType.cstring, FFIType.cstring, FFIType.i32], returns: FFIType.i32 } });
		libc.symbols.setenv(Buffer.from("GTK_USE_PORTAL\0"), Buffer.from("0\0"), 1);
	} catch (error) {
		console.warn("Could not disable the GTK portal; folder dialogs may not appear:", error);
	}
}

/**
 * Can this webview play audio and video? WebKitGTK builds a GStreamer pipeline for every media
 * element, and without the `autoaudiosink` element (package `gst-plugins-good` on most distros)
 * the web process aborts as soon as one exists. So it is probed up front, not discovered by crashing.
 */
export async function probeMedia(): Promise<{ available: boolean; hint?: string }> {
	if (process.platform !== "linux") return { available: true };
	const inspect = Bun.which("gst-inspect-1.0");
	if (!inspect) return { available: true }; // can't tell; assume the platform default works
	const proc = Bun.spawn([inspect, "autoaudiosink"], { stdout: "ignore", stderr: "ignore" });
	if ((await proc.exited) === 0) return { available: true };
	return { available: false, hint: "Install GStreamer's “good” plugins (gst-plugins-good) to play audio and video here." };
}
