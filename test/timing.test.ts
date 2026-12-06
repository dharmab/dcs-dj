import { describe, expect, test } from "bun:test";
import {
  crossfadeSeconds,
  loopDistance,
  trackPosition,
} from "../client/timing";

const settings = {
  briefingToMissionSeconds: 8,
  upSeconds: 2,
  downSeconds: 8,
  rotationSeconds: 15,
};

describe("crossfadeSeconds", () => {
  test.each([
    [undefined, "briefing", 2],
    ["briefing", "mission", 8],
    ["briefing", "dogfight", 2],
    ["mission", "dogfight", 2],
    ["peace", "mission", 2],
    ["dogfight", "mission", 8],
    ["mission", "peace", 8],
    ["mission", "briefing", 8],
    ["mission", "mission", 2],
  ] as const)("%p to %p is %d s", (from, to, seconds) => {
    expect(crossfadeSeconds(from, to, false, settings)).toBe(seconds);
  });

  test("a rotation uses the rotation crossfade", () => {
    expect(crossfadeSeconds("mission", "mission", true, settings)).toBe(15);
  });

  test("the first track ignores rotation", () => {
    expect(crossfadeSeconds(undefined, "mission", true, settings)).toBe(2);
  });
});

describe("trackPosition", () => {
  test("wraps at the track length", () => {
    expect(trackPosition(0, 90_000, 1800)).toBe(90);
    expect(trackPosition(0, 1_890_000, 1800)).toBe(90);
  });

  test("a start time in the future wraps backward", () => {
    expect(trackPosition(10_000, 0, 1800)).toBe(1790);
  });
});

describe("loopDistance", () => {
  test("measures across the loop point", () => {
    expect(loopDistance(1799, 1, 1800)).toBe(2);
    expect(loopDistance(100, 103, 1800)).toBe(3);
  });
});
