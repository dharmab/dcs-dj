import type {
  Category,
  ClientMessage,
  Coalition,
  ConnectionStatus,
  PlayerSummary,
  Selection,
  ServerMessage,
} from "../src/protocol";
import { Playback, type TrackEvent } from "./playback";

/** Number of pings sent to measure the offset from the server clock. */
const CLOCK_SYNC_PINGS = 5;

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

// ------------------------------------------------------------------ Clock

/** Server time minus local time, in milliseconds. */
let clockOffset = 0;
let bestRoundTrip = Infinity;
const serverNow = () => Date.now() + clockOffset;

// ------------------------------------------------------------------ Audio

volumeInput.value = localStorage.getItem("dcs-dj:volume") ?? volumeInput.value;

const playback = new Playback({
  serverNow,
  volume: Number(volumeInput.value),
  onStateChange: updatePlayButton,
});

function showTrack(event: TrackEvent): void {
  categoryLabel.textContent = event.category;
  trackTitleLabel.textContent = event.title ?? "–";
  trackSoundtrackLabel.textContent = event.soundtrack ?? "";
}

function updatePlayButton(): void {
  playButton.textContent = playback.isPlaying ? "❚❚ Pause" : "▶︎ Play";
}

playButton.addEventListener("click", () => {
  if (playback.isPlaying) {
    playback.pause();
  } else {
    playback.start();
  }
});
volumeInput.addEventListener("input", () => {
  playback.setVolume(Number(volumeInput.value));
  localStorage.setItem("dcs-dj:volume", volumeInput.value);
});

// ------------------------------------------------------------------ Selection and players

/** Listeners without a saved selection hear the blue team stream. */
const DEFAULT_SELECTION: Selection = { kind: "team", coalition: "blue" };

let selection: Selection = (() => {
  try {
    const saved = JSON.parse(
      localStorage.getItem(storageKey) ?? "null",
    ) as Selection | null;
    return saved ?? DEFAULT_SELECTION;
  } catch {
    return DEFAULT_SELECTION;
  }
})();
let players: PlayerSummary[] = [];

function select(next: Selection): void {
  selection = next;
  localStorage.setItem(storageKey, JSON.stringify(next));
  send({ type: "select", selection: next });
  playback.start();
  render();
}

function describeSelection(): string {
  if (selection.kind === "team") {
    return `${selection.coalition === "red" ? "Red" : "Blue"} team`;
  }
  if (selection.kind === "category") {
    return "Category stream";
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
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    "button.category",
  )) {
    const isSelected =
      selection?.kind === "category" &&
      selection.category === button.dataset["category"];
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
for (const button of document.querySelectorAll<HTMLButtonElement>(
  "button.category",
)) {
  button.addEventListener("click", () =>
    select({
      kind: "category",
      category: button.dataset["category"] as Category,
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
      playback.setCrossfade(message.crossfade);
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
      showTrack(message);
      void playback.play(message);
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
  socket.addEventListener("close", () => void onSocketClosed());
}

async function onSocketClosed(): Promise<void> {
  socket = undefined;
  statusLabel.textContent = "Disconnected. Reconnecting…";
  try {
    const session = await fetch(`/s/${serverId}/session`);
    if (session.status === 401) {
      showLogin();
      return;
    }
  } catch {
    // fetch rejects when the network is down. Keep retrying the socket.
  }
  setTimeout(connect, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
}

// ------------------------------------------------------------------ Login

function showLogin(): void {
  appSection.hidden = true;
  loginForm.hidden = false;
  passwordInput.focus();
}

loginForm.addEventListener("submit", (e) => {
  e.preventDefault();
  void logIn();
});

async function logIn(): Promise<void> {
  loginError.hidden = true;
  let response: Response;
  try {
    response = await fetch(`/s/${serverId}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: passwordInput.value }),
    });
  } catch {
    loginError.textContent = "Could not reach the server. Try again.";
    loginError.hidden = false;
    return;
  }
  if (!response.ok) {
    loginError.textContent = await response.text();
    loginError.hidden = false;
    return;
  }
  passwordInput.value = "";
  loginForm.hidden = true;
  startApp();
  playback.start();
}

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
