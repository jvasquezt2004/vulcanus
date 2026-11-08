/**
 * Narrowing helpers for the untyped JSON every harness prints. They never throw: a value of
 * the wrong shape becomes an empty record, `undefined` or an empty array.
 */

export function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

export function asArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

export function asStrings(value: unknown): string[] {
	return asArray(value).filter((item): item is string => typeof item === "string");
}

/** Parses a JSON value, or `undefined` when the text is not JSON. */
export function tryParse(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}
