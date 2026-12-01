/** JSON stdout, stderr diagnostics, exit codes and the `list` table text.
 *
 * Ported from packages/mcp-toolkit/src/mcp_toolkit/cli.py (first_sentence, run_cli).
 */

/** `charts list`'s one-line-per-tool text, capped at `most` characters. */
export function firstSentence(text: string, most = 110): string {
  const sentence = text.trim().split(". ")[0]!.replace(/\.+$/, "").replace(/\n/g, " ");
  if (sentence.length <= most) return sentence;
  return sentence.slice(0, most - 3).trimEnd() + "...";
}

/** One line per (command, description), padded to the longest name — Python's `list` output. */
export function listTable(rows: [string, string][]): string {
  const width = Math.max(0, ...rows.map((r) => r[0].length));
  return rows.map(([name, description]) => `${name.padEnd(width)}  ${description}`).join("\n");
}

/** The catalog envelope: exactly what the Python `catalog` subcommand emits. */
export function catalogEnvelope(toolDefs: unknown[]): { version: 1; usesCatalog: true; tools: unknown[] } {
  return { version: 1, usesCatalog: true, tools: toolDefs };
}
