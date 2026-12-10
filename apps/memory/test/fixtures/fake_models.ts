#!/usr/bin/env bun
/** Stands in for `vulcanus-models redact-texts` in tests: JSON {"texts": [...]} on stdin, same output shape. */
const argv = process.argv.slice(2);
if (argv[0] === "--fail") {
  console.error("redact-texts failed: model download refused");
  process.exit(1);
}
if (argv[0] !== "redact-texts") process.exit(2);
const { texts } = JSON.parse(await Bun.stdin.text()) as { texts: string[] };
console.log(JSON.stringify({ texts: texts.map((t) => t.replaceAll("Ana", "[GIVEN_NAME_1]")) }));

export {};
