export interface Track {
  /** Object key relative to the audio/ prefix in the R2 bucket. */
  file: string;
  /** Length in seconds, from #EXTINF, if present. */
  duration?: number;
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
