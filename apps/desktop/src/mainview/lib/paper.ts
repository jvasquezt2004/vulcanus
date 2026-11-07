/**
 * Ragged paper edges. Each variant is an authored SVG outline (a rectangle whose edges
 * wobble, with a couple of small bites) used as a CSS mask on the clipping's backing layer.
 * Deterministic: the same seed always draws the same torn edge.
 */

function rng(seed: number) {
	let s = seed >>> 0 || 1;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 4294967296;
	};
}

function outline(seed: number): string {
	const rand = rng(seed);
	const wobble = (amp: number) => (rand() - 0.5) * 2 * amp;
	const pts: [number, number][] = [];
	const steps = 14;
	const inset = 1.6; // keep the wobble inside the 0-100 viewBox
	for (let i = 0; i <= steps; i++) pts.push([inset + ((100 - 2 * inset) * i) / steps + wobble(0.7), inset + wobble(1.1)]);
	for (let i = 1; i <= steps; i++) pts.push([100 - inset + wobble(1.1), inset + ((100 - 2 * inset) * i) / steps + wobble(0.7)]);
	for (let i = 1; i <= steps; i++) pts.push([100 - inset - ((100 - 2 * inset) * i) / steps + wobble(0.7), 100 - inset + wobble(1.1)]);
	for (let i = 1; i < steps; i++) pts.push([inset + wobble(1.1), 100 - inset - ((100 - 2 * inset) * i) / steps + wobble(0.7)]);
	return `M${pts.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}Z`;
}

const cache = new Map<number, string>();

/** A CSS `url(...)` value for the mask of paper variant `n`. */
export function paperMask(n: number): string {
	const key = ((n % 6) + 6) % 6;
	let mask = cache.get(key);
	if (!mask) {
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none"><path d="${outline(key * 977 + 31)}" fill="#000"/></svg>`;
		mask = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
		cache.set(key, mask);
	}
	return mask;
}

/** Stable small hash of a name, for a repeatable tilt and paper variant per file. */
export function hashName(name: string): number {
	let h = 2166136261;
	for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
	return h >>> 0;
}
