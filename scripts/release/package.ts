#!/usr/bin/env bun
/**
 * Packages the Bun capabilities as release archives, one per capability and platform.
 *
 *   bun scripts/release/package.ts [--out dist/release] [--version 0.1.0] [app ...]
 *
 * Each app declares its build in package.json under `vulcanus.release`:
 *   command   the installed command name (vulcanus-models)
 *   entries   bun build entry points; the first becomes dist/index.js
 *   external  packages left out of the bundle (native addons, optional heavy deps); they are
 *             installed next to it with `bun install --production`, for this platform
 *   platforms where it runs (default: every release platform)
 *   files     folders the bundle reads at run time (fonts), copied next to dist/
 *
 * The archive `vulcanus-<app>-<version>-<platform>.tar.gz` holds `vulcanus-<app>/` with dist/,
 * package.json, node_modules/ (externals only), the capability manifest and catalog, README, and
 * `bin/<command>` (a launcher that runs dist/index.js with the bun on PATH). Next to the archives,
 * `SHA256SUMS` and `release-<platform>.json` list every archive with its digest; the Homebrew
 * formulas (scripts/release/formulas.ts) and the desktop installer read those.
 *
 * Platform is this machine's: CI runs it once per platform (see .github/workflows/release.yml).
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..");
export const RELEASE_PLATFORMS = ["darwin-arm64", "linux-x64", "linux-arm64"] as const;

interface Release {
  /** The Homebrew description: under 80 characters, no trailing period. */
  desc?: string;
  command: string;
  entries: string[];
  external?: string[];
  platforms?: string[];
  /** Folders or files the bundle reads at run time (fonts, ...), copied next to dist/. */
  files?: string[];
}

export function platformKey(): string {
  return `${process.platform}-${process.arch}`;
}

/** Bun apps with a release block, by folder name. */
export function releasableApps(): Map<string, Release> {
  const apps = new Map<string, Release>();
  for (const name of fs.readdirSync(path.join(ROOT, "apps")).sort()) {
    const file = path.join(ROOT, "apps", name, "package.json");
    if (!fs.existsSync(file)) continue;
    const release = JSON.parse(fs.readFileSync(file, "utf8")).vulcanus?.release as Release | undefined;
    if (release) apps.set(name, release);
  }
  return apps;
}

const matches = (name: string, pattern: string) =>
  pattern.endsWith("/*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;

/** Versions for the external packages: from the app, then from the workspace packages it bundles. */
function externalDependencies(app: string, external: string[]): Record<string, string> {
  const sources = [path.join(ROOT, "apps", app, "package.json")];
  for (const pkg of fs.readdirSync(path.join(ROOT, "packages"))) {
    const file = path.join(ROOT, "packages", pkg, "package.json");
    if (fs.existsSync(file)) sources.push(file);
  }
  const deps: Record<string, string> = {};
  for (const file of sources) {
    for (const [name, version] of Object.entries<string>(JSON.parse(fs.readFileSync(file, "utf8")).dependencies ?? {})) {
      if (deps[name] || version.startsWith("workspace:")) continue;
      if (external.some((pattern) => matches(name, pattern))) deps[name] = version;
    }
  }
  return deps;
}

function run(argv: string[], cwd: string): void {
  const result = Bun.spawnSync(argv, { cwd, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`${argv.join(" ")} failed in ${cwd}`);
}

/**
 * Drops what this platform's archive never loads: other platforms' native libraries (Desert Ant
 * `native/<platform>`, onnxruntime-node `bin/napi-vN/<os>/<arch>`, koffi `build/koffi/<os>_<arch>`)
 * and the browser WASM of Desert Ant packages whose Node entry is native (all but Voz, whose Node
 * entry runs the WASM core). Licenses and notices stay.
 */
export function prune(modules: string, platform: string): void {
  const [os, arch] = platform.split("-") as [string, string];
  const remove = (target: string) => fs.rmSync(target, { recursive: true, force: true });
  const walk = (dir: string, visit: (dir: string, name: string) => void) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      visit(dir, entry.name);
      const next = path.join(dir, entry.name);
      if (fs.existsSync(next)) walk(next, visit);
    }
  };
  walk(modules, (dir, name) => {
    const full = path.join(dir, name);
    if (name === "native" && dir.includes("@desert-ant-labs")) {
      for (const target of fs.readdirSync(full)) if (target !== platform) remove(path.join(full, target));
    } else if (/^napi-v\d+$/.test(name) && path.basename(dir) === "bin") {
      for (const target of fs.readdirSync(full)) {
        if (target !== os) remove(path.join(full, target));
        else for (const a of fs.readdirSync(path.join(full, target))) if (a !== arch) remove(path.join(full, target, a));
      }
    } else if (name === "koffi" && path.basename(dir) === "build") {
      const keep = new Set([`${os}_${arch}`, ...(os === "linux" ? [`musl_${arch}`] : [])]);
      for (const target of fs.readdirSync(full)) if (!keep.has(target)) remove(path.join(full, target));
    }
  });
  const dal = path.join(modules, "@desert-ant-labs");
  if (fs.existsSync(dal)) {
    for (const pkg of fs.readdirSync(dal)) {
      if (pkg === "voz") continue;
      const dist = path.join(dal, pkg, "dist");
      if (!fs.existsSync(dist)) continue;
      for (const file of fs.readdirSync(dist)) if (file.endsWith(".wasm")) remove(path.join(dist, file));
    }
  }
}

