import type {
  ClientMessage,
  Coalition,
  ConnectionStatus,
  CrossfadeSettings,
  PlayerSummary,
  Selection,
  ServerMessage,
} from "../src/protocol";
import { attachAnalyser } from "./backdrop";
import { crossfadeSeconds, loopDistance, trackPosition } from "./timing";

/** Number of pings sent to measure the offset from the server clock. */
const CLOCK_SYNC_PINGS = 5;
/** Seek if playback drifts from the server position by more than this many seconds. */
const MAX_DRIFT_SECONDS = 1.5;
const DRIFT_CHECK_MS = 15_000;

const serverId = location.pathname.split("/")[2] ?? "";
const storageKey = `dcs-dj:${serverId}:selection`;

const $ = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const loginForm = $<HTMLFormElement>("login");
const passwordInput = $<HTMLInputElement>("password");
const loginError = $<HTMLParagraphElement>("login-error");
const appSection = $<HTMLElement>("app");
const statusLabel = $<HTMLSpanElement>("status");
const stoppedNotice = $<HTMLElement>("stopped");
const resumeButton = $<HTMLButtonElement>("resume");
const playButton = $<HTMLButtonElement>("play");
const volumeInput = $<HTMLInputElement>("volume");
const selectionLabel = $<HTMLDivElement>("selection-label");
const categoryLabel = $<HTMLDivElement>("category");
const trackTitleLabel = $<HTMLDivElement>("track-title");
const trackSoundtrackLabel = $<HTMLDivElement>("track-soundtrack");
const noPlayers = $<HTMLParagraphElement>("no-players");
// The Worker fills in the server name when it serves the page.

// ------------------------------------------------------------------ Clock

/** Server time minus local time, in milliseconds. */
let clockOffset = 0;
let bestRoundTrip = Infinity;
const serverNow = () => Date.now() + clockOffset;

// ------------------------------------------------------------------ Audio

/**
 * An audio element that plays one track. Each track gets a new deck, so a
 * track that is fading out is never reused for the next track.
 */
interface Deck {
  el: HTMLAudioElement;
  source: MediaElementAudioSourceNode;
  gain: GainNode;
  track: TrackEvent;
}

type TrackEvent = Omit<Extract<ServerMessage, { type: "track" }>, "type">;

let audioContext: AudioContext | undefined;
let master: GainNode | undefined;
/** The background visuals read the mix before the volume control. */
let analyser: AnalyserNode | undefined;
/** The deck that plays currentTrack, after its fade-in starts. */
let activeDeck: Deck | undefined;
let currentTrack: TrackEvent | undefined;
let pendingTrack: TrackEvent | undefined;
let trackGeneration = 0;
let crossfade: CrossfadeSettings = {
  briefingToMissionSeconds: 8,
  upSeconds: 2,
  downSeconds: 8,
  rotationSeconds: 15,
};

function ensureAudio(): boolean {
  if (!audioContext) {
    audioContext = new AudioContext();
    master = audioContext.createGain();
    master.gain.value = Number(volumeInput.value);
    master.connect(audioContext.destination);
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.85;
    attachAnalyser(analyser);
    audioContext.addEventListener("statechange", updatePlayButton);
  }
  if (audioContext.state === "suspended") {
    void audioContext.resume();
  }
  return audioContext.state === "running";
}

function createDeck(
  context: AudioContext,
  url: string,
  track: TrackEvent,
): Deck {
  const el = new Audio();
  el.loop = true;
  el.preload = "auto";
  el.src = url;
  const source = context.createMediaElementSource(el);
  const gain = context.createGain();
  gain.gain.value = 0;
  source.connect(gain).connect(master!);
  gain.connect(analyser!);
  return { el, source, gain, track };
}

/** Stops the deck and releases its audio element. */
function disposeDeck(deck: Deck): void {
  deck.el.pause();
  deck.el.removeAttribute("src");
  deck.el.load();
  deck.source.disconnect();
  deck.gain.disconnect();
}

/** Fades the deck out, then disposes of it. */
function retireDeck(deck: Deck, start: number, seconds: number): void {
  fadeTo(deck, 0, start, seconds);
  setTimeout(() => disposeDeck(deck), seconds * 1000 + 100);
}

function positionOf(event: TrackEvent, duration: number): number {
  return trackPosition(event.startTime, serverNow(), duration);
}

function waitForMetadata(el: HTMLAudioElement): Promise<void> {
  if (el.readyState >= HTMLMediaElement.HAVE_METADATA) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    el.addEventListener("loadedmetadata", () => resolve(), { once: true });
    el.addEventListener(
      "error",
      () => reject(new Error(`cannot load ${el.src}`)),
      { once: true },
    );
  });
}

