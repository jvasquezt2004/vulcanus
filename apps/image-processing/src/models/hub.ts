/** One pinned file from the Hugging Face Hub, kept in the standard cache layout (shared with Python's huggingface_hub). */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface HubFile {
  repo: string;
  revision: string; // a commit, so an upload to the repository changes nothing until this is updated
  file: string;
  sha256: string; // checked after a download
}

export function hubCache(env: NodeJS.ProcessEnv = process.env): string {
  if (env.HF_HUB_CACHE) return env.HF_HUB_CACHE;
  const home = env.HF_HOME || path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "huggingface");
  return path.join(home, "hub");
}

/** The local path of `ref`, downloading it on first use. `HF_HUB_OFFLINE=1` never downloads. */
export async function hubFile(ref: HubFile, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const repoDir = path.join(hubCache(env), `models--${ref.repo.replace("/", "--")}`);
  const target = path.join(repoDir, "snapshots", ref.revision, ref.file);
  if (fs.existsSync(target)) return target;
  if (["1", "true", "yes"].includes((env.HF_HUB_OFFLINE ?? "").toLowerCase())) {
    throw new Error(`${ref.repo}/${ref.file} is not downloaded yet and HF_HUB_OFFLINE is set`);
  }
  const url = `https://huggingface.co/${ref.repo}/resolve/${ref.revision}/${ref.file}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`could not download ${url}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (digest !== ref.sha256) throw new Error(`${url} does not match its pinned checksum (got ${digest})`);
  // The blob under its checksum and the snapshot path as a relative link, as huggingface_hub lays them out.
  const blob = path.join(repoDir, "blobs", digest);
  fs.mkdirSync(path.dirname(blob), { recursive: true });
  const partial = `${blob}.${process.pid}.incomplete`;
  fs.writeFileSync(partial, bytes);
  fs.renameSync(partial, blob);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.symlinkSync(path.relative(path.dirname(target), blob), target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") fs.copyFileSync(blob, target);
  }
  return target;
}
