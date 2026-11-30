/** The bounded non-MCP pass: print a bounded block (startup context, core memories) and exit.
 *
 * As `memory --startup-context` does today: compute the block, print it, exit. No MCP server is
 * started and no connection is made — the desktop feeds the block into the first prompt.
 */
export interface StartupContextOptions {
  /** Computes the block (bounded). An empty string is a legitimate answer: print an empty line and exit. */
  block: () => string | Promise<string>;
  /** Default: stdout. Injected for tests. */
  write?: (text: string) => void;
  /** Default: process.exit(0). Injected for tests (does not terminate). */
  exit?: () => void;
}

export function runStartupContext(options: StartupContextOptions): Promise<void> {
  return (async () => {
    const text = await options.block();
    // Python's print(): always terminates the line.
    (options.write ?? ((t: string) => process.stdout.write(t)))(text + "\n");
    (options.exit ?? (() => process.exit(0)))();
  })();
}
