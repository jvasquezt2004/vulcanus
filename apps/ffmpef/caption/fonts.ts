/** On-demand font resolution for the caption scripts: a font that is installed on the system is
 *  used as-is; a catalog font that is not gets downloaded from the google/fonts repository into a
 *  cache directory and exposed to libass through the ass filter's `fontsdir`; any other name is
 *  passed through and libass/fontconfig substitutes the closest match. */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** Catalog fonts: all free for use in video (SIL OFL or Apache 2.0), from the google/fonts repo. */
const CATALOG: Record<string, { family: string; path: string }> = {
  Anton: { family: "Anton", path: "ofl/anton/Anton-Regular.ttf" },
  "Bebas Neue": { family: "Bebas Neue", path: "ofl/bebasneue/BebasNeue-Regular.ttf" },
  "Archivo Black": { family: "Archivo Black", path: "ofl/archivoblack/ArchivoBlack-Regular.ttf" },
  Poppins: { family: "Poppins", path: "ofl/poppins/Poppins-Bold.ttf" },
  Montserrat: { family: "Montserrat", path: "ofl/montserrat/Montserrat[wght].ttf" },
  Oswald: { family: "Oswald", path: "ofl/oswald/Oswald[wght].ttf" },
  "Press Start 2P": { family: "Press Start 2P", path: "ofl/pressstart2p/PressStart2P-Regular.ttf" },
  "Luckiest Guy": { family: "Luckiest Guy", path: "apache/luckiestguy/LuckiestGuy-Regular.ttf" },
  Bangers: { family: "Bangers", path: "ofl/bangers/Bangers-Regular.ttf" },
  "Nanum Gothic": { family: "NanumGothic", path: "ofl/nanumgothic/NanumGothic-Regular.ttf" },
};

const BY_NORMALIZED = new Map(Object.entries(CATALOG).map(([name, entry]) => [normalize(name), entry]));

const REPO = "https://raw.githubusercontent.com/google/fonts/main/";

/** Font directories scanned for installed fonts when fontconfig is not available. */
const FONT_DIRS = [
  "/System/Library/Fonts",
  "/Library/Fonts",
  path.join(os.homedir(), "Library/Fonts"),
  "/usr/share/fonts",
  "/usr/local/share/fonts",
  path.join(os.homedir(), ".fonts"),
  path.join(os.homedir(), ".local/share/fonts"),
];

/** A font libass can use: the family name, plus a directory to scan when it is not installed. */
export interface ResolvedFont {
  name: string;
  fontsdir?: string;
}

function normalize(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function cacheDir(): string {
  if (process.platform === "darwin") return path.join(os.homedir(), "Library/Caches/ffmpef/fonts");
  return path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"), "ffmpef/fonts");
}

/** True when fontconfig (or a plain directory scan) finds the family on this system. */
function installed(name: string): boolean {
  try {
    const fc = Bun.spawnSync(["fc-list", `:family=${name}`, "family"]);
    if (fc.exitCode === 0) return fc.stdout.toString().trim() !== "";
  } catch {
    // No fontconfig binary: fall back to scanning the common font directories.
  }
  const want = normalize(name);
  for (const dir of FONT_DIRS) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    if (entries.some((file) => normalize(file).includes(want))) return true;
  }
  return false;
}

/** Download a catalog font into the cache (once) and return the cache directory. */
async function download(entry: { family: string; path: string }): Promise<string> {
  const dir = cacheDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, path.basename(entry.path));
  if (!fs.existsSync(file)) {
    const url = REPO + entry.path.split("/").map(encodeURIComponent).join("/");
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  }
  return dir;
}

/** Resolve a requested font name: installed → use it; catalog → download into the cache and
 *  expose it via fontsdir; otherwise pass it through for libass to substitute. */
export async function resolveFont(requested: string): Promise<ResolvedFont> {
  const entry = BY_NORMALIZED.get(normalize(requested));
  if (entry === undefined) return { name: requested };
  if (installed(entry.family)) return { name: entry.family };
  try {
    return { name: entry.family, fontsdir: await download(entry) };
  } catch (error) {
    console.error(
      `ffmpef: could not download the ${entry.family} font (${error instanceof Error ? error.message : String(error)}); ` +
        "falling back to a system font",
    );
    return { name: entry.family };
  }
}

/** The catalog font families, for help output. */
export function catalogFonts(): string[] {
  return Object.values(CATALOG).map((entry) => entry.family);
}

/** A font file that filters like drawtext can load directly (they get an explicit path, never a
 *  family name): the cached catalog fonts first, then the system font directories. TrueType/OpenType
 *  are preferred over collections. Undefined when no font file is anywhere on this system. */
export function findFontFile(): string | undefined {
  const dirs = [cacheDir(), ...FONT_DIRS];
  for (const pattern of [/\.(ttf|otf)$/i, /\.ttc$/i]) {
    for (const dir of dirs) {
      let entries: string[];
      try {
        entries = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const file of entries.sort()) {
        if (pattern.test(file)) return path.join(dir, file);
      }
    }
  }
  return undefined;
}