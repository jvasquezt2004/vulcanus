/** Extra subcommands run next to the tools, like Python's COMMANDS dict.
 *
 * A command has no zod schema: it takes the raw remaining argv and does its own
 * argument handling, exactly like Python's `run_script(argv)`.
 */
export interface CliCommand {
  /** What `list` says about it, first sentence of a description. */
  description: string;
  run(argv: string[]): number | Promise<number>;
}

export type Commands = Record<string, CliCommand>;
