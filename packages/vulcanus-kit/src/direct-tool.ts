/** The direct-tool contract: a named tool with a zod schema, a definition, and an execute.
 *
 * Ported from apps/memory-mcp/src/memory_mcp/global_tool.py (the Python `GlobalTool`), minus the
 * class machinery: a plain object works the same in TypeScript, and the error boundary lives here
 * so every direct server gets the same `Invalid arguments for <tool>: …` wording.
 */
import { z } from "zod";
import { invalidArguments, type ToolResult } from "./text.ts";

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** JSON schema of `structuredContent`, for tools that return one. */
  outputSchema?: Record<string, unknown>;
}

/** What a running tool can do besides compute: report progress, notice cancellation. */
export interface ToolContext {
  /** Tell the caller how far the tool is (MCP notifications/progress). A no-op when the caller did not ask. */
  progress(done: number, total?: number, message?: string): void;
  /** Aborted when the caller cancels the request or the transport closes. */
  signal: AbortSignal;
}

/** The context for a call nobody watches: progress goes nowhere, nothing cancels. */
export const NO_CONTEXT: ToolContext = { progress() {}, signal: new AbortController().signal };

export interface DirectTool<TSchema extends z.ZodType = z.ZodType> {
  readonly name: string;
  readonly description: string;
  readonly schema: TSchema;
  /** What the agent sees in tools/list: name + description + JSON schema of the args. */
  readonly definition: ToolDefinition;
  /** What the tool does with validated arguments. Throwing is allowed: the server answers with an error. */
  run(args: z.infer<TSchema>, ctx: ToolContext): Promise<ToolResult> | ToolResult;
  /** Validates `arguments`, then runs. On invalid arguments: the error boundary, never a throw. */
  execute(toolArgs: Record<string, unknown>, ctx?: ToolContext): Promise<ToolResult>;
}

export function defineTool<TSchema extends z.ZodType>(spec: {
  name: string;
  description: string;
  schema: TSchema;
  /** The shape of `structuredContent`, advertised as the tool's outputSchema. */
  output?: z.ZodType;
  run: (args: z.infer<TSchema>, ctx: ToolContext) => Promise<ToolResult> | ToolResult;
}): DirectTool<TSchema> {
  const definition: ToolDefinition = {
    name: spec.name,
    description: spec.description,
    inputSchema: z.toJSONSchema(spec.schema, { io: "input" }) as Record<string, unknown>,
    ...(spec.output ? { outputSchema: z.toJSONSchema(spec.output) as Record<string, unknown> } : {}),
  };
  return {
    name: spec.name,
    description: spec.description,
    schema: spec.schema,
    definition,
    run: spec.run,
    async execute(toolArgs: Record<string, unknown>, ctx: ToolContext = NO_CONTEXT): Promise<ToolResult> {
      const parsed = spec.schema.safeParse(toolArgs);
      if (!parsed.success) return invalidArguments(spec.name, parsed.error);
      return await spec.run(parsed.data as z.infer<TSchema>, ctx);
    },
  };
}
