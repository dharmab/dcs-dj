// Flight state of an aircraft, derived from telemetry.

import type { Coalition, TacviewObject } from "../tacview/acmi";
import { distanceNm } from "./geo";

const TAXI_SPEED_KT = 50;
const WVR_MIN_AGL_M = 10;

export type PositionedObject = TacviewObject & { lat: number; lon: number };

export function hasPosition(o: TacviewObject): o is PositionedObject {
  return o.lat !== undefined && o.lon !== undefined;
}

export function distanceBetween(
  a: PositionedObject,
  b: PositionedObject,
): number {
  return distanceNm(a.lat, a.lon, b.lat, b.lon);
}

export function isHostile(a: Coalition, b: Coalition): boolean {
  const neitherIsNeutral = a !== "neutral" && b !== "neutral";
  return neitherIsNeutral && a !== b;
}

/** Parked or taxiing: on the ground at taxi speed or slower. */
export function isParked(o: TacviewObject): boolean {
  if (o.speedKt > TAXI_SPEED_KT) {
    return false;
  }
  return o.agl === undefined || o.agl <= WVR_MIN_AGL_M;
}

/**
 * On the ground at taxi speed or slower. If AGL is known, a helicopter higher
 * than groundAglM is hovering, not on the ground.
 */
export function isHelicopterOnGround(
  o: TacviewObject,
  groundAglM: number,
): boolean {
  if (!isParked(o)) {
    return false;
  }
  if (o.agl === undefined) {
    return true;
  }
  return o.agl <= groundAglM;
}

export function isAirborne(o: TacviewObject): boolean {
  if (isParked(o)) {
    return false;
  }
  const isOnRunway = o.agl !== undefined && o.agl <= WVR_MIN_AGL_M;
  return !isOnRunway;
}

/** Aircraft close to the ground, or slow if AGL is unknown, are excluded from WVR checks. */
export function isExcludedFromWVR(o: TacviewObject): boolean {
  if (o.agl !== undefined) {
    return o.agl <= WVR_MIN_AGL_M;
  }
  return o.speedKt < TAXI_SPEED_KT;
}
