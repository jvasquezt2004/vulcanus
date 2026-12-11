/** The --export preset table: what each delivery target/master produces.
 *
 *  - target: the frame --fit reshapes the source to (web/social delivery presets)
 *  - video/audio: encoder arguments (the codec and its options); masters keep the source
 *    size and rate, delivery presets resize per --fit
 *  - normalize: loudness-normalise the audio to -14 LUFS (EBU R128, two-pass) unless
 *    --no-normalize reports it and delivers as is
 *  - requireAlpha: the preset keeps the source alpha and refuses a source without one
 */
export interface Preset {
  /** The --list line. */
  summary: string;
  /** Default output extension ("" keeps the input's extension). */
  ext: string;
  /** Target frame for --fit. */
  target?: { width: number; height: number };
  /** Video encoder arguments (after -c:v). */
  video?: string[];
  /** Audio encoder arguments (after -c:a); absent keeps whatever the container takes. */
  audio?: string[];
  /** Platform maximum length in seconds. */
  maxDuration?: number;
  /** Normalise to -14 LUFS unless --no-normalize. */
  normalize?: boolean;
  /** +faststart (mp4 web delivery). */
  faststart?: boolean;
  /** Keep the source alpha; refuse a source without one. */
  requireAlpha?: boolean;
  /** key-fill: write <out> (fill) and <out stem>_key.mov (the matte). */
  keyFill?: boolean;
  /** Write numbered RGBA PNGs + manifest.json into a new folder. */
  pngSequence?: boolean;
  /** Stream copy, no re-encode. */
  copy?: boolean;
  /** Require an HDR10/HLG source and keep its colour tags. */
  hdr?: boolean;
  /** AV1: prefer libsvtav1, fall back to libaom-av1, missing_tool without either. */
  av1?: boolean;
  /** GIF: fixed 480 px / 12 fps palette chain, no audio. */
  gif?: boolean;
}

