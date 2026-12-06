// Tacview connection lifecycle. The functions are pure: they take the current state and
// return the next state. The Durable Object opens or closes the connection to match.

import type { Settings } from "./config";
import type { ConnectionStatus } from "./protocol";

/**
 * idle: no listeners, no Tacview connection.
 * active: listeners present, Tacview connection open or reconnecting.
 * polling: no players for a while; the connection opens periodically to check for players.
 * stopped: no players appeared while polling; waits for a listener to resume.
 */
export type Mode = "idle" | "active" | "polling" | "stopped";

export interface LifecycleState {
  mode: Mode;
  /** In active mode, when the player count last became zero. */
  noPlayersSince?: number | undefined;
  /** In polling mode, when polling started. */
  pollingSince?: number | undefined;
  /** In polling mode, when the next check for players starts. */
  nextPollAt?: number | undefined;
  /** In polling mode, when the current check for players started. Set while the connection is open. */
  probeStartedAt?: number | undefined;
  /** When the last listener disconnected. */
  lastListenerLeftAt?: number | undefined;
}

export type LifecycleSettings = Pick<
  Settings,
  | "noPlayersCloseMinutes"
  | "pollIntervalMinutes"
  | "pollGiveUpMinutes"
  | "lastListenerCloseMinutes"
  | "pollProbeSeconds"
>;

const MINUTE = 60_000;
/** While connected, check the connection this often. */
export const WATCHDOG_MS = 30_000;
/** After the connection drops, reconnect after this long. */
export const RECONNECT_MS = 5_000;

export const IDLE: LifecycleState = { mode: "idle" };

function startActive(now: number): LifecycleState {
  return { mode: "active", noPlayersSince: now };
}

export function shouldBeConnected(s: LifecycleState): boolean {
  const isProbing = s.mode === "polling" && s.probeStartedAt !== undefined;
  return s.mode === "active" || isProbing;
}

export function onListenerJoined(
  s: LifecycleState,
  now: number,
): LifecycleState {
  if (s.mode === "active") {
    return { ...s, lastListenerLeftAt: undefined };
  }
  return startActive(now);
}

export function onResume(s: LifecycleState, now: number): LifecycleState {
  return s.mode === "active" ? s : startActive(now);
}

export function onListenerLeft(
  s: LifecycleState,
  now: number,
  remainingListeners: number,
): LifecycleState {
  if (remainingListeners > 0) {
    return s;
  }
  // Keep the connection open for a while in case the listener reloads the page.
  return shouldBeConnected(s) ? { ...s, lastListenerLeftAt: now } : IDLE;
}

export interface Observation {
  now: number;
  listeners: number;
  players: number;
}

/** Applies the time-based lifecycle rules. Called every second while connected and on every alarm. */
export function step(
  s: LifecycleState,
  { now, listeners, players }: Observation,
  settings: LifecycleSettings,
): LifecycleState {
  let next = { ...s };
  const hasListeners = listeners > 0;
  // Listeners can disappear without a close event, for example during a deploy.
  const listenersVanished =
    !hasListeners &&
    next.lastListenerLeftAt === undefined &&
    next.mode !== "idle";
  if (listenersVanished) {
    next.lastListenerLeftAt = now;
  }
  const lastListenerTimedOut =
    next.lastListenerLeftAt !== undefined &&
    now - next.lastListenerLeftAt >= settings.lastListenerCloseMinutes * MINUTE;
  const noListenersToServe =
    !hasListeners && (lastListenerTimedOut || !shouldBeConnected(next));
  if (noListenersToServe) {
    return IDLE;
  }

  const hasPlayers = players > 0;
  if (next.mode === "active") {
    if (hasPlayers) {
      return { ...next, noPlayersSince: undefined };
    }
    next.noPlayersSince ??= now;
    const noPlayersTooLong =
      now - next.noPlayersSince >= settings.noPlayersCloseMinutes * MINUTE;
    if (noPlayersTooLong) {
      next = {
        mode: "polling",
        pollingSince: now,
        nextPollAt: now + settings.pollIntervalMinutes * MINUTE,
        lastListenerLeftAt: next.lastListenerLeftAt,
      };
    }
    return next;
  }

  if (next.mode !== "polling") {
    return next;
  }
  if (next.probeStartedAt === undefined) {
    const pollIsDue = next.nextPollAt !== undefined && now >= next.nextPollAt;
    if (pollIsDue) {
      next.probeStartedAt = now;
      next.nextPollAt = undefined;
    }
    return next;
  }
  if (hasPlayers) {
    return { mode: "active", lastListenerLeftAt: next.lastListenerLeftAt };
  }
  const probeIsRunning =
    now - next.probeStartedAt < settings.pollProbeSeconds * 1000;
  if (probeIsRunning) {
    return next;
  }
  const gaveUp =
    now - (next.pollingSince ?? now) >= settings.pollGiveUpMinutes * MINUTE;
  if (gaveUp) {
    return { mode: "stopped", lastListenerLeftAt: next.lastListenerLeftAt };
  }
  // Polls start at a fixed interval, measured from the start of each poll.
  next.nextPollAt = next.probeStartedAt + settings.pollIntervalMinutes * MINUTE;
  next.probeStartedAt = undefined;
  return next;
}

/** Returns when the Durable Object's alarm should next fire, or undefined if no alarm is needed. */
export function nextWakeTime(
  s: LifecycleState,
  settings: LifecycleSettings,
  now: number,
  isSocketOpen: boolean,
): number | undefined {
  const candidates: number[] = [];
  if (shouldBeConnected(s)) {
    candidates.push(now + (isSocketOpen ? WATCHDOG_MS : RECONNECT_MS));
  }
  if (s.probeStartedAt !== undefined) {
    candidates.push(s.probeStartedAt + settings.pollProbeSeconds * 1000);
  }
  if (s.nextPollAt !== undefined) {
    candidates.push(s.nextPollAt);
  }
  if (s.lastListenerLeftAt !== undefined) {
    candidates.push(
      s.lastListenerLeftAt + settings.lastListenerCloseMinutes * MINUTE,
    );
  }
  return candidates.length === 0 ? undefined : Math.min(...candidates);
}

export function connectionStatus(
  s: LifecycleState,
  isSocketOpen: boolean,
  isConnected: boolean,
): ConnectionStatus {
  switch (s.mode) {
    case "stopped":
      return "stopped";
    case "idle":
      return "idle";
    case "polling":
      return "waiting";
    case "active":
      if (isConnected) {
        return "connected";
      }
      return isSocketOpen ? "connecting" : "reconnecting";
  }
}
