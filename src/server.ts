import { connect } from "cloudflare:sockets";
import { DurableObject } from "cloudflare:workers";
import { createToken, passwordMatches, sessionCookie } from "./auth";
import {
  type Settings,
  getAccessPassword,
  getServerConfig,
  getSettings,
  getTacviewPassword,
} from "./config";
import type { Env } from "./env";
import { CATEGORIES, type Category } from "./dj/category";
import { Director, type Player } from "./dj/director";
import {
  type Track,
  parsePlaylist,
  trackGainDb,
  trackInfo,
} from "./dj/playlist";
import {
  type Listener,
  Mixer,
  type TrackRotation,
  type TrackTable,
} from "./dj/streams";
import {
  IDLE,
  type LifecycleState,
  connectionStatus,
  nextWakeTime,
  onListenerJoined,
  onListenerLeft,
  onResume,
  shouldBeConnected,
  step,
} from "./lifecycle";
import type {
  ClientMessage,
  Coalition,
  PlayerSummary,
  Selection,
  ServerMessage,
} from "./protocol";
import { AcmiLineReader, AcmiState } from "./tacview/acmi";
import {
  type HashAlgorithm,
  decodeHostHandshake,
  encodeClientHandshake,
} from "./tacview/handshake";

interface PersistedState {
  /** Saved state with a different version is discarded on load. */
  version: typeof STATE_VERSION;
  serverId: string;
  lifecycle: LifecycleState;
  tracks: TrackTable;
}

interface Attachment {
  /** The listener's stream, or null until the listener selects one. */
  selection: Selection | null;
  /** Coalition of the selected player when last seen, or null if never seen. */
  lastCoalition: Coalition | null;
  /** Category of the last track event sent, or null if none was sent. */
  lastCategory: Category | null;
  /** Identifies the last track event sent, to avoid sending duplicates. */
  sent: string | null;
}

const NEW_ATTACHMENT: Attachment = {
  selection: null,
  lastCoalition: null,
  lastCategory: null,
  sent: null,
};

const STATE_KEY = "state";
const STATE_VERSION = 2;
const TICK_MS = 1000;
const CONNECT_TIMEOUT_MS = 15_000;
/** Close the Tacview connection if no data arrives for this long. */
const READ_TIMEOUT_MS = 120_000;
const PLAYLIST_CACHE_MS = 10 * 60_000;
const CLIENT_NAME = "DCS DJ";
const MINUTE = 60_000;

export class DJServer extends DurableObject<Env> {
  private serverIdValue: string | undefined;
  private lifecycle: LifecycleState = IDLE;
  private mixer = new Mixer();

