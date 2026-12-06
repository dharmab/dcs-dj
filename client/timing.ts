import { intensity } from "../src/dj/category";
import type { Category, CrossfadeSettings } from "../src/protocol";

/**
 * Returns the crossfade duration in seconds for a track change. rotated is true if
 * the new track replaces a long-playing track in the same category.
 */
export function crossfadeSeconds(
  from: Category | undefined,
  to: Category,
  rotated: boolean,
  settings: CrossfadeSettings,
): number {
  if (from === undefined) {
    return settings.upSeconds;
  }
  if (rotated) {
    return settings.rotationSeconds;
  }
  if (from === "briefing" && to === "mission") {
    return settings.briefingToMissionSeconds;
  }
  const isHigherOrSame = intensity(to) >= intensity(from);
  return isHigherOrSame ? settings.upSeconds : settings.downSeconds;
}

/**
 * Returns the playback position in seconds of a looping track that started at
 * startTime (server time, ms), given the current server time and the track length.
 */
export function trackPosition(
  startTime: number,
  serverNow: number,
  duration: number,
): number {
  const elapsed = (serverNow - startTime) / 1000;
  return ((elapsed % duration) + duration) % duration;
}

/** Returns the distance in seconds between two positions in a looping track. */
export function loopDistance(a: number, b: number, duration: number): number {
  const distance = Math.abs(a - b);
  return Math.min(distance, duration - distance);
}
