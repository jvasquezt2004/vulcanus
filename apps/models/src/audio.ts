/** Audio in and out: decode any recording to mono float32, write 16-bit WAV.
 *
 * WAV is decoded here, in JavaScript. Every other container (MP3, FLAC, OGG, M4A, the audio of an
 * MP4 or WebM...) goes through ffmpeg, straight to mono at the rate asked for, so a long recording
 * is never held at its original rate and channel count. The models resample internally, so the
 * rate only needs to be sensible: 16 kHz for the speech models, 48 kHz for Clear.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { decodeWav, mixdownMono } from "@desert-ant-labs/core/audio";

export interface Audio {
  samples: Float32Array;
  sampleRate: number;
}

function isWav(head: Uint8Array): boolean {
  const tag = (offset: number) => String.fromCharCode(...head.subarray(offset, offset + 4));
  return head.length >= 12 && (tag(0) === "RIFF" || tag(0) === "RF64") && tag(8) === "WAVE";
}

export async function decodeAudio(file: string, rate = 16000): Promise<Audio> {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`no audio file at ${file}`);
  const fd = fs.openSync(file, "r");
  const head = new Uint8Array(12);
  fs.readSync(fd, head, 0, 12, 0);
  fs.closeSync(fd);
  if (isWav(head)) {
    try {
      const { samples, sampleRate, channels } = decodeWav(new Uint8Array(fs.readFileSync(file)));
      return { samples: channels > 1 ? mixdownMono(samples, channels) : samples, sampleRate };
    } catch {
      // An unusual WAV (a codec inside, a broken header): let ffmpeg try.
    }
  }
  return { samples: await decodeWithFfmpeg(file, rate), sampleRate: rate };
}

async function decodeWithFfmpeg(file: string, rate: number): Promise<Float32Array> {
  const ffmpeg = Bun.which("ffmpeg");
  if (!ffmpeg) {
    throw new Error(
      `can't read ${path.basename(file)}: it isn't WAV, and ffmpeg (needed for MP3, FLAC, OGG, M4A, MP4, WebM and others) is not installed`,
    );
  }
  const proc = Bun.spawn(
    [ffmpeg, "-nostdin", "-loglevel", "error", "-i", file, "-vn", "-f", "f32le", "-ac", "1", "-ar", String(rate), "pipe:1"],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  const [bytes, errors, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0 || bytes.byteLength === 0) {
    const reason = errors.trim().split("\n").at(-1) || "no audio found";
    throw new Error(`can't read ${path.basename(file)}: ffmpeg says ${reason}`);
  }
  return new Float32Array(bytes, 0, Math.floor(bytes.byteLength / 4));
}

/** Mono 16-bit PCM WAV, clipped to [-1, 1]. */
export function wav16(samples: Float32Array, sampleRate: number): Uint8Array {
  const data = samples.length * 2;
  const out = new Uint8Array(44 + data);
  const dv = new DataView(out.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) out[offset + i] = text.charCodeAt(i);
  };
  ascii(0, "RIFF");
  dv.setUint32(4, 36 + data, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  ascii(36, "data");
  dv.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    dv.setInt16(44 + i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true);
  }
  return out;
}