  private socket: Socket | undefined;
  private connected = false;
  private hashAlgorithm: HashAlgorithm = "CRC-64/WE";
  private world = new AcmiState();
  private director?: Director;
  private players: Player[] = [];
  /**
   * Time in milliseconds when telemetry stopped, or null while players are evaluated
   * from telemetry. A new instance has no telemetry yet.
   */
  private telemetryLostAt: number | null = Date.now();
  private playersJson = "[]";
  private tickTimer: ReturnType<typeof setInterval> | undefined;
  private playlists = new Map<
    Category,
    { tracks: Track[]; loadedAt: number }
  >();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<PersistedState>(STATE_KEY);
      if (!saved) {
        return;
      }
      // Every version stores the server ID.
      this.serverIdValue = saved.serverId;
      const isCurrentVersion = saved.version === STATE_VERSION;
      if (isCurrentVersion) {
        this.lifecycle = saved.lifecycle;
        this.mixer = new Mixer(saved.tracks);
      }
    });
  }

  private get serverId(): string {
    if (!this.serverIdValue) {
      throw new Error("server ID is not set");
    }
    return this.serverIdValue;
  }

  private get settings(): Settings {
    return getSettings(this.env, this.serverId);
  }

  private save(): void {
    const state: PersistedState = {
      version: STATE_VERSION,
      serverId: this.serverId,
      lifecycle: this.lifecycle,
      tracks: this.mixer.tracks,
    };
    void this.ctx.storage.put(STATE_KEY, state);
  }

  // ---------------------------------------------------------------- HTTP

  override async fetch(request: Request): Promise<Response> {
    const serverId = request.headers.get("X-Server-Id");
    if (!serverId) {
      return new Response("missing server ID", { status: 400 });
    }
    if (this.serverIdValue !== serverId) {
      this.serverIdValue = serverId;
      this.save();
    }
    const path = new URL(request.url).pathname;
    if (path.endsWith("/login")) {
      return this.login(request);
    }
    if (path.endsWith("/ws")) {
      return this.acceptListener(request);
    }
    return new Response("not found", { status: 404 });
  }

  private async login(request: Request): Promise<Response> {
    const settings = this.settings;
    const password = getAccessPassword(this.env, this.serverId);
    if (!password) {
      return new Response("This server has no access password configured.", {
        status: 500,
      });
    }
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const key = `login:${ip}`;
    const now = Date.now();
    const windowMs = settings.loginWindowMinutes * MINUTE;
    let record = await this.ctx.storage.get<{
      failures: number;
      since: number;
    }>(key);
    const windowExpired = record !== undefined && now - record.since > windowMs;
    if (windowExpired) {
      record = undefined;
    }
    if (record && record.failures >= settings.loginMaxFailures) {
      return new Response("Too many failed attempts. Try again later.", {
        status: 429,
      });
    }

    let attempt = "";
    try {
      const body = (await request.json()) as { password?: unknown };
      attempt = typeof body.password === "string" ? body.password : "";
    } catch {
      return new Response("bad request", { status: 400 });
    }

    if (!(await passwordMatches(attempt, password))) {
      const failures = (record?.failures ?? 0) + 1;
      await this.ctx.storage.put(key, {
        failures,
        since: record?.since ?? now,
      });
      return new Response("Incorrect password.", { status: 401 });
    }

    await this.ctx.storage.delete(key);
    const maxAge = settings.sessionDays * 24 * 60 * 60;
    const expiresAt = Math.floor(now / 1000) + maxAge;
    const token = await createToken(password, this.serverId, expiresAt);
    return new Response(null, {
      status: 204,
      headers: { "Set-Cookie": sessionCookie(this.serverId, token, maxAge) },
    });
  }

  private acceptListener(request: Request): Response {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected WebSocket", { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(NEW_ATTACHMENT);

    const settings = this.settings;
    this.send(server, {
      type: "hello",
      serverTime: Date.now(),
      crossfade: {
        briefingToMissionSeconds: settings.crossfadeBriefingToMissionSeconds,
        upSeconds: settings.crossfadeUpSeconds,
        downSeconds: settings.crossfadeDownSeconds,
        rotationSeconds: settings.crossfadeRotationSeconds,
      },
    });
    this.send(server, { type: "players", players: this.playerSummaries() });
    this.transition(onListenerJoined(this.lifecycle, Date.now()));
    this.send(server, { type: "status", status: this.status() });
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------------------------------------------------------------- WebSockets

  override async webSocketMessage(
    ws: WebSocket,
    raw: string | ArrayBuffer,
  ): Promise<void> {
    if (typeof raw !== "string") {
      return;
    }
    let message: ClientMessage;
    try {
      message = JSON.parse(raw) as ClientMessage;
    } catch {
      return;
    }
    switch (message.type) {
      case "ping":
        this.send(ws, {
          type: "pong",
          clientTime: message.clientTime,
          serverTime: Date.now(),
        });
        break;
      case "select": {
        const attachment = this.attachment(ws);
        attachment.selection = message.selection;
        if (message.selection.kind === "personal") {
          attachment.lastCoalition = message.selection.coalition ?? null;
        }
        attachment.lastCategory = null;
        attachment.sent = null;
        ws.serializeAttachment(attachment);
        await this.evaluateStreams(Date.now());
        break;
      }
      case "resume":
        this.transition(onResume(this.lifecycle, Date.now()));
        break;
    }
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 ? 1000 : code, "closing");
    } catch {
      // Already closed.
    }
    await this.onListenerLeft(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.onListenerLeft(ws);
  }

  private listeners(except?: WebSocket): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => ws !== except && ws.readyState === WebSocket.OPEN);
  }

  private async onListenerLeft(ws: WebSocket): Promise<void> {
    const now = Date.now();
    const remaining = this.listeners(ws).length;
    this.transition(onListenerLeft(this.lifecycle, now, remaining));
    if (remaining > 0) {
      await this.evaluateStreams(now, ws);
    }
  }

  private attachment(ws: WebSocket): Attachment {
    const saved = ws.deserializeAttachment() as Partial<Attachment> | null;
    return { ...NEW_ATTACHMENT, ...saved };
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // The socket closed; webSocketClose handles cleanup.
    }
  }

  private broadcast(message: ServerMessage): void {
    for (const ws of this.listeners()) {
      this.send(ws, message);
    }
  }

  // ---------------------------------------------------------------- Lifecycle

  private status() {
    return connectionStatus(
      this.lifecycle,
      this.socket !== undefined,
      this.connected,
    );
  }

  /**
   * Moves to the next lifecycle state, then opens or closes the Tacview connection
   * to match it, saves, broadcasts the status, and schedules the next alarm.
   */
  private transition(next: LifecycleState): void {
    const previous = this.lifecycle;
    this.lifecycle = next;
    const becameIdle = next.mode === "idle" && previous.mode !== "idle";
    if (becameIdle) {
      this.mixer.reset();
    }
    const wantsConnection = shouldBeConnected(next);
    if (wantsConnection && !this.socket) {
      this.openConnection();
    } else if (!wantsConnection && this.socket) {
      this.closeConnection();
    }
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      this.save();
    }
    if (previous.mode !== next.mode) {
      this.broadcastStatus();
    }
    this.scheduleAlarm();
  }

  private broadcastStatus(): void {
    this.broadcast({ type: "status", status: this.status() });
  }

  private scheduleAlarm(): void {
    const now = Date.now();
    const isSocketOpen = this.socket !== undefined;
    const candidates: number[] = [];
    const lifecycleWakeAt = nextWakeTime(
      this.lifecycle,
      this.settings,
      now,
      isSocketOpen,
    );
    if (lifecycleWakeAt !== undefined) {
      candidates.push(lifecycleWakeAt);
    }
    // While the socket is open, ticks replace tracks. Otherwise, an alarm must.
    const trackChangeAt = this.mixer.nextChangeTime(now);
    if (!isSocketOpen && trackChangeAt !== null) {
      candidates.push(trackChangeAt);
    }
    const wakeAt = candidates.length > 0 ? Math.min(...candidates) : undefined;
    if (wakeAt === undefined) {
      void this.ctx.storage.deleteAlarm();
      return;
    }
    void this.ctx.storage.setAlarm(Math.max(now + 100, wakeAt));
  }

  private stepLifecycle(now: number): void {
    const observation = {
      now,
      listeners: this.listeners().length,
      players: this.players.length,
    };
    this.transition(step(this.lifecycle, observation, this.settings));
  }

  override async alarm(): Promise<void> {
    if (!this.serverIdValue) {
      return;
    }
    const now = Date.now();
    this.stepLifecycle(now);
    if (!this.socket) {
      await this.evaluateStreams(now);
    }
  }

  // ---------------------------------------------------------------- Tacview

  private openConnection(): void {
    if (this.socket) {
      return;
    }
    const config = getServerConfig(this.env, this.serverId);
    if (!config) {
      console.error(`no configuration for server ${this.serverId}`);
      return;
    }
    const socket = connect({
      hostname: config.tacviewHost,
      port: config.tacviewPort,
    });
    this.socket = socket;
    this.connected = false;
    this.world = new AcmiState();
    this.director = new Director(this.settings);
    this.broadcastStatus();
    this.readTelemetry(socket)
      .catch((err: unknown) => {
        if (this.socket === socket) {
          console.error(`Tacview connection error: ${String(err)}`);
        }
      })
      .finally(() => this.onSocketClosed(socket));
  }

  private closeConnection(): void {
    const socket = this.socket;
    if (!socket) {
      return;
    }
    this.onSocketClosed(socket);
    socket.close().catch(() => {});
  }

  private async readTelemetry(socket: Socket): Promise<void> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      socket.opened,
      new Promise((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("connection timed out")),
          CONNECT_TIMEOUT_MS,
        );
      }),
    ]);
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }

    const reader = socket.readable.getReader();
    const writer = socket.writable.getWriter();
    const lineReader = new AcmiLineReader();

    // Read the host handshake, which ends with a NUL byte.
    let handshake = new Uint8Array(0);
    let rest: Uint8Array | undefined;
    while (rest === undefined) {
      const { value, done } = await reader.read();
      if (done) {
        throw new Error("connection closed during handshake");
      }
      const merged = new Uint8Array(handshake.length + value.length);
      merged.set(handshake);
      merged.set(value, handshake.length);
      handshake = merged;
      const nul = handshake.indexOf(0);
      if (nul >= 0) {
        rest = handshake.slice(nul + 1);
        handshake = handshake.slice(0, nul);
      }
    }
    const host = decodeHostHandshake(new TextDecoder().decode(handshake));
    console.log(`Tacview host handshake from ${host.hostname}`);

    // SkyEye alternates hash algorithms between attempts because Tacview versions differ.
    this.hashAlgorithm =
      this.hashAlgorithm === "CRC-64/WE" ? "CRC-32/ISO-HDLC" : "CRC-64/WE";
    const password = getTacviewPassword(this.env, this.serverId);
    await writer.write(
      new TextEncoder().encode(
        encodeClientHandshake(CLIENT_NAME, password, this.hashAlgorithm),
      ),
    );
    writer.releaseLock();

    if (this.socket !== socket) {
      return;
    }
    this.connected = true;
    this.world.lastLineAt = Date.now();
    this.broadcastStatus();
    this.tickTimer = setInterval(() => void this.tick(), TICK_MS);

    const feed = (chunk: Uint8Array) => {
      for (const line of lineReader.push(chunk)) {
        this.world.feedLine(line);
      }
    };
    feed(rest);
    while (this.socket === socket) {
      const { value, done } = await reader.read();
      if (done) {
        return;
      }
      feed(value);
    }
  }

  private onSocketClosed(socket: Socket): void {
    if (this.socket !== socket) {
      return;
    }
    this.socket = undefined;
    this.connected = false;
    if (this.tickTimer !== undefined) {
      clearInterval(this.tickTimer);
      this.tickTimer = undefined;
    }
    this.world = new AcmiState();
    this.telemetryLostAt ??= Date.now();
    this.updatePlayers([]);
    this.broadcastStatus();
    // Streams keep their categories until the grace period ends. Alarms evaluate
    // streams while the socket is closed. Reconnects, if needed, happen on the next alarm.
    this.scheduleAlarm();
  }

  private async tick(): Promise<void> {
    const now = Date.now();
    if (now - this.world.lastLineAt > READ_TIMEOUT_MS) {
      console.warn("no telemetry received, reconnecting");
      this.closeConnection();
      return;
    }
    if (this.director) {
      this.world.settleStationaryObjects();
      this.updatePlayers(this.director.evaluate(this.world, now));
      this.telemetryLostAt = null;
    }
    this.stepLifecycle(now);
    await this.evaluateStreams(now);
  }

  private playerSummaries(): PlayerSummary[] {
    return this.players.map((p) => ({
      callsign: p.callsign,
      pilot: p.pilot,
      aircraft: p.aircraft,
      coalition: p.coalition,
    }));
  }

  private updatePlayers(players: Player[]): void {
    this.players = players;
    const summaries = this.playerSummaries().sort((a, b) =>
      a.pilot.localeCompare(b.pilot),
    );
    const json = JSON.stringify(summaries);
    if (json !== this.playersJson) {
      this.playersJson = json;
      this.broadcast({ type: "players", players: summaries });
    }
  }

  // ---------------------------------------------------------------- Streams and tracks

  /**
   * Places each listener in a category and track, and sends track events for changes.
   * While telemetry is lost, streams keep their categories for the hold time. After
   * that, streams use the empty player list, and changes skip the hold time.
   */
  private async evaluateStreams(
    now: number,
    exclude?: WebSocket,
  ): Promise<void> {
    const holdMs = this.settings.holdSeconds * 1000;
    let players: Player[] | null = this.players;
    let effectiveHoldMs = holdMs;
    if (this.telemetryLostAt !== null) {
      const lostMs = now - this.telemetryLostAt;
      const inGracePeriod = lostMs < holdMs;
      if (inGracePeriod) {
        players = null;
      } else {
        effectiveHoldMs = 0;
      }
    }

    const playlists = await this.loadPlaylists();
    const pickTrack = (category: Category, exclude?: string) => {
      const playlist = playlists.get(category) ?? [];
      const others = playlist.filter((t) => t.file !== exclude);
      const tracks = others.length > 0 ? others : playlist;
      return tracks[Math.floor(Math.random() * tracks.length)];
    };
    const rotation: TrackRotation = {
      windows: {
        mission: {
          minMs: this.settings.missionTrackMinMinutes * MINUTE,
          maxMs: this.settings.missionTrackMaxMinutes * MINUTE,
        },
        peace: {
          minMs: this.settings.peaceTrackMinMinutes * MINUTE,
          maxMs: this.settings.peaceTrackMaxMinutes * MINUTE,
        },
      },
      endLeadMs: this.settings.crossfadeRotationSeconds * 1000,
      random: Math.random,
    };

    // Everything below runs without awaiting, so evaluations cannot interleave.
    const sockets: WebSocket[] = [];
    const attachments: Attachment[] = [];
    const listeners: Listener[] = [];
    for (const ws of this.listeners(exclude)) {
      const attachment = this.attachment(ws);
      if (attachment.selection) {
        sockets.push(ws);
        attachments.push(attachment);
        listeners.push({
          selection: attachment.selection,
          lastCoalition: attachment.lastCoalition,
          lastCategory: attachment.lastCategory,
        });
      }
    }

    const tracksBefore = JSON.stringify(this.mixer.tracks);
    const placements = this.mixer.mix(
      listeners,
      players,
      now,
      effectiveHoldMs,
      pickTrack,
      rotation,
    );
    if (JSON.stringify(this.mixer.tracks) !== tracksBefore) {
      this.save();
      if (!this.socket) {
        this.scheduleAlarm();
      }
    }

    placements.forEach(({ coalition, category, track, rotated }, i) => {
      const ws = sockets[i]!;
      const attachment = attachments[i]!;
      const url = track
        ? `/s/${this.serverId}/audio/${track.file.split("/").map(encodeURIComponent).join("/")}`
        : null;
      const sent = `${category}|${url}|${track?.startTime ?? 0}`;
      const coalitionChanged = attachment.lastCoalition !== coalition;
      const trackChanged = attachment.sent !== sent;
      if (!coalitionChanged && !trackChanged) {
        return;
      }
      attachment.lastCoalition = coalition;
      attachment.lastCategory = category;
      attachment.sent = sent;
      ws.serializeAttachment(attachment);
      if (!trackChanged) {
        return;
      }
      this.send(ws, {
        type: "track",
        category,
        url,
        startTime: track?.startTime ?? now,
        duration: track?.duration ?? null,
        gainDb: trackGainDb(track?.loudness, this.settings),
        rotated,
        ...(track ? trackInfo(track.file, this.settings.soundtrackNames) : {}),
      });
    });
  }

  private async loadPlaylists(): Promise<Map<Category, Track[]>> {
    const result = new Map<Category, Track[]>();
    await Promise.all(
      CATEGORIES.map(async (category) => {
        result.set(category, await this.loadPlaylist(category));
      }),
    );
    return result;
  }

  private async loadPlaylist(category: Category): Promise<Track[]> {
    const cached = this.playlists.get(category);
    if (cached && Date.now() - cached.loadedAt < PLAYLIST_CACHE_MS) {
      return cached.tracks;
    }
    let tracks: Track[] = [];
    try {
      const object = await this.env.MUSIC.get(`playlists/${category}.m3u8`);
      if (object) {
        tracks = parsePlaylist(await object.text());
      } else {
        console.warn(`playlist playlists/${category}.m3u8 is missing`);
      }
    } catch (err) {
      console.error(`error loading playlist ${category}: ${String(err)}`);
    }
    this.playlists.set(category, { tracks, loadedAt: Date.now() });
    return tracks;
  }
}
