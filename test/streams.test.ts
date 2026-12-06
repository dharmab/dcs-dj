import { describe, expect, test } from "bun:test";
import type { Category } from "../src/dj/category";
import type { Player } from "../src/dj/director";
import type { Track } from "../src/dj/playlist";
import { type Listener, Mixer } from "../src/dj/streams";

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
  lastCoalition: Player["coalition"] = "neutral",
): Listener => ({
  selection: { kind: "personal", callsign },
  lastCoalition,
});
const team = (coalition: Player["coalition"]): Listener => ({
  selection: { kind: "team", coalition },
  lastCoalition: "neutral",
});

describe("Mixer", () => {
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

  test("an empty playlist has no track", () => {
    const mixer = new Mixer();
    const [p] = mixer.mix([team("blue")], [], 0, HOLD_MS, () => undefined);
    expect(p).toEqual({
      coalition: "blue",
      category: "briefing",
      track: null,
    });
  });

  test("reset clears tracks", () => {
    const mixer = new Mixer();
    mixer.mix([team("blue")], [], 0, HOLD_MS, picker().pick);
    mixer.reset();
    expect(mixer.tracks).toEqual({});
  });
});
