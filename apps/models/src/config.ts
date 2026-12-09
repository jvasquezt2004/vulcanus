/** Process-wide settings, read from the environment once.
 *
 * DESERT_ANT_API_KEY is the key from platform.desertant.com. Without it the SDK runs in development
 * mode (fine for a single user trying things out; a shipped build should set it). The desktop apps
 * set it from Settings → Capabilities.
 */

/** Seconds a model worker may sit idle before it is stopped and its memory returned (0 keeps it). */
export function idleUnloadSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.VULCANUS_IDLE_UNLOAD_SECONDS;
  if (raw === undefined || raw.trim() === "") return 600;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : 600;
}

export function apiKey(env: NodeJS.ProcessEnv = process.env): string | null {
  const key = env.DESERT_ANT_API_KEY?.trim();
  return key ? key : null;
}

/** The platforms the Desert Ant native builds ship for. Anywhere else the models cannot run. */
export const SUPPORTED_PLATFORMS = ["darwin-arm64", "linux-x64", "linux-arm64"] as const;

export function platformKey(): string {
  return `${process.platform}-${process.arch}`;
}

export function platformSupported(): boolean {
  return (SUPPORTED_PLATFORMS as readonly string[]).includes(platformKey());
}

export function unsupportedPlatformMessage(): string {
  return `The local models need macOS on Apple silicon or Linux (x64, arm64); this machine is ${platformKey()}.`;
}
