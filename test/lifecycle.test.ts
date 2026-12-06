import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS } from "../src/config";
import {
  IDLE,
  type LifecycleState,
  RECONNECT_MS,
  WATCHDOG_MS,
  connectionStatus,
  nextWakeTime,
  onListenerJoined,
  onListenerLeft,
  onResume,
  shouldBeConnected,
  step,
} from "../src/lifecycle";

const settings = DEFAULT_SETTINGS;
const MINUTE = 60_000;

/** Steps the lifecycle once per second from start (exclusive) to end (inclusive). */
function run(
  s: LifecycleState,
  start: number,
  end: number,
  observe: (now: number) => { listeners: number; players: number },
): LifecycleState {
  for (let now = start + 1000; now <= end; now += 1000) {
    s = step(s, { now, ...observe(now) }, settings);
  }
  return s;
}

describe("lifecycle", () => {
  test("the first listener opens the connection", () => {
    const s = onListenerJoined(IDLE, 0);
    expect(s.mode).toBe("active");
    expect(shouldBeConnected(s)).toBe(true);
  });

  test("players present keep the connection open", () => {
    const s = run(onListenerJoined(IDLE, 0), 0, 60 * MINUTE, () => ({
      listeners: 1,
      players: 3,
    }));
    expect(s.mode).toBe("active");
  });

  test("no players for 5 minutes closes the connection and polls every 2 minutes", () => {
    let s = onListenerJoined(IDLE, 0);
    const empty = () => ({ listeners: 1, players: 0 });
    s = run(s, 0, 5 * MINUTE - 1000, empty);
    expect(s.mode).toBe("active");
    s = run(s, 5 * MINUTE - 1000, 5 * MINUTE, empty);
    expect(s.mode).toBe("polling");
    expect(shouldBeConnected(s)).toBe(false);
    expect(s).toMatchObject({
      probe: { kind: "waiting", nextPollAt: 7 * MINUTE },
    });

    // The poll opens the connection for the probe time, then closes it.
    s = run(s, 5 * MINUTE, 7 * MINUTE, empty);
    expect(shouldBeConnected(s)).toBe(true);
    s = run(
      s,
      7 * MINUTE,
      7 * MINUTE + settings.pollProbeSeconds * 1000,
      empty,
    );
    expect(shouldBeConnected(s)).toBe(false);
    expect(s).toMatchObject({
      probe: { kind: "waiting", nextPollAt: 9 * MINUTE },
    });
  });

  const probing: LifecycleState = {
    mode: "polling",
    pollingSince: 0,
    probe: { kind: "probing", startedAt: 2 * MINUTE },
    lastListenerLeftAt: null,
  };

  test("a player appearing during a poll returns to active", () => {
    const s = step(
      probing,
      { now: 2 * MINUTE + 5000, listeners: 1, players: 1 },
      settings,
    );
    expect(s).toEqual({
      mode: "active",
      noPlayersSince: null,
      lastListenerLeftAt: null,
    });
    expect(shouldBeConnected(s)).toBe(true);
  });

  test("a due poll starts a probe", () => {
    const waiting: LifecycleState = {
      mode: "polling",
      pollingSince: 0,
      probe: { kind: "waiting", nextPollAt: 2 * MINUTE },
      lastListenerLeftAt: null,
    };
    const observation = { listeners: 1, players: 0 };
    expect(
      step(waiting, { now: 2 * MINUTE - 1000, ...observation }, settings),
    ).toEqual(waiting);
    expect(
      step(waiting, { now: 2 * MINUTE, ...observation }, settings),
    ).toEqual({
      ...waiting,
      probe: { kind: "probing", startedAt: 2 * MINUTE },
    });
  });

  test("the alarm fires at the end of a probe and at the next poll", () => {
    expect(nextWakeTime(probing, settings, 2 * MINUTE, true)).toBe(
      Math.min(
        2 * MINUTE + WATCHDOG_MS,
        2 * MINUTE + settings.pollProbeSeconds * 1000,
      ),
    );
    const waiting: LifecycleState = {
      ...probing,
      probe: { kind: "waiting", nextPollAt: 4 * MINUTE },
    };
    expect(nextWakeTime(waiting, settings, 2 * MINUTE, false)).toBe(4 * MINUTE);
  });

  test("no players for 30 minutes of polling stops", () => {
    let s = onListenerJoined(IDLE, 0);
    s = run(s, 0, 40 * MINUTE, () => ({ listeners: 1, players: 0 }));
    expect(s.mode).toBe("stopped");
    expect(shouldBeConnected(s)).toBe(false);
    expect(nextWakeTime(s, settings, 40 * MINUTE, false)).toBeUndefined();
    expect(connectionStatus(s, false, false)).toBe("stopped");
  });

  test("resume restarts the cycle", () => {
    const stopped: LifecycleState = {
      mode: "stopped",
      lastListenerLeftAt: null,
    };
    const s = onResume(stopped, 100);
    expect(s).toEqual({
      mode: "active",
      noPlayersSince: 100,
      lastListenerLeftAt: null,
    });
    expect(onResume(s, 200)).toBe(s);
  });

  test("the last listener leaving closes the connection after 1 minute", () => {
    let s = onListenerJoined(IDLE, 0);
    s = onListenerLeft(s, 10_000, 0);
    expect(s).toMatchObject({ lastListenerLeftAt: 10_000 });
    expect(nextWakeTime(s, settings, 10_000, true)).toBe(10_000 + WATCHDOG_MS);
    const noListeners = () => ({ listeners: 0, players: 2 });
    s = run(s, 10_000, 10_000 + MINUTE - 1000, noListeners);
    expect(s.mode).toBe("active");
    s = run(s, 10_000 + MINUTE - 1000, 10_000 + MINUTE, noListeners);
    expect(s).toEqual(IDLE);
  });

  test("a listener joining cancels the close", () => {
    let s = onListenerLeft(onListenerJoined(IDLE, 0), 10_000, 0);
    s = onListenerJoined(s, 20_000);
    expect(s).toMatchObject({ lastListenerLeftAt: null });
    s = run(s, 20_000, 5 * MINUTE, () => ({ listeners: 1, players: 1 }));
    expect(s.mode).toBe("active");
  });

  test("other listeners remaining keep the state", () => {
    const s = onListenerJoined(IDLE, 0);
    expect(onListenerLeft(s, 1000, 2)).toBe(s);
  });

  test("the last listener leaving while stopped goes idle immediately", () => {
    const stopped: LifecycleState = {
      mode: "stopped",
      lastListenerLeftAt: null,
    };
    expect(onListenerLeft(stopped, 1000, 0)).toEqual(IDLE);
  });

  test("listeners that vanish without a close event start the close timer", () => {
    let s = onListenerJoined(IDLE, 0);
    s = step(s, { now: 1000, listeners: 0, players: 1 }, settings);
    expect(s).toMatchObject({ lastListenerLeftAt: 1000 });
  });

  test("the alarm reconnects soon after a dropped connection", () => {
    const s = onListenerJoined(IDLE, 0);
    expect(nextWakeTime(s, settings, 1000, false)).toBe(1000 + RECONNECT_MS);
    expect(connectionStatus(s, false, false)).toBe("reconnecting");
    expect(connectionStatus(s, true, false)).toBe("connecting");
    expect(connectionStatus(s, true, true)).toBe("connected");
  });

  test("idle needs no alarm", () => {
    expect(nextWakeTime(IDLE, settings, 0, false)).toBeUndefined();
  });
});
