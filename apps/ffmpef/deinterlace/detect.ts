/** Interlace detection over ffmpeg's idet filter (the same detector ffprobe exposes).
 *  The bundled ffmpeg-static has no ffprobe binary, so we run `ffmpeg -vf idet -f null -`
 *  and parse the idet summary it logs. */
import { runFfmpegCapture } from "../src/shared";

/** What idet made of the footage. */
export interface InterlaceInfo {
  /** interlaced: most frames interlaced; progressive: most frames progressive;
   *  mixed: a real mix; undetermined: too little motion/detail for idet to judge. */
  verdict: "interlaced" | "progressive" | "mixed" | "undetermined";
  /** Dominant field order when interlaced (from the multi-frame detection). */
  parity?: "tff" | "bff";
  /** Multi-frame detection counts (the reliable ones). */
  tff: number;
  bff: number;
  progressive: number;
  undetermined: number;
  /** Repeated-field counts (progressive content encoded as interlaced repeats a field). */
  repeatedTop: number;
  repeatedBottom: number;
}

/** Run idet over a file and classify it. Throws on ffmpeg failure (bad/unreadable input). */
export async function detectInterlace(file: string): Promise<InterlaceInfo> {
  const stderr = await runFfmpegCapture(["-i", file, "-vf", "idet", "-f", "null", "-"]);
  const multi = /Multi frame detection: TFF:\s*(\d+) BFF:\s*(\d+) Progressive:\s*(\d+) Undetermined:\s*(\d+)/.exec(stderr);
  const repeated = /Repeated Fields: Neither:\s*\d+ Top:\s*(\d+) Bottom:\s*(\d+)/.exec(stderr);
  if (multi === null) {
    throw new Error(`no idet report for ${file} (is it a video?)`);
  }
  const [tff, bff, progressive, undetermined] = [multi[1]!, multi[2]!, multi[3]!, multi[4]!].map(Number);
  const repeatedTop = repeated ? Number(repeated[1]) : 0;
  const repeatedBottom = repeated ? Number(repeated[2]) : 0;

  const total = tff + bff + progressive + undetermined;
  let verdict: InterlaceInfo["verdict"];
  let parity: InterlaceInfo["parity"];
  if (total === 0 || (tff + bff) / total <= 0.5) {
    if (total > 0 && progressive / total > 0.5) verdict = "progressive";
    else if (total > 0 && undetermined / total > 0.5) verdict = "undetermined";
    else verdict = "mixed";
  } else {
    verdict = "interlaced";
    parity = tff >= bff ? "tff" : "bff";
  }
  return { verdict, parity, tff, bff, progressive, undetermined, repeatedTop, repeatedBottom };
}

/** The one-line report printed by --check-interlace. */
export function interlaceReport(info: InterlaceInfo): string {
  const counts = `multi-frame: TFF ${info.tff}, BFF ${info.bff}, progressive ${info.progressive}, undetermined ${info.undetermined}`;
  const repeated = `repeated fields: top ${info.repeatedTop}, bottom ${info.repeatedBottom}`;
  const parity = info.parity === undefined ? "" : ` (${info.parity})`;
  return `${info.verdict}${parity}: ${counts}; ${repeated}`;
}