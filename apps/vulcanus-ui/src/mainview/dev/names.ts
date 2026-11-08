const MULTI = [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"];

/** Splits a file name into stem and extension, treating `.tar.gz` and friends as one extension. */
export function splitName(name: string): { stem: string; ext: string } {
	const lower = name.toLowerCase();
	for (const multi of MULTI) if (lower.endsWith(multi) && name.length > multi.length) return { stem: name.slice(0, -multi.length), ext: name.slice(-multi.length) };
	const dot = name.lastIndexOf(".");
	return dot > 0 ? { stem: name.slice(0, dot), ext: name.slice(dot) } : { stem: name, ext: "" };
}

/** Returns an error message for an unusable file or folder name, or null when it is fine. */
export function nameProblem(name: string): string | null {
	if (name.trim() === "") return "Enter a name.";
	if (name !== name.trim()) return "A name can't start or end with a space.";
	if (name === "." || name === "..") return `"${name}" is not a valid name.`;
	if (/[\/\0]/.test(name)) return "A name can't contain a slash.";
	if (new TextEncoder().encode(name).length > 255) return "That name is too long.";
	return null;
}

/** `name (1).ext`, `name (2).ext`... until `exists` says the candidate is free. */
export function uniqueName(name: string, exists: (candidate: string) => boolean): string {
	if (!exists(name)) return name;
	const { stem, ext } = splitName(name);
	for (let n = 1; n < 10_000; n++) {
		const candidate = `${stem} (${n})${ext}`;
		if (!exists(candidate)) return candidate;
	}
	throw new Error("Could not find a free name.");
}
