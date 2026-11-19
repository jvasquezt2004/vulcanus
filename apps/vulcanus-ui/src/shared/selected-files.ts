/**
 * Files the person selected on the board, attached to a message as context. They travel with the
 * prompt as a short labelled list after the person's own words, so the agent reads exactly which
 * files "these" means; the apps split it off again to show the files as chips. The macOS app uses
 * the same format (`SelectedFiles` in VulcanusCore), so a chat reads the same in both.
 */
export const SELECTED_FILES_MARKER = "[Files I selected on the board, relative to the working folder]";

/** The prompt for `text` with `paths` attached (just `text` when there are none). */
export function composeSelected(text: string, paths: readonly string[]): string {
	if (paths.length === 0) return text;
	return `${text}\n\n${SELECTED_FILES_MARKER}\n${paths.map((p) => `- ${p}`).join("\n")}`;
}

/** A sent prompt split back into the person's words and the attached paths. */
export function splitSelected(prompt: string): { text: string; paths: string[] } {
	const marker = `\n\n${SELECTED_FILES_MARKER}\n`;
	const at = prompt.lastIndexOf(marker);
	if (at < 0) return { text: prompt, paths: [] };
	const paths = prompt
		.slice(at + marker.length)
		.split("\n")
		.filter((line) => line.startsWith("- "))
		.map((line) => line.slice(2));
	return { text: prompt.slice(0, at), paths };
}
