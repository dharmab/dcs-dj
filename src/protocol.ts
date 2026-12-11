// WebSocket messages between the page and the Durable Object.

export type Coalition = "red" | "blue" | "neutral";
export type Category = "briefing" | "peace" | "mission" | "dogfight";

export type Selection =
  | { kind: "personal"; callsign: string; coalition?: Coalition }
  | { kind: "team"; coalition: Coalition }
  | { kind: "category"; category: Category };

export type ConnectionStatus =
  "connecting" | "connected" | "reconnecting" | "waiting" | "stopped" | "idle";

export interface PlayerSummary {
  /** Normalized callsign used to select a Personal stream. */
  callsign: string;
  /** Pilot name as shown in Tacview. */
  pilot: string;
  aircraft: string;
  coalition: Coalition;
}

export interface CrossfadeSettings {
  briefingToMissionSeconds: number;
  upSeconds: number;
  downSeconds: number;
  /** Crossfade when a long-playing track is replaced in the same category. */
  rotationSeconds: number;
}

export type ServerMessage =
  | { type: "hello"; serverTime: number; crossfade: CrossfadeSettings }
  | { type: "pong"; clientTime: number; serverTime: number }
  | { type: "status"; status: ConnectionStatus }
  | { type: "players"; players: PlayerSummary[] }
  | {
      type: "track";
      category: Category;
      /** Audio URL, or null if the category's playlist is empty. */
      url: string | null;
      /** Server time in milliseconds when position 0 of the track played. */
      startTime: number;
      /** Track length in seconds, or null if the playlist does not state it. */
      duration: number | null;
      /** Gain in dB to apply to the track. */
      gainDb: number;
      /** True if the track replaces a long-playing track in the same category. */
      rotated: boolean;
      /** Track title, if a track is playing. */
      title?: string;
      /** The game soundtrack the track is from, if known. */
      soundtrack?: string;
    };

export type ClientMessage =
  | { type: "ping"; clientTime: number }
  | { type: "select"; selection: Selection }
  | { type: "resume" };