const sha256 = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

export function packageApp(app: string, release: Release, out: string, version: string): { file: string; sha256: string } | null {
  const platform = platformKey();
  if (release.platforms && !release.platforms.includes(platform)) {
    console.error(`skip ${app}: not built for ${platform}`);
    return null;
  }
  const source = path.join(ROOT, "apps", app);
  const name = `vulcanus-${app}`;
  const stage = path.join(out, "stage", name);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(path.join(stage, "dist"), { recursive: true });
  fs.mkdirSync(path.join(stage, "bin"), { recursive: true });

  // 1. The bundle: everything but the externals inlined, so no workspace package is needed.
  const external = release.external ?? [];
  const build = ["bun", "build", ...release.entries, "--outdir", path.join(stage, "dist"), "--target", "bun", "--minify"];
  for (const pattern of external) build.push("--external", pattern);
  run(build, source);
  const first = path.basename(release.entries[0]!).replace(/\.ts$/, ".js");
  if (first !== "index.js") fs.renameSync(path.join(stage, "dist", first), path.join(stage, "dist", "index.js"));

  // 2. The externals, installed for this platform.
  const dependencies = externalDependencies(app, external);
  fs.writeFileSync(
    path.join(stage, "package.json"),
    JSON.stringify({ name, version, private: true, type: "module", dependencies }, null, 2) + "\n",
  );
  if (Object.keys(dependencies).length) {
    // Postinstall scripts of the native packages (koffi, onnxruntime-node, sharp) fetch nothing
    // they do not already ship; trust exactly those the workspace trusts.
    const trusted = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).trustedDependencies ?? [];
    const pkg = JSON.parse(fs.readFileSync(path.join(stage, "package.json"), "utf8"));
    pkg.trustedDependencies = trusted.filter((dep: string) => dep in dependencies || external.some((p) => matches(dep, p)));
    fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
    run(["bun", "install", "--production", "--no-save"], stage);
    prune(path.join(stage, "node_modules"), platform);
  }

  // 3. What the desktop and the gateway read, and the docs.
  for (const file of release.files ?? []) {
    fs.cpSync(path.join(source, file), path.join(stage, file), { recursive: true });
  }
  for (const file of ["vulcanus-mcp.json", "vulcanus-capability.json", "catalog.json", "README.md"]) {
    if (fs.existsSync(path.join(source, file))) fs.copyFileSync(path.join(source, file), path.join(stage, file));
  }
  const launcher = path.join(stage, "bin", release.command);
  fs.writeFileSync(
    launcher,
    `#!/bin/sh\n# ${release.command} ${version}: runs the bundle with the bun on PATH.\nhere="$(cd "$(dirname "$0")/.." && pwd -P)"\nexec bun "$here/dist/index.js" "$@"\n`,
  );
  fs.chmodSync(launcher, 0o755);

  // 4. The archive.
  const file = path.join(out, `${name}-${version}-${platform}.tar.gz`);
  run(["tar", "-czf", file, "-C", path.dirname(stage), name], ROOT);
  return { file, sha256: sha256(file) };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let out = path.join(ROOT, "dist/release");
  let version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version ?? "0.0.0";
  const wanted: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--out") out = path.resolve(args[++i]!);
    else if (args[i] === "--version") version = args[++i]!.replace(/^v/, "");
    else wanted.push(args[i]!);
  }
  fs.mkdirSync(out, { recursive: true });
  const apps = releasableApps();
  const selected = wanted.length ? wanted : [...apps.keys()];
  const artifacts: Record<string, { file: string; sha256: string; command: string }> = {};
  for (const app of selected) {
    const release = apps.get(app);
    if (!release) throw new Error(`apps/${app} has no vulcanus.release block in its package.json`);
    const built = packageApp(app, release, out, version);
    if (built) artifacts[app] = { file: path.basename(built.file), sha256: built.sha256, command: release.command };
  }
  fs.rmSync(path.join(out, "stage"), { recursive: true, force: true });
  const platform = platformKey();
  fs.writeFileSync(path.join(out, `release-${platform}.json`), JSON.stringify({ version, platform, artifacts }, null, 2) + "\n");
  fs.appendFileSync(path.join(out, "SHA256SUMS"), Object.values(artifacts).map((a) => `${a.sha256}  ${a.file}\n`).join(""));
  console.log(JSON.stringify(artifacts, null, 2));
}
