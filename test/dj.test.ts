import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS } from "../src/config";
import type { Category } from "../src/dj/category";
import { Director, type Player } from "../src/dj/director";
import { HeldCategory, teamCategory } from "../src/dj/streams";
import { aircraftDisplayName, aircraftRating } from "../src/dj/encyclopedia";
import { AcmiState } from "../src/tacview/acmi";

const overrides = DEFAULT_SETTINGS.ratingOverrides;
const weight = (name: string) => {
  const rating = aircraftRating(name, overrides);
  return rating === 0 ? 0 : DEFAULT_SETTINGS.threatWeightBase ** rating;
};
const total = (names: string[]) => names.reduce((sum, n) => sum + weight(n), 0);

describe("aircraft display name", () => {
  test.each([
    ["AH-64D_BLK_II", "AH-64D"],
    ["F-14B", "F-14B"],
    ["FA-18C_hornet", "FA-18C"],
    ["M-2000C", "Mirage 2000C"],
    ["Unknown-Plane", "Unknown-Plane"],
  ])("%s = %s", (name, expected) => {
    expect(aircraftDisplayName(name)).toBe(expected);
  });
});

describe("aircraft rating", () => {
  test.each([
    ["F-15C", 4],
    ["F-16A", 4],
    ["F-16C_50", 4],
    ["FA-18C_hornet", 4],
    ["F-14B", 4],
    ["MiG-29A", 3],
    ["MiG-29S", 3],
    ["J-11A", 3],
    ["Su-27", 3],
    ["M-2000C", 3],
    ["MiG-21Bis", 2],
    ["A-10C_2", 2],
    ["Su-25T", 2],
    ["F-4E-45MC", 2],
    ["F-5E-3", 2],
    ["Mirage-F1CE", 2],
    ["KC-135", 0],
    ["Mi-24P", 0],
  ])("%s = %d", (name, rating) => {
    expect(aircraftRating(name, overrides)).toBe(rating);
  });

  // The examples table in SPEC.md.
  test.each([
    [["F-15C"], ["MiG-29A", "MiG-29A"], false],
    [["F-15C"], ["MiG-29S", "MiG-29S", "MiG-29S"], true],
    [["F-15C"], ["MiG-21Bis", "MiG-21Bis", "MiG-21Bis", "MiG-21Bis"], false],
    [["F-16C_50"], ["F-16A"], false],
    [["F-16C_50"], ["F-16A", "F-16A"], true],
    [["F-14B", "F-14B"], ["J-11A", "J-11A", "J-11A", "J-11A"], false],
    [
      ["F-14B", "F-14B"],
      ["FA-18C_hornet", "FA-18C_hornet", "J-11A", "J-11A"],
      true,
    ],
    [["Su-27"], ["MiG-29A"], false],
    [["M-2000C"], ["F-16A"], true],
    [["Mirage-F1CE"], ["MiG-21Bis", "MiG-21Bis"], true],
    [["A-10C"], ["MiG-21Bis"], false],
    [["A-10C"], ["MiG-21Bis", "MiG-21Bis"], true],
    [["Su-25T"], ["MiG-29A"], true],
  ])("%p vs %p serious=%p", (friendly, hostile, serious) => {
    expect(total(hostile) > total(friendly)).toBe(serious);
  });
});

/** Builds telemetry with aircraft at positions given in nautical miles north of the reference point. */
class Scenario {
  state = new AcmiState();
  time = 0;
  private nextId = 1;

  constructor() {
    this.state.feedLine("0,ReferenceLongitude=40,ReferenceLatitude=40");
    this.state.feedLine("#0");
  }

  add(props: {
    name: string;
    pilot?: string;
    coalition: "Allies" | "Enemies" | "Neutrals";
    nm: number;
    type?: string;
    agl?: number;
  }): string {
    const id = (this.nextId++).toString(16);
    const pilot = props.pilot ? `,Pilot=${props.pilot}` : "";
    const type = props.type ?? "Air+FixedWing";
    const agl = props.agl ?? 5000;
    this.state.feedLine(
      `${id},T=0|${props.nm / 60}|5000,Type=${type},Name=${props.name}${pilot},Coalition=${props.coalition},AGL=${agl}`,
    );
    return id;
  }

  set(id: string, properties: string): void {
    this.state.feedLine(`${id},${properties}`);
  }

  move(id: string, nm: number): void {
    this.state.feedLine(`${id},T=|${nm / 60}|`);
  }

  advance(seconds: number): void {
    this.time += seconds;
    this.state.feedLine(`#${this.time}`);
  }
}

function categoryOf(players: Player[], callsign: string): Category | undefined {
  return players.find((p) => p.callsign === callsign)?.category;
}

