#!/usr/bin/env bun
/** bin entry: vulcanus-charts <subcommand>. bash-cell-marked Bun script. */
import { cliMain } from "./cli";

const code = await cliMain(process.argv.slice(2));
process.exit(code);
