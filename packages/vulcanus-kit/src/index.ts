export * from "./catalog";
export * from "./search";
export * from "./config";
export * from "./static-catalog";
export * from "./cache";
export * from "./text";
export { defineTool, NO_CONTEXT } from "./direct-tool";
export type { DirectTool, ToolContext } from "./direct-tool";
// ToolDefinition is re-exported from ./catalog (the same shape the gateway catalogs use).
export * from "./startup";
export * from "./meta";
// direct-server is intentionally not re-exported here: it carries the MCP SDK
// dependency. Direct applications import "vulcanus-kit/direct-server" explicitly.
// CLI contract (v0.3): parser, output, contract and command registry.
export { summarizeFields, parseToolArgs, CliUsageError, HelpRequested } from "./cli-parser";
export type { Flag, FlagKind, ParsedArgs } from "./cli-parser";
export { firstSentence, listTable, catalogEnvelope } from "./cli-output";
export type { CliCommand, Commands } from "./cli-command";
export { runCli } from "./cli-contract";
export type { CliTool } from "./cli-contract";
