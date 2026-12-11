#!/usr/bin/env bun
/** bin entry: ffmpef <file> --<script> [options] | list | --help. */
import { cliMain } from "./cli";

process.exit(await cliMain(process.argv.slice(2)));