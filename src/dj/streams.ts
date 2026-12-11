// Stream categories and track assignment.

import type { Selection } from "../protocol";
import type { Coalition } from "../tacview/acmi";
import { CATEGORIES, type Category, intensity } from "./category";
import type { Player } from "./director";
import type { Loudness, Track } from "./playlist";

/** Computes a coalition's Team stream category from its players' categories. */
export function teamCategory(
  players: Player[],
  coalition: Coalition,
): Category {
  const airborne = players.filter(
    (p) => p.coalition === coalition && p.airborne,
  );
  if (airborne.length === 0) {
    return "briefing";
  }
  if (airborne.some((p) => p.category === "dogfight")) {
    return "dogfight";
  }
  const counts = new Map<Category, number>();
  for (const p of airborne) {
    counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
  }
  let best: Category = "briefing";
  let bestCount = 0;
  // Iterate from highest to lowest intensity so ties go to the more intense category.
  for (const c of [...CATEGORIES].reverse()) {
    const count = counts.get(c) ?? 0;
    if (count > bestCount) {
      best = c;
      bestCount = count;
    }
  }
  return best;
}

/** Delays changes to lower-intensity categories until they have held for the hold time. */
export class HeldCategory {
  current: Category;
  private candidate: Category | undefined;
  private candidateSince = 0;

  constructor(initial: Category = "briefing") {
    this.current = initial;
  }

  /** Returns true if the current category changed. */
  update(desired: Category, now: number, holdMs: number): boolean {
    if (desired === this.current) {
      this.candidate = undefined;
      return false;
    }
    if (intensity(desired) > intensity(this.current)) {
      this.current = desired;
      this.candidate = undefined;
      return true;
    }
    if (this.candidate !== desired) {
      this.candidate = desired;
      this.candidateSince = now;
    }
    if (now - this.candidateSince >= holdMs) {
      this.current = desired;
      this.candidate = undefined;
      return true;
    }
    return false;
  }
}

/** The track a coalition is playing in a category. */
export interface CurrentTrack {
  file: string;
  /** Server time in milliseconds when position 0 of the track played. */
  startTime: number;
  /** Length in seconds, or null if the playlist does not state it. */
  duration: number | null;
  /** Measured loudness, if the playlist states it. */
  loudness?: Loudness;
  /** Server time in milliseconds when the track is replaced, or null if it is never replaced. */
  changeTime: number | null;
}

/** Each coalition's current track per category. */
export type TrackTable = Partial<
  Record<Coalition, Partial<Record<Category, CurrentTrack>>>
>;

export interface Listener {
  selection: Selection;
  /** Coalition of the selected player when last seen, or null if never seen. */
  lastCoalition: Coalition | null;
  /** Category of the last track sent to the listener, or null if none was sent. */
  lastCategory: Category | null;
}

export interface Placement {
  coalition: Coalition;
  category: Category;
  /** Null if the category's playlist is empty. */
  track: CurrentTrack | null;
  /** True if this call replaced the track because of rotation. */
  rotated: boolean;
}

/** Category streams play the tracks in this coalition's track table. */
const CATEGORY_STREAM_COALITION: Coalition = "neutral";

interface StreamTarget {
  key: string;
  coalition: Coalition;
  desired: Category;
}

/**
 * Finds a listener's stream, its coalition, and its category before the hold time.
 * If players is null, telemetry is unavailable, and the stream keeps its category:
 * the held category, or else the listener's last category.
 */
function resolveStream(
  listener: Listener,
  players: Player[] | null,
  holds: Map<string, HeldCategory>,
): StreamTarget {
  const selection = listener.selection;
  if (selection.kind === "category") {
    // Category streams play one category regardless of telemetry.
    return {
      key: `category:${selection.category}`,
      coalition: CATEGORY_STREAM_COALITION,
      desired: selection.category,
    };
  }
  const key =
    selection.kind === "team"
      ? `team:${selection.coalition}`
      : `personal:${selection.callsign}`;
  if (players === null) {
    const coalition =
      selection.kind === "team"
        ? selection.coalition
        : (listener.lastCoalition ?? "neutral");
    const desired =
      holds.get(key)?.current ?? listener.lastCategory ?? "briefing";
    return { key, coalition, desired };
  }
  if (selection.kind === "team") {
    return {
      key,
      coalition: selection.coalition,
      desired: teamCategory(players, selection.coalition),
    };
  }
  // A Personal stream reattaches to a player who reconnects with the same callsign.
  const player = players.find((p) => p.callsign === selection.callsign);
  return {
    key,
    coalition: player?.coalition ?? listener.lastCoalition ?? "neutral",
    desired: player?.category ?? "briefing",
  };
}

/** A track is replaced at a random time between minMs and maxMs after it starts. */
export interface RotationWindow {
  minMs: number;
  maxMs: number;
}

/**
 * When to replace a track. A track with a known length is replaced endLeadMs
 * before it ends, so the crossfade finishes as the track ends. A track in a
 * category with a window is also replaced at a random time in the window,
 * if that time is earlier.
 */
export interface TrackRotation {
  windows: Partial<Record<Category, RotationWindow>>;
  endLeadMs: number;
  /** Returns a number in [0, 1). */
  random: () => number;
}