function trackDuration(
  event: TrackEvent,
  el: HTMLAudioElement,
): number | undefined {
  if (event.duration) {
    return event.duration;
  }
  return Number.isFinite(el.duration) && el.duration > 0
    ? el.duration
    : undefined;
}

async function playTrack(event: TrackEvent): Promise<void> {
  categoryLabel.textContent = event.category;
  trackTitleLabel.textContent = event.title ?? "–";
  trackSoundtrackLabel.textContent = event.soundtrack ?? "";
  const sameTrack =
    currentTrack?.url === event.url &&
    currentTrack?.startTime === event.startTime;
  if (sameTrack) {
    currentTrack = event;
    return;
  }
  if (!audioContext || audioContext.state !== "running") {
    pendingTrack = event;
    return;
  }
  const generation = ++trackGeneration;
  const fade = crossfadeSeconds(
    currentTrack?.category,
    event.category,
    event.rotated,
    crossfade,
  );
  const previous = currentTrack;
  currentTrack = event;

  if (event.url === null) {
    if (activeDeck) {
      retireDeck(activeDeck, audioContext.currentTime, fade);
      activeDeck = undefined;
    }
    return;
  }

  const incoming = createDeck(audioContext, event.url, event);
  try {
    await waitForMetadata(incoming.el);
  } catch (err) {
    console.error(err);
    disposeDeck(incoming);
    if (generation === trackGeneration) {
      currentTrack = previous;
    }
    return;
  }
  if (generation !== trackGeneration) {
    disposeDeck(incoming);
    return;
  }
  const duration = trackDuration(event, incoming.el);
  if (duration) {
    incoming.el.currentTime = positionOf(event, duration);
  }
  try {
    await incoming.el.play();
  } catch (err) {
    console.error(err);
    disposeDeck(incoming);
    return;
  }
  if (generation !== trackGeneration) {
    disposeDeck(incoming);
    return;
  }
  const start = audioContext.currentTime;
  const trackGain = 10 ** (event.gainDb / 20);
  fadeTo(incoming, trackGain, start, fade);
  if (activeDeck) {
    retireDeck(activeDeck, start, fade);
  }
  activeDeck = incoming;
}

function fadeTo(
  deck: Deck,
  target: number,
  start: number,
  seconds: number,
): void {
  const gain = deck.gain.gain;
  gain.cancelScheduledValues(start);
  gain.setValueAtTime(gain.value, start);
  gain.linearRampToValueAtTime(target, start + Math.max(seconds, 0.05));
}

function correctDrift(): void {
  // Use the deck's own track, not currentTrack. While the next track loads,
  // currentTrack is already the next track but activeDeck is still the old deck.
  if (!activeDeck) {
    return;
  }
  const { el, track: event } = activeDeck;
  if (el.paused) {
    return;
  }
  const duration = trackDuration(event, el);
  if (!duration) {
    return;
  }
  const expected = positionOf(event, duration);
  if (loopDistance(expected, el.currentTime, duration) > MAX_DRIFT_SECONDS) {
    el.currentTime = expected;
  }
}
setInterval(correctDrift, DRIFT_CHECK_MS);

function startAudio(): void {
  if (!ensureAudio()) {
    // resume() is asynchronous; try again once it settles.
    void audioContext?.resume().then(startAudio);
    return;
  }
  const track = pendingTrack;
  pendingTrack = undefined;
  if (track) {
    void playTrack(track);
  } else {
    // The decks kept running while the context was suspended.
    correctDrift();
  }
}

function pauseAudio(): void {
  void audioContext?.suspend();
}

function updatePlayButton(): void {
  const isPlaying = audioContext?.state === "running";
  playButton.textContent = isPlaying ? "❚❚ Pause" : "▶︎ Play";
}

playButton.addEventListener("click", () => {
  const isPlaying = audioContext?.state === "running";
  if (isPlaying) {
    pauseAudio();
  } else {
    startAudio();
  }
});
volumeInput.addEventListener("input", () => {
  if (master) {
    master.gain.value = Number(volumeInput.value);
  }
  localStorage.setItem("dcs-dj:volume", volumeInput.value);
});
volumeInput.value = localStorage.getItem("dcs-dj:volume") ?? volumeInput.value;

// ------------------------------------------------------------------ Selection and players

/** Listeners without a saved selection hear the blue team stream. */
const DEFAULT_SELECTION: Selection = { kind: "team", coalition: "blue" };

let selection: Selection = (() => {
  try {
    return (
      JSON.parse(localStorage.getItem(storageKey) ?? "null") ??
      DEFAULT_SELECTION
    );
  } catch {
    return DEFAULT_SELECTION;
  }
})();
let players: PlayerSummary[] = [];

function select(next: Selection): void {
  selection = next;
  localStorage.setItem(storageKey, JSON.stringify(next));
  send({ type: "select", selection: next });
  startAudio();
  render();
}

