export interface Track {
  /** Object key in the R2 bucket. */
  file: string;
  /** Length in seconds, from #EXTINF, if present. */
  duration?: number | undefined;
}

/**
 * Parses an .m3u8 playlist. Absolute paths and URLs are reduced to their file name,
 * because playlists exported from a music player contain local paths.
 * Relative paths are kept as-is.
 */
export function parsePlaylist(text: string): Track[] {
  const tracks: Track[] = [];
  let duration: number | undefined;
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") {
      continue;
    }
    if (line.startsWith("#EXTINF:")) {
      const seconds = Number.parseFloat(line.slice("#EXTINF:".length));
      duration = Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
      continue;
    }
    if (line.startsWith("#")) {
      continue;
    }
    tracks.push({ file: toObjectPath(line), duration });
    duration = undefined;
  }
  return tracks;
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

function toObjectPath(entry: string): string {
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
