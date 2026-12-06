// Stream categories and track assignment.

import type { Selection } from "../protocol";
import type { Coalition } from "../tacview/acmi";
import { CATEGORIES, type Category, intensity } from "./category";
import type { Player } from "./director";
import type { Track } from "./playlist";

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
}

/** Each coalition's current track per category. */
export type TrackTable = Partial<
  Record<Coalition, Partial<Record<Category, CurrentTrack>>>
>;

export interface Listener {
  selection: Selection;
  /** Coalition of the selected player when last seen, or null if never seen. */
  lastCoalition: Coalition | null;
}

export interface Placement {
  coalition: Coalition;
  category: Category;
  /** Null if the category's playlist is empty. */
  track: CurrentTrack | null;
}

interface StreamTarget {
  key: string;
  coalition: Coalition;
  desired: Category;
}

/** Finds a listener's stream, its coalition, and its category before the hold time. */
function resolveStream(listener: Listener, players: Player[]): StreamTarget {
  const selection = listener.selection;
  if (selection.kind === "team") {
    return {
      key: `team:${selection.coalition}`,
      coalition: selection.coalition,
      desired: teamCategory(players, selection.coalition),
    };
  }
  // A Personal stream reattaches to a player who reconnects with the same callsign.
  const player = players.find((p) => p.callsign === selection.callsign);
  return {
    key: `personal:${selection.callsign}`,
    coalition: player?.coalition ?? listener.lastCoalition ?? "neutral",
    desired: player?.category ?? "briefing",
  };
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
   * Places each listener in a coalition, category, and track.
   * pickTrack selects a random track for a category that has no current track.
   * Tracks that no listener uses are cleared.
   */
  mix(
    listeners: Listener[],
    players: Player[],
    now: number,
    holdMs: number,
    pickTrack: (category: Category) => Track | undefined,
  ): Placement[] {
    const targets = listeners.map((l) => resolveStream(l, players));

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

    const placements = targets.map((t): Placement => {
      const category = this.holds.get(t.key)!.current;
      const coalitionTracks = (this.tracks[t.coalition] ??= {});
      if (!coalitionTracks[category]) {
        const picked = pickTrack(category);
        if (picked) {
          coalitionTracks[category] = {
            file: picked.file,
            startTime: now,
            duration: picked.duration,
          };
        }
      }
      return {
        coalition: t.coalition,
        category,
        track: coalitionTracks[category] ?? null,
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
