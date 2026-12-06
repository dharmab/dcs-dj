// ACMI real-time telemetry parsing. Follows SkyEye's pkg/telemetry/streamer.go and goacmi's parsing package.

import { distanceNm } from "../dj/geo";

export type Coalition = "red" | "blue" | "neutral";

export interface TacviewObject {
  id: string;
  types: Set<string>;
  name?: string;
  pilot?: string;
  coalition: Coalition;
  lon?: number;
  lat?: number;
  /** Altitude above mean sea level in meters. */
  alt?: number;
  /** Altitude above ground level in meters, if the recorder sends it. */
  agl?: number;
  /** Ground speed in knots, computed from position changes. */
  speedKt: number;
  /** Frame time in seconds of the last position change. */
  lastMoveTime: number;
  speedAnchor?: { lon: number; lat: number; time: number };
}

/** Minimum interval between ground speed measurements, in seconds. */
const SPEED_INTERVAL_SECONDS = 1;
/** A position that has not changed for this many seconds means the object is stationary. */
const STATIONARY_SECONDS = 3;

/** Splits a byte stream into ACMI lines, joining lines that end with a backslash. */
export class AcmiLineReader {
  private buffer = "";
  private pending = "";
  private decoder = new TextDecoder();

  push(chunk: Uint8Array | string): string[] {
    this.buffer +=
      typeof chunk === "string"
        ? chunk
        : this.decoder.decode(chunk, { stream: true });
    const lines: string[] = [];
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      let line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.endsWith("\r")) {
        line = line.slice(0, -1);
      }
      if (line.endsWith("\\")) {
        this.pending += line.slice(0, -1) + "\n";
      } else {
        lines.push(this.pending + line);
        this.pending = "";
      }
      newline = this.buffer.indexOf("\n");
    }
    return lines;
  }
}

function splitOnUnescapedCommas(s: string): string[] {
  const parts: string[] = [];
  let current = "";
  for (let i = 0; i < s.length; i++) {
    const isEscapedComma = s[i] === "\\" && s[i + 1] === ",";
    if (isEscapedComma) {
      current += ",";
      i++;
    } else if (s[i] === ",") {
      parts.push(current);
      current = "";
    } else {
      current += s[i];
    }
  }
  parts.push(current);
  return parts;
}

export interface ObjectUpdate {
  id: string;
  isRemoval: boolean;
  properties: Map<string, string>;
}

export function parseObjectUpdate(line: string): ObjectUpdate {
  const isRemoval = line.startsWith("-");
  if (isRemoval) {
    line = line.slice(1);
  }
  const comma = line.indexOf(",");
  const id = (comma < 0 ? line : line.slice(0, comma)).trim().toLowerCase();
  const properties = new Map<string, string>();
  if (comma >= 0) {
    for (const prop of splitOnUnescapedCommas(line.slice(comma + 1))) {
      const eq = prop.indexOf("=");
      if (eq < 0) {
        continue;
      }
      properties.set(prop.slice(0, eq), prop.slice(eq + 1).trim());
    }
  }
  return { id, isRemoval, properties };
}

export function toCoalition(
  coalition: string | undefined,
  color: string | undefined,
): Coalition {
  // SkyEye maps Allies to Red and Enemies to Blue.
  if (coalition === "Allies") {
    return "red";
  }
  if (coalition === "Enemies") {
    return "blue";
  }
  if (color === "Red") {
    return "red";
  }
  if (color === "Blue") {
    return "blue";
  }
  return "neutral";
}

export function isAircraft(o: TacviewObject): boolean {
  return o.types.has("FixedWing") || o.types.has("Rotorcraft");
}

export function isHelicopter(o: TacviewObject): boolean {
  return o.types.has("Rotorcraft");
}

/** Ground and sea units, excluding static objects such as buildings. */
export function isSurfaceUnit(o: TacviewObject): boolean {
  const isGroundOrSea = o.types.has("Ground") || o.types.has("Sea");
  return isGroundOrSea && !o.types.has("Static");
}

