import { describe, expect, test } from "bun:test";
import type { Category } from "../src/dj/category";
import type { Player } from "../src/dj/director";
import type { Track } from "../src/dj/playlist";
import { type Listener, Mixer, type TrackRotation } from "../src/dj/streams";

const HOLD_MS = 30_000;

function player(
  callsign: string,
  coalition: Player["coalition"],
  category: Category,
): Player {
  return {
    id: callsign,
    callsign,
    pilot: callsign,
    aircraft: "F-16C_50",
    coalition,
    airborne: category !== "briefing",
    category,
  };
}

/** Picks tracks named "<category>-<n>.opus", counting picks per category. */
function picker() {
  const picks: Record<string, number> = {};
  const pick = (category: Category): Track => {
    picks[category] = (picks[category] ?? 0) + 1;
    return { file: `${category}-${picks[category]}.opus`, duration: 1800 };
  };
  return { pick, picks };
}

const personal = (
  callsign: string,
  lastCoalition: Player["coalition"] | null = null,
): Listener => ({
  selection: { kind: "personal", callsign },
  lastCoalition,
  lastCategory: null,
});
const team = (coalition: Player["coalition"]): Listener => ({
  selection: { kind: "team", coalition },
  lastCoalition: null,
  lastCategory: null,
});

const categoryStream = (category: Category): Listener => ({
  selection: { kind: "category", category },
  lastCoalition: null,
  lastCategory: null,
});

