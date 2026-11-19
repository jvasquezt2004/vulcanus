/** Stable small hash of a name (FNV-1a over UTF-16), for a repeatable tilt and colour per file. */
export function hashName(name: string): number {
	let h = 2166136261;
	for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
	return h >>> 0;
}