describe("Director", () => {
  test("WVR hysteresis and serious fight", () => {
    const s = new Scenario();
    const player = s.add({
      name: "F-16C_50",
      pilot: "Wardog 14 | Jeff",
      coalition: "Enemies",
      nm: 0,
    });
    const bandit1 = s.add({ name: "F-16A", coalition: "Allies", nm: 8 });
    const bandit2 = s.add({ name: "F-16A", coalition: "Allies", nm: 8 });
    const director = new Director(DEFAULT_SETTINGS, () => 1);
    const players = () => director.evaluate(s.state, s.time * 1000);
    // Give everyone speed so they count as airborne.
    s.advance(1);
    s.move(player, 0.1);
    s.move(bandit1, 8.1);
    s.move(bandit2, 8.1);

    expect(categoryOf(players(), "wardog 1 4")).toBe("mission");
    s.move(bandit1, 6);
    s.move(bandit2, 6);
    expect(categoryOf(players(), "wardog 1 4")).toBe("dogfight");
    // Between 7 and 9 nmi the pair stays in WVR.
    s.move(bandit1, 8.5);
    s.move(bandit2, 8.5);
    expect(categoryOf(players(), "wardog 1 4")).toBe("dogfight");
    s.move(bandit2, 9.5);
    expect(categoryOf(players(), "wardog 1 4")).toBe("mission");
  });

  test("hostile helicopters are excluded", () => {
    const s = new Scenario();
    s.add({
      name: "A-10C",
      pilot: "Hawg 1 | Jeff",
      coalition: "Enemies",
      nm: 0,
    });
    s.add({
      name: "Ka-50",
      coalition: "Allies",
      nm: 1,
      type: "Air+Rotorcraft",
    });
    s.add({
      name: "Ka-50",
      coalition: "Allies",
      nm: 1,
      type: "Air+Rotorcraft",
    });
    const director = new Director(DEFAULT_SETTINGS);
    expect(categoryOf(director.evaluate(s.state, 0), "hawg 1")).toBe("mission");
  });

  test("parked players are in briefing", () => {
    const s = new Scenario();
    s.state.feedLine(
      "1,T=0|0|10,Type=Air+FixedWing,Name=F-16C_50,Pilot=Viper 1 | Jeff,Coalition=Enemies,AGL=2",
    );
    const director = new Director(DEFAULT_SETTINGS);
    const [player] = director.evaluate(s.state, 0);
    expect(player?.category).toBe("briefing");
    expect(player?.airborne).toBe(false);
  });

  test("egress plays peace after the window when the roll succeeds", () => {
    const run = (roll: number) => {
      const s = new Scenario();
      const player = s.add({
        name: "F-16C_50",
        pilot: "Viper 1 | Jeff",
        coalition: "Enemies",
        nm: 0,
      });
      s.add({
        name: "SA-10",
        coalition: "Allies",
        nm: -60,
        type: "Ground+AntiAircraft",
      });
      const director = new Director(DEFAULT_SETTINGS, () => roll);
      const results: Category[] = [];
      for (let t = 1; t <= 200; t++) {
        s.advance(1);
        s.move(player, t * 0.1);
        results.push(
          categoryOf(director.evaluate(s.state, t * 1000), "viper 1")!,
        );
      }
      return results;
    };
    const lucky = run(0);
    expect(lucky[100]).toBe("mission");
    expect(lucky[199]).toBe("peace");
    expect(run(0.99)[199]).toBe("mission");
  });

  test("closing on a hostile resets egress", () => {
    const s = new Scenario();
    const player = s.add({
      name: "F-16C_50",
      pilot: "Viper 1 | Jeff",
      coalition: "Enemies",
      nm: 0,
    });
    s.add({
      name: "SA-10",
      coalition: "Allies",
      nm: -60,
      type: "Ground+AntiAircraft",
    });
    const director = new Director(DEFAULT_SETTINGS, () => 0);
    let position = 0;
    const results: Category[] = [];
    for (let t = 1; t <= 300; t++) {
      s.advance(1);
      // Fly away, then turn back toward the SAM at t=250.
      position += t < 250 ? 0.1 : -0.1;
      s.move(player, position);
      results.push(
        categoryOf(director.evaluate(s.state, t * 1000), "viper 1")!,
      );
    }
    expect(results[240]).toBe("peace");
    expect(results[299]).toBe("mission");
  });

  /** A player at 0 nmi and two hostile F-16As at 5 nmi, plus extra aircraft. */
  function fight(extra: (s: Scenario) => void): Category | undefined {
    const s = new Scenario();
    s.add({
      name: "F-16C_50",
      pilot: "Viper 1 | Jeff",
      coalition: "Enemies",
      nm: 0,
    });
    s.add({ name: "F-16A", coalition: "Allies", nm: 5 });
    s.add({ name: "F-16A", coalition: "Allies", nm: 5 });
    extra(s);
    return categoryOf(
      new Director(DEFAULT_SETTINGS).evaluate(s.state, 0),
      "viper 1",
    );
  }

  test("friendly aircraft in WVR count toward the friendly weight", () => {
    expect(fight(() => {})).toBe("dogfight");
    expect(
      fight((s) => s.add({ name: "F-16C_50", coalition: "Enemies", nm: 1 })),
    ).toBe("mission");
    // Outside WVR, the wingman does not count.
    expect(
      fight((s) => s.add({ name: "F-16C_50", coalition: "Enemies", nm: 20 })),
    ).toBe("dogfight");
  });

  test("neutral aircraft are ignored", () => {
    const s = new Scenario();
    s.add({
      name: "F-16C_50",
      pilot: "Viper 1 | Jeff",
      coalition: "Enemies",
      nm: 0,
    });
    s.add({ name: "F-16A", coalition: "Neutrals", nm: 1 });
    s.add({ name: "F-16A", coalition: "Neutrals", nm: 1 });
    const players = new Director(DEFAULT_SETTINGS).evaluate(s.state, 0);
    expect(categoryOf(players, "viper 1")).toBe("mission");
  });

  test("aircraft 10 m or less above the ground are excluded from WVR", () => {
    const s = new Scenario();
    s.add({
      name: "F-16C_50",
      pilot: "Viper 1 | Jeff",
      coalition: "Enemies",
      nm: 0,
    });
    s.add({ name: "F-16A", coalition: "Allies", nm: 1, agl: 5 });
    s.add({ name: "F-16A", coalition: "Allies", nm: 1, agl: 5 });
    const players = new Director(DEFAULT_SETTINGS).evaluate(s.state, 0);
    expect(categoryOf(players, "viper 1")).toBe("mission");
  });

  test("a hostile aircraft within 100 nmi blocks egress", () => {
    const s = new Scenario();
    const player = s.add({
      name: "F-16C_50",
      pilot: "Viper 1 | Jeff",
      coalition: "Enemies",
      nm: 0,
    });
    // The player flies from 80 to 100 nmi away from this aircraft.
    s.add({ name: "MiG-29A", coalition: "Allies", nm: -80 });
    const director = new Director(DEFAULT_SETTINGS, () => 0);
    let category: Category | undefined;
    for (let t = 1; t <= 199; t++) {
      s.advance(1);
      s.move(player, t * 0.1);
      category = categoryOf(director.evaluate(s.state, t * 1000), "viper 1");
    }
    expect(category).toBe("mission");
  });

  describe("sorties", () => {
    /** A player egressing from a SAM 60 nmi south, with a counting random source that always succeeds. */
    function sortie() {
      const s = new Scenario();
      const id = s.add({
        name: "F-16C_50",
        pilot: "Viper 1 | Jeff",
        coalition: "Enemies",
        nm: 0,
      });
      s.add({
        name: "SA-10",
        coalition: "Allies",
        nm: -60,
        type: "Ground+AntiAircraft",
      });
      let rolls = 0;
      const director = new Director(DEFAULT_SETTINGS, () => {
        rolls++;
        return 0;
      });
      let position = 0;
      let category: Category | undefined;
      /** Flies at 360 knots for some seconds, north if direction is 1 or south if -1. */
      const fly = (
        seconds: number,
        direction: 1 | -1,
        callsign = "viper 1",
      ) => {
        for (let i = 0; i < seconds; i++) {
          s.advance(1);
          position += 0.1 * direction;
          s.move(id, position);
          category = categoryOf(
            director.evaluate(s.state, s.time * 1000),
            callsign,
          );
        }
        return category;
      };
      const land = () => {
        s.set(id, "AGL=2");
        s.advance(5);
        s.state.settleStationaryObjects();
        category = categoryOf(
          director.evaluate(s.state, s.time * 1000),
          "viper 1",
        );
        s.set(id, "AGL=5000");
        return category;
      };
      return { s, id, fly, land, rolls: () => rolls };
    }

    test("one Peace roll applies to every egress in a sortie", () => {
      const { fly, rolls } = sortie();
      expect(fly(200, 1)).toBe("peace");
      expect(rolls()).toBe(1);
      // Turn toward the SAM, then egress again.
      expect(fly(10, -1)).toBe("mission");
      expect(fly(200, 1)).toBe("peace");
      expect(rolls()).toBe(1);
    });

    test("landing ends the sortie, so the next sortie rolls again", () => {
      const { fly, land, rolls } = sortie();
      fly(200, 1);
      expect(land()).toBe("briefing");
      expect(fly(200, 1)).toBe("peace");
      expect(rolls()).toBe(2);
    });

    describe("helicopters", () => {
      function helicopter() {
        const s = new Scenario();
        const id = s.add({
          name: "UH-1H",
          pilot: "Dustoff 1 | Jeff",
          coalition: "Enemies",
          nm: 0,
          type: "Air+Rotorcraft",
          agl: 2,
        });
        const director = new Director(DEFAULT_SETTINGS);
        let position = 0;
        const evaluate = () =>
          director.evaluate(s.state, s.time * 1000).find((p) => p.id === id);
        /** Flies at 72 knots and some height for some seconds. */
        const fly = (seconds: number, agl: number) => {
          s.set(id, `AGL=${agl}`);
          let player: Player | undefined;
          for (let i = 0; i < seconds; i++) {
            s.advance(1);
            position += 0.02;
            s.move(id, position);
            player = evaluate();
          }
          return player;
        };
        /** Stays still at some height for some seconds. */
        const stop = (seconds: number, agl = 2) => {
          s.set(id, `AGL=${agl}`);
          let player: Player | undefined;
          for (let i = 0; i < seconds; i++) {
            s.advance(1);
            s.state.settleStationaryObjects();
            player = evaluate();
          }
          return player;
        };
        return { evaluate, fly, stop };
      }

      test("a helicopter that has not taken off is in briefing", () => {
        const { evaluate } = helicopter();
        expect(evaluate()).toMatchObject({
          category: "briefing",
          airborne: false,
        });
      });

      test("flight below 10 m AGL is airborne", () => {
        const { fly } = helicopter();
        expect(fly(10, 5)).toMatchObject({
          category: "mission",
          airborne: true,
        });
      });

      test("a short stop continues the sortie", () => {
        const { fly, stop } = helicopter();
        fly(10, 30);
        const landingSeconds = DEFAULT_SETTINGS.helicopterLandingSeconds;
        expect(stop(landingSeconds - 10)).toMatchObject({
          category: "mission",
          airborne: true,
        });
        expect(fly(10, 30)?.category).toBe("mission");
      });

      test("a long hover continues the sortie", () => {
        const { fly, stop } = helicopter();
        fly(10, 30);
        const landingSeconds = DEFAULT_SETTINGS.helicopterLandingSeconds;
        expect(stop(landingSeconds + 10, 5)).toMatchObject({
          category: "mission",
          airborne: true,
        });
      });

      test("a long stop ends the sortie", () => {
        const { fly, stop } = helicopter();
        fly(10, 30);
        const landingSeconds = DEFAULT_SETTINGS.helicopterLandingSeconds;
        expect(stop(landingSeconds + 10)).toMatchObject({
          category: "briefing",
          airborne: false,
        });
        expect(fly(10, 30)?.category).toBe("mission");
      });
    });

    test("a new pilot in the same aircraft starts a new state", () => {
      const { s, id, fly, rolls } = sortie();
      expect(fly(200, 1)).toBe("peace");
      s.set(id, "Pilot=Eagle 2 | Bob");
      // The new pilot's egress window starts over, then the new pilot rolls.
      expect(fly(10, 1, "eagle 2")).toBe("mission");
      expect(fly(200, 1, "eagle 2")).toBe("peace");
      expect(rolls()).toBe(2);
    });
  });
});

