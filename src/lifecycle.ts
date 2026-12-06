// Tacview connection lifecycle. The functions are pure: they take the current state and
// return the next state. The Durable Object opens or closes the connection to match.

import type { Settings } from "./config";
import type { ConnectionStatus } from "./protocol";

/** Fields shared by every mode except idle. */
interface ListenerTimer {
  /** When the last listener disconnected, or null while listeners are connected. */
  lastListenerLeftAt: number | null;
}

/** No listeners, no Tacview connection. */
export interface IdleState {
  mode: "idle";
}

/** Listeners present, Tacview connection open or reconnecting. */
export interface ActiveState extends ListenerTimer {
  mode: "active";
  /** When the player count last became zero, or null while players are present. */
  noPlayersSince: number | null;
}

/**
 * In polling mode, the connection is closed while waiting for the next check, and
 * open while probing for players.
 */
export type Probe =
  | { kind: "waiting"; nextPollAt: number }
  | { kind: "probing"; startedAt: number };

/** No players for a while. The connection opens periodically to check for players. */
export interface PollingState extends ListenerTimer {
  mode: "polling";
  /** When polling started. */
  pollingSince: number;
  probe: Probe;
}

/** No players appeared while polling. Waits for a listener to resume. */
export interface StoppedState extends ListenerTimer {
  mode: "stopped";
}

export type LifecycleState =
  IdleState | ActiveState | PollingState | StoppedState;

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

export const IDLE: IdleState = { mode: "idle" };

function startActive(now: number): ActiveState {
  return { mode: "active", noPlayersSince: now, lastListenerLeftAt: null };
}

export function shouldBeConnected(s: LifecycleState): boolean {
  const isProbing = s.mode === "polling" && s.probe.kind === "probing";
  return s.mode === "active" || isProbing;
}

export function onListenerJoined(
  s: LifecycleState,
  now: number,
): LifecycleState {
  if (s.mode === "active") {
    return { ...s, lastListenerLeftAt: null };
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
  if (s.mode === "idle" || !shouldBeConnected(s)) {
    return IDLE;
  }
  // Keep the connection open for a while in case the listener reloads the page.
  return { ...s, lastListenerLeftAt: now };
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
  if (s.mode === "idle") {
    return s;
  }
  const hasListeners = listeners > 0;
  let lastListenerLeftAt = s.lastListenerLeftAt;
  // Listeners can disappear without a close event, for example during a deploy.
  const listenersVanished = !hasListeners && lastListenerLeftAt === null;
  if (listenersVanished) {
    lastListenerLeftAt = now;
  }
  const lastListenerTimedOut =
    lastListenerLeftAt !== null &&
    now - lastListenerLeftAt >= settings.lastListenerCloseMinutes * MINUTE;
  const noListenersToServe =
    !hasListeners && (lastListenerTimedOut || !shouldBeConnected(s));
  if (noListenersToServe) {
    return IDLE;
  }

  const hasPlayers = players > 0;
  switch (s.mode) {
    case "active":
      return stepActive(
        { ...s, lastListenerLeftAt },
        now,
        hasPlayers,
        settings,
      );
    case "polling":
      return stepPolling(
        { ...s, lastListenerLeftAt },
        now,
        hasPlayers,
        settings,
      );
    case "stopped":
      return { ...s, lastListenerLeftAt };
  }
}

function stepActive(
  s: ActiveState,
  now: number,
  hasPlayers: boolean,
  settings: LifecycleSettings,
): LifecycleState {
  if (hasPlayers) {
    return { ...s, noPlayersSince: null };
  }
  const noPlayersSince = s.noPlayersSince ?? now;
  const noPlayersTooLong =
    now - noPlayersSince >= settings.noPlayersCloseMinutes * MINUTE;
  if (noPlayersTooLong) {
    return {
      mode: "polling",
      pollingSince: now,
      probe: {
        kind: "waiting",
        nextPollAt: now + settings.pollIntervalMinutes * MINUTE,
      },
      lastListenerLeftAt: s.lastListenerLeftAt,
    };
  }
  return { ...s, noPlayersSince };
}

function stepPolling(
  s: PollingState,
  now: number,
  hasPlayers: boolean,
  settings: LifecycleSettings,
): LifecycleState {
  const probe = s.probe;
  if (probe.kind === "waiting") {
    const pollIsDue = now >= probe.nextPollAt;
    if (pollIsDue) {
      return { ...s, probe: { kind: "probing", startedAt: now } };
    }
    return s;
  }
  if (hasPlayers) {
    return {
      mode: "active",
      noPlayersSince: null,
      lastListenerLeftAt: s.lastListenerLeftAt,
    };
  }
  const probeIsRunning =
    now - probe.startedAt < settings.pollProbeSeconds * 1000;
  if (probeIsRunning) {
    return s;
  }
  const gaveUp = now - s.pollingSince >= settings.pollGiveUpMinutes * MINUTE;
  if (gaveUp) {
    return { mode: "stopped", lastListenerLeftAt: s.lastListenerLeftAt };
  }
  // Polls start at a fixed interval, measured from the start of each poll.
  return {
    ...s,
    probe: {
      kind: "waiting",
      nextPollAt: probe.startedAt + settings.pollIntervalMinutes * MINUTE,
    },
  };
}

/** Returns when the Durable Object's alarm should next fire, or undefined if no alarm is needed. */
export function nextWakeTime(
  s: LifecycleState,
  settings: LifecycleSettings,
  now: number,
  isSocketOpen: boolean,
): number | undefined {
  if (s.mode === "idle") {
    return undefined;
  }
  const candidates: number[] = [];
  if (shouldBeConnected(s)) {
    candidates.push(now + (isSocketOpen ? WATCHDOG_MS : RECONNECT_MS));
  }
  if (s.mode === "polling") {
    const probe = s.probe;
    candidates.push(
      probe.kind === "probing"
        ? probe.startedAt + settings.pollProbeSeconds * 1000
        : probe.nextPollAt,
    );
  }
  if (s.lastListenerLeftAt !== null) {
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