/** Returns when a track that starts at startTime is replaced, or null if it is never replaced. */
function changeTimeOf(
  rotation: TrackRotation,
  category: Category,
  startTime: number,
  durationSeconds: number | null,
  random: number,
): number | null {
  const times: number[] = [];
  const window = rotation.windows[category];
  if (window) {
    const windowMs = window.maxMs - window.minMs;
    times.push(startTime + window.minMs + random * windowMs);
  }
  if (durationSeconds) {
    const lengthMs = durationSeconds * 1000;
    // A track shorter than the lead time plays to its end.
    const leadMs = rotation.endLeadMs < lengthMs ? rotation.endLeadMs : 0;
    times.push(startTime + lengthMs - leadMs);
  }
  return times.length > 0 ? Math.min(...times) : null;
}

/** Applies hold times to each stream and assigns each coalition one track per category. */
export class Mixer {
  tracks: TrackTable;
  private holds = new Map<string, HeldCategory>();

  constructor(tracks: TrackTable = {}) {
    this.tracks = tracks;
  }

  reset(): void {
    this.holds.clear();
    this.tracks = {};
  }

  /**
   * Returns the earliest change time after now of the current tracks, or null if
   * none. Change times before now are ignored: a track from a playlist with one
   * track keeps playing after its change time.
   */
  nextChangeTime(now: number): number | null {
    let earliest: number | null = null;
    for (const coalitionTracks of Object.values(this.tracks)) {
      for (const track of Object.values(coalitionTracks)) {
        const changeTime = track.changeTime;
        const isFuture = changeTime !== null && changeTime > now;
        const isEarlier =
          isFuture && (earliest === null || changeTime < earliest);
        if (isEarlier) {
          earliest = track.changeTime;
        }
      }
    }
    return earliest;
  }

  /**
   * Places each listener in a coalition, category, and track.
   * If players is null, telemetry is unavailable, and each stream keeps its category.
   * pickTrack selects a random track for a category that has no current track.
   * When rotation is set, a track is replaced at its change time by a track from
   * pickTrack, which receives the old track's file to exclude.
   * Tracks that no listener uses are cleared.
   */
  mix(
    listeners: Listener[],
    players: Player[] | null,
    now: number,
    holdMs: number,
    pickTrack: (category: Category, exclude?: string) => Track | undefined,
    rotation?: TrackRotation,
  ): Placement[] {
    const targets = listeners.map((l) => resolveStream(l, players, this.holds));

    const desiredByStream = new Map(targets.map((t) => [t.key, t.desired]));
    for (const [key, desired] of desiredByStream) {
      const held = this.holds.get(key);
      if (held) {
        held.update(desired, now, holdMs);
      } else {
        this.holds.set(key, new HeldCategory(desired));
      }
    }
    for (const key of this.holds.keys()) {
      if (!desiredByStream.has(key)) {
        this.holds.delete(key);
      }
    }

    const start = (category: Category, picked: Track): CurrentTrack => {
      const changeTime = rotation
        ? changeTimeOf(
            rotation,
            category,
            now,
            picked.duration,
            rotation.random(),
          )
        : null;
      return {
        file: picked.file,
        startTime: now,
        duration: picked.duration,
        ...(picked.loudness ? { loudness: picked.loudness } : {}),
        changeTime,
      };
    };

    // Keys of "<coalition>:<category>" whose tracks this call replaced by rotation.
    const rotatedKeys = new Set<string>();
    const placements = targets.map((t): Placement => {
      const category = this.holds.get(t.key)!.current;
      const trackKey = `${t.coalition}:${category}`;
      const coalitionTracks = (this.tracks[t.coalition] ??= {});
      const existing = coalitionTracks[category];
      if (!existing) {
        const picked = pickTrack(category);
        if (picked) {
          coalitionTracks[category] = start(category, picked);
        }
      } else if (rotation) {
        // Tracks saved before their category rotated have no change time.
        const changeTime =
          existing.changeTime ??
          changeTimeOf(
            rotation,
            category,
            existing.startTime,
            existing.duration,
            0,
          );
        const isDue = changeTime !== null && now >= changeTime;
        if (isDue) {
          const picked = pickTrack(category, existing.file);
          // A playlist with one track keeps playing that track.
          const isDifferentTrack = picked && picked.file !== existing.file;
          if (isDifferentTrack) {
            coalitionTracks[category] = start(category, picked);
            rotatedKeys.add(trackKey);
          }
        }
      }
      return {
        coalition: t.coalition,
        category,
        track: coalitionTracks[category] ?? null,
        rotated: rotatedKeys.has(trackKey),
      };
    });

    const inUse = new Set(
      placements.map((p) => `${p.coalition}:${p.category}`),
    );
    for (const coalition of Object.keys(this.tracks) as Coalition[]) {
      const coalitionTracks = this.tracks[coalition]!;
      for (const category of Object.keys(coalitionTracks) as Category[]) {
        if (!inUse.has(`${coalition}:${category}`)) {
          delete coalitionTracks[category];
        }
      }
    }
    return placements;
  }
}
