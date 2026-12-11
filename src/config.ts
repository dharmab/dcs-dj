export interface Settings {
  /** Close the Tacview connection after no players are present for this long. */
  noPlayersCloseMinutes: number;
  /** After closing for lack of players, reconnect this often to check for players. */
  pollIntervalMinutes: number;
  /** Stop checking for players after no players appear for this long. */
  pollGiveUpMinutes: number;
  /** Close the Tacview connection this long after the last listener disconnects. */
  lastListenerCloseMinutes: number;
  /** How long a poll keeps the Tacview connection open while waiting for players. */
  pollProbeSeconds: number;

  wvrEnterNm: number;
  wvrExitNm: number;
  /** Rating overrides keyed by ACMI name, type designation, or platform designation. */
  ratingOverrides: Record<string, number>;
  threatWeightBase: number;

  egressAircraftNm: number;
  egressGroundNm: number;
  egressWindowSeconds: number;
  peaceProbability: number;
  /** A helicopter on the ground for this long has landed. Shorter stops, such as hovers and cargo stops, continue the sortie. */
  helicopterLandingSeconds: number;
  /** A helicopter higher than this AGL is hovering, not on the ground. Applies when the telemetry contains AGL. */
  helicopterGroundAglMeters: number;

  holdSeconds: number;
  /**
   * A mission track is replaced by a different track at a random time between
   * missionTrackMinMinutes and missionTrackMaxMinutes after it starts.
   */
  missionTrackMinMinutes: number;
  missionTrackMaxMinutes: number;
  /**
   * A peace track is replaced by a different track at a random time between
   * peaceTrackMinMinutes and peaceTrackMaxMinutes after it starts.
   */
  peaceTrackMinMinutes: number;
  peaceTrackMaxMinutes: number;
  crossfadeBriefingToMissionSeconds: number;
  crossfadeUpSeconds: number;
  crossfadeDownSeconds: number;
  /**
   * Crossfade when a track is replaced in the same category: at the end of the
   * track, or after the mission or peace track time.
   */
  crossfadeRotationSeconds: number;
  /** Display names keyed by the soundtrack prefix in track file names. */
  soundtrackNames: Record<string, string>;

  /** Measured tracks are played at this integrated loudness. */
  targetLoudnessLufs: number;
  /** Gain on a measured track is limited so its true peak stays at or below this level. */
  maxTruePeakDbtp: number;
  /** Gain on tracks without a loudness measurement in the playlist. */
  defaultGainDb: number;

  sessionDays: number;
  loginMaxFailures: number;
  loginWindowMinutes: number;
}

export const DEFAULT_SETTINGS: Settings = {
  noPlayersCloseMinutes: 5,
  pollIntervalMinutes: 2,
  pollGiveUpMinutes: 30,
  lastListenerCloseMinutes: 1,
  pollProbeSeconds: 30,

  wvrEnterNm: 7,
  wvrExitNm: 9,
  ratingOverrides: { "F-4E": 2, "F-5E": 2, "Mirage F1": 2 },
  threatWeightBase: 2.5,

  egressAircraftNm: 100,
  egressGroundNm: 50,
  egressWindowSeconds: 180,
  peaceProbability: 0.33,
  helicopterLandingSeconds: 180,
  helicopterGroundAglMeters: 3,

  holdSeconds: 30,
  missionTrackMinMinutes: 15,
  missionTrackMaxMinutes: 20,
  peaceTrackMinMinutes: 7,
  peaceTrackMaxMinutes: 10,
  crossfadeBriefingToMissionSeconds: 8,
  crossfadeUpSeconds: 2,
  crossfadeDownSeconds: 8,
  crossfadeRotationSeconds: 15,
  soundtrackNames: {
    "Ace Combat 0": "Ace Combat Zero: The Belkan War",
    "Ace Combat 4": "Ace Combat 04: Shattered Skies",
    "Ace Combat 5": "Ace Combat 5: The Unsung War",
    "Ace Combat 6": "Ace Combat 6: Fires of Liberation",
    "Ace Combat 7": "Ace Combat 7: Skies Unknown",
    "Ace Combat 8": "Ace Combat 8: Wings of Theve",
    "Project Wingman Frontline 59": "Project Wingman: Frontline 59",
  },

  targetLoudnessLufs: -18,
  maxTruePeakDbtp: -1,
  defaultGainDb: -5,

  sessionDays: 30,
  loginMaxFailures: 5,
  loginWindowMinutes: 15,
};

export interface ServerConfig {
  /** Name shown in the server list. Defaults to the server ID. */
  name?: string;
  tacviewHost: string;
  tacviewPort: number;
  settings?: Partial<Settings>;
}

/** The subset of the Worker environment that configuration reads. */
export interface ConfigEnv {
  /** Map of server ID to server configuration. */
  SERVERS: Record<string, ServerConfig>;
  /** Settings that apply to all servers. */
  SETTINGS?: Partial<Settings>;
  [secret: string]: unknown;
}

export const SERVER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Reads an object variable. Variables set in .dev.vars or with --var are JSON strings. */
function objectVar<T>(value: T | string | undefined): T | undefined {
  return typeof value === "string" ? (JSON.parse(value) as T) : value;
}

export function getServerConfig(
  env: ConfigEnv,
  serverId: string,
): ServerConfig | undefined {
  if (!SERVER_ID_PATTERN.test(serverId)) {
    return undefined;
  }
  return objectVar(env.SERVERS)?.[serverId];
}

export interface ServerListing {
  id: string;
  name: string;
}

/** Returns every configured server with a valid ID, sorted by name. */
export function listServers(env: ConfigEnv): ServerListing[] {
  const servers = objectVar(env.SERVERS) ?? {};
  return Object.entries(servers)
    .filter(([id]) => SERVER_ID_PATTERN.test(id))
    .map(([id, config]) => ({ id, name: config.name ?? id }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function getSettings(env: ConfigEnv, serverId: string): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...objectVar(env.SETTINGS),
    ...getServerConfig(env, serverId)?.settings,
  };
}

/** Converts a server ID such as "op-infinity" to a secret name suffix such as "OP_INFINITY". */
function secretSuffix(serverId: string): string {
  return serverId.toUpperCase().replaceAll("-", "_");
}

/** The password listeners enter on the web page. */
export function getAccessPassword(
  env: ConfigEnv,
  serverId: string,
): string | undefined {
  const value = env[`ACCESS_PASSWORD_${secretSuffix(serverId)}`];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The Tacview real-time telemetry password. Empty if the Tacview server has no password. */
export function getTacviewPassword(env: ConfigEnv, serverId: string): string {
  const value = env[`TACVIEW_PASSWORD_${secretSuffix(serverId)}`];
  return typeof value === "string" ? value : "";
}
