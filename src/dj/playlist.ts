export interface Track {
  /** Object key in the R2 bucket. */
  file: string;
  /** Length in seconds from #EXTINF, or null if absent. */
  duration: number | null;
  /** Measured loudness from #EXT-DCSDJ-LOUDNESS, if present. */
  loudness?: Loudness;
}

export interface Loudness {
  /** Integrated loudness in LUFS. */
  integrated: number;
  /** True peak in dBTP. */
  truePeak: number;
}

/** Playlist tag that precedes a track: "#EXT-DCSDJ-LOUDNESS:<LUFS>,<dBTP>". */
export const LOUDNESS_TAG = "#EXT-DCSDJ-LOUDNESS:";

/**
 * Parses an .m3u8 playlist. Absolute paths and URLs are reduced to their file name,
 * because playlists exported from a music player contain local paths.
 * Relative paths are kept as-is.
 */
export function parsePlaylist(text: string): Track[] {
  const tracks: Track[] = [];
  let duration: number | null = null;
  let loudness: Loudness | undefined;
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") {
      continue;
    }
    if (line.startsWith("#EXTINF:")) {
      const seconds = Number.parseFloat(line.slice("#EXTINF:".length));
      duration = Number.isFinite(seconds) && seconds > 0 ? seconds : null;
      continue;
    }
    if (line.startsWith(LOUDNESS_TAG)) {
      loudness = parseLoudness(line.slice(LOUDNESS_TAG.length));
      continue;
    }
    if (line.startsWith("#")) {
      continue;
    }
    const track: Track = { file: toObjectPath(line), duration };
    if (loudness) {
      track.loudness = loudness;
    }
    tracks.push(track);
    duration = null;
    loudness = undefined;
  }
  return tracks;
}

function parseLoudness(value: string): Loudness | undefined {
  const [integrated, truePeak] = value.split(",").map(Number.parseFloat);
  const isValid = Number.isFinite(integrated) && Number.isFinite(truePeak);
  return isValid ? { integrated: integrated!, truePeak: truePeak! } : undefined;
}

export interface GainSettings {
  targetLoudnessLufs: number;
  maxTruePeakDbtp: number;
  defaultGainDb: number;
}

/**
 * Returns the gain in dB that brings a track to the target loudness, reduced
 * if needed so the true peak stays at or below the maximum. A track without a
 * measurement gets the default gain.
 */
export function trackGainDb(
  loudness: Loudness | undefined,
  settings: GainSettings,
): number {
  if (!loudness) {
    return settings.defaultGainDb;
  }
  const loudnessGain = settings.targetLoudnessLufs - loudness.integrated;
  const peakGain = settings.maxTruePeakDbtp - loudness.truePeak;
  return Math.min(loudnessGain, peakGain);
}

export interface TrackInfo {
  title: string;
  /** The game soundtrack the track is from, if the file name states it. */
  soundtrack?: string;
}

/**
 * Reads the title and soundtrack from a file name in the format
 * "<Soundtrack> - <Title>.opus", such as "Ace Combat 4 - Aquila.opus".
 * A file name without " - " is all title.
 * soundtrackNames maps the soundtrack in the file name to a display name.
 */
export function trackInfo(
  file: string,
  soundtrackNames: Record<string, string> = {},
): TrackInfo {
  const name = file
    .slice(file.lastIndexOf("/") + 1)
    .replace(/\.[^.]+$/, "")
    .trim();
  const separator = name.indexOf(" - ");
  if (separator < 0) {
    return { title: name };
  }
  const soundtrack = name.slice(0, separator).trim();
  return {
    title: name.slice(separator + 3).trim(),
    soundtrack: soundtrackNames[soundtrack] ?? soundtrack,
  };
}

export function toObjectPath(entry: string): string {
  let path = entry;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
    path = decodeURIComponent(new URL(path).pathname);
  }
  const isWindowsAbsolute = /^[a-z]:[\\/]/i.test(path);
  const isAbsolute =
    isWindowsAbsolute ||
    path.startsWith("/") ||
    path.startsWith("\\") ||
    entry !== path;
  path = path.replaceAll("\\", "/");
  if (isAbsolute) {
    return path.slice(path.lastIndexOf("/") + 1);
  }
  return path.replace(/^(\.\/)+/, "");
}