describe("Mixer", () => {
  test("a Category stream plays its category without telemetry", () => {
    const mixer = new Mixer();
    const { pick } = picker();
    const [placement] = mixer.mix(
      [categoryStream("dogfight")],
      null,
      1000,
      HOLD_MS,
      pick,
    );
    expect(placement!.category).toBe("dogfight");
    expect(placement!.track?.file).toBe("dogfight-1.opus");
  });

  test("a Category stream ignores player categories", () => {
    const mixer = new Mixer();
    const { pick } = picker();
    const players = [player("viper 1", "neutral", "dogfight")];
    const [placement] = mixer.mix(
      [categoryStream("peace")],
      players,
      1000,
      HOLD_MS,
      pick,
    );
    expect(placement!.category).toBe("peace");
  });

  test("Team and Personal streams in the same coalition and category share a track", () => {
    const mixer = new Mixer();
    const { pick, picks } = picker();
    const players = [player("viper 1", "blue", "mission")];
    const [a, b] = mixer.mix(
      [personal("viper 1"), team("blue")],
      players,
      1000,
      HOLD_MS,
      pick,
    );
    expect(a!.category).toBe("mission");
    expect(b!.category).toBe("mission");
    expect(a!.track).toEqual(b!.track);
    expect(a!.track?.startTime).toBe(1000);
    expect(picks["mission"]).toBe(1);
  });

  test("each coalition has its own track", () => {
    const mixer = new Mixer();
    const { pick } = picker();
    const players = [
      player("viper 1", "blue", "mission"),
      player("flanker 1", "red", "mission"),
    ];
    const [blue, red] = mixer.mix(
      [personal("viper 1"), personal("flanker 1")],
      players,
      0,
      HOLD_MS,
      pick,
    );
    expect(blue!.track?.file).not.toBe(red!.track?.file);
  });

  test("a track keeps playing while in use and is cleared when unused", () => {
    const mixer = new Mixer();
    const { pick } = picker();
    let players = [player("viper 1", "blue", "mission")];
    const first = mixer.mix([personal("viper 1")], players, 0, HOLD_MS, pick);
    const again = mixer.mix(
      [personal("viper 1")],
      players,
      60_000,
      HOLD_MS,
      pick,
    );
    expect(again[0]!.track).toEqual(first[0]!.track);

    // Move to dogfight; mission is no longer in use and is cleared.
    players = [player("viper 1", "blue", "dogfight")];
    mixer.mix([personal("viper 1")], players, 61_000, HOLD_MS, pick);
    expect(mixer.tracks.blue?.mission).toBeUndefined();

    // Back to mission after the hold time: a new mission track starts.
    players = [player("viper 1", "blue", "mission")];
    mixer.mix([personal("viper 1")], players, 62_000, HOLD_MS, pick);
    const back = mixer.mix(
      [personal("viper 1")],
      players,
      62_000 + HOLD_MS,
      HOLD_MS,
      pick,
    );
    expect(back[0]!.category).toBe("mission");
    expect(back[0]!.track?.file).toBe("mission-2.opus");
    expect(back[0]!.track?.startTime).toBe(62_000 + HOLD_MS);
  });

  test("the hold time applies per stream", () => {
    const mixer = new Mixer();
    const { pick } = picker();
    mixer.mix(
      [personal("viper 1")],
      [player("viper 1", "blue", "dogfight")],
      0,
      HOLD_MS,
      pick,
    );
    // A new stream starts in its current category without a hold.
    const placements = mixer.mix(
      [personal("viper 1"), personal("viper 2")],
      [
        player("viper 1", "blue", "mission"),
        player("viper 2", "blue", "mission"),
      ],
      1000,
      HOLD_MS,
      pick,
    );
    expect(placements.map((p) => p.category)).toEqual(["dogfight", "mission"]);
  });

  test("a Personal stream reattaches when the player reconnects", () => {
    const mixer = new Mixer();
    const { pick } = picker();
    const listener = personal("viper 1", "blue");
    // The player is gone: Briefing in the last known coalition.
    let [p] = mixer.mix([listener], [], 0, 0, pick);
    expect(p).toMatchObject({ coalition: "blue", category: "briefing" });
    [p] = mixer.mix(
      [listener],
      [player("viper 1", "blue", "mission")],
      1000,
      0,
      pick,
    );
    expect(p).toMatchObject({ coalition: "blue", category: "mission" });
  });

  test("streams keep their category and track while telemetry is unavailable", () => {
    const mixer = new Mixer();
    const { pick } = picker();
    const listeners = [personal("viper 1", "blue"), team("blue")];
    const mission = [player("viper 1", "blue", "mission")];
    const before = mixer.mix(listeners, mission, 0, HOLD_MS, pick);
    const during = mixer.mix(listeners, null, 1000, 0, pick);
    expect(during).toEqual(before);
    const after = mixer.mix(listeners, mission, 10_000, HOLD_MS, pick);
    expect(after).toEqual(before);
  });

  test("without telemetry, a new stream starts in the listener's last category", () => {
    const mixer = new Mixer();
    const { pick } = picker();
    const listener: Listener = {
      ...personal("viper 1", "blue"),
      lastCategory: "mission",
    };
    const [p] = mixer.mix([listener], null, 0, HOLD_MS, pick);
    expect(p).toMatchObject({ coalition: "blue", category: "mission" });
  });

  test("an empty playlist has no track", () => {
    const mixer = new Mixer();
    const [p] = mixer.mix([team("blue")], [], 0, HOLD_MS, () => undefined);
    expect(p).toEqual({
      coalition: "blue",
      category: "briefing",
      track: null,
      rotated: false,
    });
  });

  describe("track rotation", () => {
    const MINUTE = 60_000;
    const rotation = (random: number): TrackRotation => ({
      windows: {
        mission: { minMs: 15 * MINUTE, maxMs: 20 * MINUTE },
        peace: { minMs: 7 * MINUTE, maxMs: 10 * MINUTE },
      },
      endLeadMs: 15_000,
      random: () => random,
    });
    const mission = [player("viper 1", "blue", "mission")];

    test("a mission track changes at a random time in the window", () => {
      const mixer = new Mixer();
      const { pick } = picker();
      const r = rotation(0.5);
      const listeners = [personal("viper 1")];
      const [first] = mixer.mix(listeners, mission, 0, HOLD_MS, pick, r);
      expect(first!.track?.changeTime).toBe(17.5 * MINUTE);

      const [before] = mixer.mix(
        listeners,
        mission,
        17.5 * MINUTE - 1,
        HOLD_MS,
        pick,
        r,
      );
      expect(before!.track?.file).toBe("mission-1.opus");
      expect(before!.rotated).toBe(false);

      // Both listeners on the track are told it rotated.
      const [after, teamAfter] = mixer.mix(
        [...listeners, team("blue")],
        mission,
        17.5 * MINUTE,
        HOLD_MS,
        pick,
        r,
      );
      expect(after!.track?.file).toBe("mission-2.opus");
      expect(after!.track?.startTime).toBe(17.5 * MINUTE);
      expect(after!.rotated).toBe(true);
      expect(teamAfter!.rotated).toBe(true);

      const [later] = mixer.mix(
        listeners,
        mission,
        18 * MINUTE,
        HOLD_MS,
        pick,
        r,
      );
      expect(later!.rotated).toBe(false);
    });

    test("the replacement excludes the current track", () => {
      const mixer = new Mixer();
      const excluded: (string | undefined)[] = [];
      const pick = (category: Category, exclude?: string): Track => {
        excluded.push(exclude);
        return { file: `${category}-${excluded.length}.opus`, duration: 1800 };
      };
      const r = rotation(0);
      mixer.mix([personal("viper 1")], mission, 0, HOLD_MS, pick, r);
      mixer.mix([personal("viper 1")], mission, 15 * MINUTE, HOLD_MS, pick, r);
      expect(excluded).toEqual([undefined, "mission-1.opus"]);
    });

    test("a playlist with one track keeps playing it", () => {
      const mixer = new Mixer();
      const pick = (): Track => ({ file: "only.opus", duration: 1800 });
      const r = rotation(0);
      mixer.mix([personal("viper 1")], mission, 0, HOLD_MS, pick, r);
      const [p] = mixer.mix(
        [personal("viper 1")],
        mission,
        16 * MINUTE,
        HOLD_MS,
        pick,
        r,
      );
      expect(p!.track?.startTime).toBe(0);
    });

    test("a peace track changes at a random time in its window", () => {
      const mixer = new Mixer();
      const { pick } = picker();
      const [p] = mixer.mix(
        [categoryStream("peace")],
        null,
        0,
        HOLD_MS,
        pick,
        rotation(0.5),
      );
      expect(p!.track?.changeTime).toBe(8.5 * MINUTE);
    });

    test("a track changes before it ends", () => {
      const mixer = new Mixer();
      const pick = (category: Category, exclude?: string): Track => ({
        file:
          exclude === undefined ? `${category}-1.opus` : `${category}-2.opus`,
        duration: 180,
      });
      const r = rotation(0);
      const listeners = [team("blue")];
      const [first] = mixer.mix(listeners, [], 0, HOLD_MS, pick, r);
      expect(first!.track?.changeTime).toBe(165_000);
      expect(mixer.nextChangeTime(0)).toBe(165_000);

      const [after] = mixer.mix(listeners, [], 165_000, HOLD_MS, pick, r);
      expect(after!.track?.file).toBe("briefing-2.opus");
      expect(after!.rotated).toBe(true);
    });

    test("a track that ends before its window changes at its end", () => {
      const mixer = new Mixer();
      const pick = (): Track => ({ file: "short.opus", duration: 300 });
      const [p] = mixer.mix(
        [personal("viper 1")],
        mission,
        0,
        HOLD_MS,
        pick,
        rotation(0),
      );
      expect(p!.track?.changeTime).toBe(285_000);
    });

    test("a track without a length in a category without a window does not change", () => {
      const mixer = new Mixer();
      const pick = (): Track => ({ file: "unknown.opus", duration: null });
      const r = rotation(0);
      mixer.mix([team("blue")], [], 0, HOLD_MS, pick, r);
      const [p] = mixer.mix([team("blue")], [], 60 * MINUTE, HOLD_MS, pick, r);
      expect(p!.track).toMatchObject({
        file: "unknown.opus",
        changeTime: null,
      });
      expect(mixer.nextChangeTime(60 * MINUTE)).toBeNull();
    });

    test("the next change time ignores past change times", () => {
      const mixer = new Mixer();
      const pick = (): Track => ({ file: "only.opus", duration: 180 });
      const r = rotation(0);
      mixer.mix([team("blue")], [], 0, HOLD_MS, pick, r);
      mixer.mix([team("blue")], [], 200_000, HOLD_MS, pick, r);
      expect(mixer.nextChangeTime(200_000)).toBeNull();
    });
  });

  test("reset clears tracks", () => {
    const mixer = new Mixer();
    mixer.mix([team("blue")], [], 0, HOLD_MS, picker().pick);
    mixer.reset();
    expect(mixer.tracks).toEqual({});
  });
});