/** Tracks the state of all objects in an ACMI stream. */
export class AcmiState {
  referenceLon = 0;
  referenceLat = 0;
  /** Current frame time in seconds since the reference time. */
  time = 0;
  objects = new Map<string, TacviewObject>();
  /** Wall clock time in milliseconds of the last line received. */
  lastLineAt = 0;

  feedLine(line: string, now = Date.now()): void {
    this.lastLineAt = now;
    line = line.trim();
    if (
      line === "" ||
      line.startsWith("//") ||
      line.startsWith("FileType=") ||
      line.startsWith("FileVersion=")
    ) {
      return;
    }
    if (line.startsWith("#")) {
      const t = Number.parseFloat(line.slice(1));
      if (Number.isFinite(t)) {
        this.time = t;
      }
      return;
    }
    const update = parseObjectUpdate(line);
    if (update.id === "0") {
      this.updateGlobal(update.properties);
      return;
    }
    if (update.isRemoval) {
      this.objects.delete(update.id);
      return;
    }
    this.updateObject(update);
  }

  private updateGlobal(properties: Map<string, string>): void {
    const lon = properties.get("ReferenceLongitude");
    if (lon !== undefined) {
      this.referenceLon = Number.parseFloat(lon);
    }
    const lat = properties.get("ReferenceLatitude");
    if (lat !== undefined) {
      this.referenceLat = Number.parseFloat(lat);
    }
  }

  private updateObject(update: ObjectUpdate): void {
    let o = this.objects.get(update.id);
    if (!o) {
      o = {
        id: update.id,
        types: new Set(),
        coalition: "neutral",
        speedKt: 0,
        lastMoveTime: this.time,
      };
      this.objects.set(update.id, o);
    }
    const p = update.properties;
    const type = p.get("Type");
    if (type !== undefined) {
      o.types = new Set(type.split("+"));
    }
    const name = p.get("Name");
    if (name !== undefined) {
      o.name = name;
    }
    const pilot = p.get("Pilot");
    if (pilot !== undefined) {
      o.pilot = pilot;
    }
    const hasCoalitionUpdate = p.has("Coalition") || p.has("Color");
    if (hasCoalitionUpdate) {
      o.coalition = toCoalition(p.get("Coalition"), p.get("Color"));
    }
    const agl = p.get("AGL");
    if (agl !== undefined) {
      o.agl = Number.parseFloat(agl);
    }
    const transform = p.get("T");
    if (transform !== undefined) {
      this.updateTransform(o, transform);
    }
  }

  private updateTransform(o: TacviewObject, transform: string): void {
    const fields = transform.split("|");
    const lonOffset = fields[0];
    const latOffset = fields[1];
    const alt = fields[2];
    const previousLon = o.lon;
    const previousLat = o.lat;
    if (lonOffset) {
      o.lon = this.referenceLon + Number.parseFloat(lonOffset);
    }
    if (latOffset) {
      o.lat = this.referenceLat + Number.parseFloat(latOffset);
    }
    if (alt) {
      o.alt = Number.parseFloat(alt);
    }
    if (o.lon === undefined || o.lat === undefined) {
      return;
    }
    const moved = o.lon !== previousLon || o.lat !== previousLat;
    if (moved) {
      o.lastMoveTime = this.time;
    }
    if (!o.speedAnchor) {
      o.speedAnchor = { lon: o.lon, lat: o.lat, time: this.time };
      return;
    }
    const dt = this.time - o.speedAnchor.time;
    if (dt >= SPEED_INTERVAL_SECONDS) {
      const nm = distanceNm(o.speedAnchor.lat, o.speedAnchor.lon, o.lat, o.lon);
      o.speedKt = nm / (dt / 3600);
      o.speedAnchor = { lon: o.lon, lat: o.lat, time: this.time };
    }
  }

  /** Sets the speed of objects that have stopped sending position changes to zero. */
  settleStationaryObjects(): void {
    for (const o of this.objects.values()) {
      const isStationary = this.time - o.lastMoveTime > STATIONARY_SECONDS;
      if (isStationary) {
        o.speedKt = 0;
      }
    }
  }
}