describe("teamCategory", () => {
  const p = (category: Category, airborne = true): Player => ({
    id: Math.random().toString(),
    callsign: "x",
    pilot: "x",
    aircraft: "x",
    coalition: "blue",
    airborne,
    category,
  });

  test("rules", () => {
    expect(teamCategory([p("briefing", false)], "blue")).toBe("briefing");
    expect(
      teamCategory([p("mission"), p("mission"), p("dogfight")], "blue"),
    ).toBe("dogfight");
    expect(teamCategory([p("peace"), p("peace"), p("mission")], "blue")).toBe(
      "peace",
    );
    expect(teamCategory([p("peace"), p("mission")], "blue")).toBe("mission");
    expect(
      teamCategory(
        [p("peace"), p("briefing", false), p("briefing", false)],
        "blue",
      ),
    ).toBe("peace");
    expect(teamCategory([p("mission")], "red")).toBe("briefing");
  });
});

describe("HeldCategory", () => {
  test("raises immediately and lowers after the hold time", () => {
    const held = new HeldCategory("mission");
    expect(held.update("dogfight", 0, 30_000)).toBe(true);
    expect(held.update("mission", 1_000, 30_000)).toBe(false);
    expect(held.update("dogfight", 10_000, 30_000)).toBe(false);
    expect(held.update("mission", 20_000, 30_000)).toBe(false);
    expect(held.update("mission", 49_999, 30_000)).toBe(false);
    expect(held.update("mission", 50_000, 30_000)).toBe(true);
    expect(held.current).toBe("mission");
  });
});
