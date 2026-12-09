#!/usr/bin/env bun
/** bin entry: vulcanus-algo <tool> --flags | list | catalog | <tool> --help. */
import { cliMain } from "./cli";

process.exit(await cliMain(process.argv.slice(2)));