function describeSelection(): string {
  if (selection.kind === "team") {
    return `${selection.coalition === "red" ? "Red" : "Blue"} team`;
  }
  return "Personal Mix";
}

function render(): void {
  selectionLabel.textContent = describeSelection();
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    "button.team",
  )) {
    const isSelected =
      selection?.kind === "team" &&
      selection.coalition === button.dataset["coalition"];
    button.classList.toggle("selected", isSelected);
  }
  noPlayers.hidden = players.length > 0;
  for (const coalition of ["red", "blue", "neutral"] as Coalition[]) {
    const list = $<HTMLUListElement>(`players-${coalition}`);
    list.replaceChildren(
      ...players
        .filter((p) => p.coalition === coalition)
        .map((p) => {
          const item = document.createElement("li");
          const button = document.createElement("button");
          button.type = "button";
          const isSelected =
            selection?.kind === "personal" && selection.callsign === p.callsign;
          button.classList.toggle("selected", isSelected);
          const pilot = document.createElement("span");
          pilot.textContent = p.pilot;
          const aircraft = document.createElement("span");
          aircraft.className = "aircraft";
          aircraft.textContent = p.aircraft;
          button.append(pilot, aircraft);
          button.addEventListener("click", () =>
            select({
              kind: "personal",
              callsign: p.callsign,
              coalition: p.coalition,
            }),
          );
          item.append(button);
          return item;
        }),
    );
  }
}

for (const button of document.querySelectorAll<HTMLButtonElement>(
  "button.team",
)) {
  button.addEventListener("click", () =>
    select({
      kind: "team",
      coalition: button.dataset["coalition"] as Coalition,
    }),
  );
}

// ------------------------------------------------------------------ Status

const STATUS_TEXT: Record<ConnectionStatus, string> = {
  connecting: "Connecting to server…",
  connected: "Connected",
  reconnecting: "Reconnecting to server…",
  waiting: "No players with recognizable callsigns. Checking periodically.",
  stopped: "No players with recognizable callsigns",
  idle: "Idle",
};
let status: ConnectionStatus = "idle";

function setStatus(next: ConnectionStatus): void {
  status = next;
  statusLabel.textContent = STATUS_TEXT[next];
  stoppedNotice.hidden = next !== "stopped";
}

resumeButton.addEventListener("click", () => send({ type: "resume" }));
document.addEventListener("visibilitychange", () => {
  const isVisible = document.visibilityState === "visible";
  if (isVisible && status === "stopped") {
    send({ type: "resume" });
  }
});

// ------------------------------------------------------------------ WebSocket

let socket: WebSocket | undefined;
let reconnectDelay = 1000;

function send(message: ClientMessage): void {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

function handle(message: ServerMessage): void {
  switch (message.type) {
    case "hello":
      crossfade = message.crossfade;
      clockOffset = message.serverTime - Date.now();
      bestRoundTrip = Infinity;
      for (let i = 0; i < CLOCK_SYNC_PINGS; i++) {
        setTimeout(
          () => send({ type: "ping", clientTime: Date.now() }),
          i * 200,
        );
      }
      break;
    case "pong": {
      const now = Date.now();
      const roundTrip = now - message.clientTime;
      if (roundTrip < bestRoundTrip) {
        bestRoundTrip = roundTrip;
        clockOffset = message.serverTime - (message.clientTime + roundTrip / 2);
      }
      break;
    }
    case "status":
      setStatus(message.status);
      break;
    case "players":
      players = message.players;
      render();
      break;
    case "track":
      void playTrack(message);
      break;
  }
}

function connect(): void {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  socket = new WebSocket(`${scheme}://${location.host}/s/${serverId}/ws`);
  socket.addEventListener("open", () => {
    reconnectDelay = 1000;
    send({ type: "select", selection });
  });
  socket.addEventListener("message", (e) =>
    handle(JSON.parse(e.data as string) as ServerMessage),
  );
  socket.addEventListener("close", async () => {
    socket = undefined;
    statusLabel.textContent = "Disconnected. Reconnecting…";
    const session = await fetch(`/s/${serverId}/session`);
    if (session.status === 401) {
      showLogin();
      return;
    }
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
  });
}

// ------------------------------------------------------------------ Login

function showLogin(): void {
  appSection.hidden = true;
  loginForm.hidden = false;
  passwordInput.focus();
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.hidden = true;
  const response = await fetch(`/s/${serverId}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: passwordInput.value }),
  });
  if (!response.ok) {
    loginError.textContent = await response.text();
    loginError.hidden = false;
    return;
  }
  passwordInput.value = "";
  loginForm.hidden = true;
  startApp();
  startAudio();
});

function startApp(): void {
  appSection.hidden = false;
  render();
  connect();
}

const session = await fetch(`/s/${serverId}/session`);
if (session.ok) {
  startApp();
} else {
  showLogin();
}