export const PRESETS: Record<string, Preset> = {
  youtube: {
    summary: "1920x1080 H.264 CRF 18 high profile, AAC 192k 48 kHz, faststart",
    ext: ".mp4",
    target: { width: 1920, height: 1080 },
    video: ["libx264", "-crf", "18", "-profile:v", "high", "-pix_fmt", "yuv420p"],
    audio: ["aac", "-b:a", "192k", "-ar", "48000"],
    normalize: true,
    faststart: true,
  },
  youtube4k: {
    summary: "3840x2160 H.264 CRF 18, AAC 192k 48 kHz, faststart",
    ext: ".mp4",
    target: { width: 3840, height: 2160 },
    video: ["libx264", "-crf", "18", "-pix_fmt", "yuv420p"],
    audio: ["aac", "-b:a", "192k", "-ar", "48000"],
    normalize: true,
    faststart: true,
  },
  reels: {
    summary: "1080x1920 9:16 H.264 CRF 20, AAC 128k, max 90 s (Instagram Reels)",
    ext: ".mp4",
    target: { width: 1080, height: 1920 },
    video: ["libx264", "-crf", "20", "-pix_fmt", "yuv420p"],
    audio: ["aac", "-b:a", "128k", "-ar", "48000"],
    maxDuration: 90,
    normalize: true,
  },
  tiktok: {
    summary: "1080x1920 9:16 H.264 CRF 20, AAC 128k, max 600 s (TikTok)",
    ext: ".mp4",
    target: { width: 1080, height: 1920 },
    video: ["libx264", "-crf", "20", "-pix_fmt", "yuv420p"],
    audio: ["aac", "-b:a", "128k", "-ar", "48000"],
    maxDuration: 600,
    normalize: true,
  },
  shorts: {
    summary: "1080x1920 9:16 H.264 CRF 20, AAC 128k, max 180 s (YouTube Shorts)",
    ext: ".mp4",
    target: { width: 1080, height: 1920 },
    video: ["libx264", "-crf", "20", "-pix_fmt", "yuv420p"],
    audio: ["aac", "-b:a", "128k", "-ar", "48000"],
    maxDuration: 180,
    normalize: true,
  },
  linkedin: {
    summary: "1080x1080 1:1 H.264 CRF 20, AAC 128k, max 600 s (LinkedIn)",
    ext: ".mp4",
    target: { width: 1080, height: 1080 },
    video: ["libx264", "-crf", "20", "-pix_fmt", "yuv420p"],
    audio: ["aac", "-b:a", "128k", "-ar", "48000"],
    maxDuration: 600,
    normalize: true,
  },
  facebook: {
    summary: "1920x1080 16:9 H.264 CRF 21, AAC 128k (Facebook)",
    ext: ".mp4",
    target: { width: 1920, height: 1080 },
    video: ["libx264", "-crf", "21", "-pix_fmt", "yuv420p"],
    audio: ["aac", "-b:a", "128k", "-ar", "48000"],
    normalize: true,
  },
  x: {
    summary: "1280x720 H.264 CRF 22, AAC 128k, max 140 s (Twitter/X)",
    ext: ".mp4",
    target: { width: 1280, height: 720 },
    video: ["libx264", "-crf", "22", "-pix_fmt", "yuv420p"],
    audio: ["aac", "-b:a", "128k", "-ar", "48000"],
    maxDuration: 140,
    normalize: true,
  },
  "youtube-hdr": {
    summary: "HEVC Main10 keeping the source's HDR10/HLG tags (refuses an SDR source)",
    ext: ".mp4",
    video: ["libx265", "-crf", "18", "-pix_fmt", "yuv420p10le", "-tag:v", "hvc1"],
    audio: ["aac", "-b:a", "192k", "-ar", "48000"],
    hdr: true,
    normalize: true,
    faststart: true,
  },
  "youtube-av1": {
    summary: "1080p AV1 (libsvtav1, libaom fallback), AAC 192k 48 kHz, faststart",
    ext: ".mp4",
    target: { width: 1920, height: 1080 },
    av1: true,
    audio: ["aac", "-b:a", "192k", "-ar", "48000"],
    normalize: true,
    faststart: true,
  },
  prores: {
    summary: "ProRes 422 HQ .mov, PCM 16-bit audio (editing master, source size)",
    ext: ".mov",
    video: ["prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le"],
    audio: ["pcm_s16le"],
  },
  "dnxhr-lb": {
    summary: "DNxHR LB 8-bit 4:2:2 .mov, PCM 16-bit audio (source size)",
    ext: ".mov",
    video: ["dnxhd", "-profile:v", "dnxhr_lb", "-pix_fmt", "yuv422p"],
    audio: ["pcm_s16le"],
  },
  "dnxhr-sq": {
    summary: "DNxHR SQ 8-bit 4:2:2 .mov, PCM 16-bit audio (source size)",
    ext: ".mov",
    video: ["dnxhd", "-profile:v", "dnxhr_sq", "-pix_fmt", "yuv422p"],
    audio: ["pcm_s16le"],
  },
  "dnxhr-hq": {
    summary: "DNxHR HQ 8-bit 4:2:2 .mov, PCM 16-bit audio (source size)",
    ext: ".mov",
    video: ["dnxhd", "-profile:v", "dnxhr_hq", "-pix_fmt", "yuv422p"],
    audio: ["pcm_s16le"],
  },
  "dnxhr-hqx": {
    summary: "DNxHR HQX 10-bit 4:2:2 .mov, PCM 16-bit audio (source size)",
    ext: ".mov",
    video: ["dnxhd", "-profile:v", "dnxhr_hqx", "-pix_fmt", "yuv422p10le"],
    audio: ["pcm_s16le"],
  },
  "dnxhr-444": {
    summary: "DNxHR 444 10-bit 4:4:4 .mov, PCM 16-bit audio (source size)",
    ext: ".mov",
    video: ["dnxhd", "-profile:v", "dnxhr_444", "-pix_fmt", "yuv444p10le"],
    audio: ["pcm_s16le"],
  },
  "key-fill": {
    summary: "fill + key pair from an alpha source (<out> fill + <out stem>_key.mov matte)",
    ext: ".mov",
    video: ["prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le"],
    audio: ["pcm_s16le"],
    requireAlpha: true,
    keyFill: true,
  },
  prores4444: {
    summary: "ProRes 4444 .mov keeping the source alpha (refuses a source without one)",
    ext: ".mov",
    video: ["prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le"],
    audio: ["pcm_s16le"],
    requireAlpha: true,
  },
  prores4444xq: {
    summary: "ProRes 4444 XQ .mov keeping the source alpha (refuses a source without one)",
    ext: ".mov",
    video: ["prores_ks", "-profile:v", "5", "-pix_fmt", "yuva444p10le"],
    audio: ["pcm_s16le"],
    requireAlpha: true,
  },
  qtrle: {
    summary: "QuickTime Animation (RLE) .mov keeping the source alpha (refuses a source without one)",
    ext: ".mov",
    video: ["qtrle", "-pix_fmt", "argb"],
    audio: ["pcm_s16le"],
    requireAlpha: true,
  },
  "vp9-alpha": {
    summary: "VP9 .webm keeping the source alpha (refuses a source without one)",
    ext: ".webm",
    video: ["libvpx-vp9", "-pix_fmt", "yuva420p"],
    audio: ["libopus", "-b:a", "160k"],
    requireAlpha: true,
  },
  "hap-alpha": {
    summary: "Hap .mov keeping the source alpha (refuses a source without one)",
    ext: ".mov",
    video: ["hap", "-format", "14", "-pix_fmt", "rgba"],
    audio: ["pcm_s16le"],
    requireAlpha: true,
  },
  "png-sequence": {
    summary: "numbered RGBA PNGs + manifest.json in a new folder (keeps the source alpha)",
    ext: "",
    requireAlpha: true,
    pngSequence: true,
  },
  h265: {
    summary: "HEVC CRF 24 (libx265) with the hvc1 tag for Apple compatibility",
    ext: ".mp4",
    video: ["libx265", "-crf", "24", "-tag:v", "hvc1"],
    audio: ["aac", "-b:a", "192k", "-ar", "48000"],
    normalize: true,
  },
  gif: {
    summary: "480 px wide palette-optimised GIF at 12 fps (short previews)",
    ext: ".gif",
    gif: true,
  },
  copy: {
    summary: "stream copy, no re-encode: same codecs, container and colour tags as the source",
    ext: "",
    copy: true,
  },
};

/** The preset names in --list order. */
export const PRESET_NAMES = Object.keys(PRESETS);