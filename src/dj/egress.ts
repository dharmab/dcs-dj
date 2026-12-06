// Egress detection: a player flying away from all hostile objects.

import type { Settings } from "../config";
import { type PositionedObject, distanceBetween, isHostile } from "./flight";

export type EgressSettings = Pick<
  Settings,
  "egressAircraftNm" | "egressGroundNm" | "egressWindowSeconds"
>;

/** Decreases in the nearest hostile distance smaller than this are treated as noise. */
const EGRESS_TOLERANCE_NM = 1;

/** Objects to check for hostiles. */
export interface Surroundings {
  aircraft: PositionedObject[];
  surfaceUnits: PositionedObject[];
}

function nearestDistance(
  player: PositionedObject,
  objects: PositionedObject[],
): number {
  let nearest = Infinity;
  for (const o of objects) {
    if (isHostile(player.coalition, o.coalition)) {
      nearest = Math.min(nearest, distanceBetween(player, o));
    }
  }
  return nearest;
}

/** The distance to the nearest hostile object at a point in time. */
interface DistanceReading {
  time: number;
  distance: number;
}

/** Tracks the distance from one player to the nearest hostile object over time. */
export class EgressTracker {
  private settings: EgressSettings;
  private readings: DistanceReading[] = [];

  constructor(settings: EgressSettings) {
    this.settings = settings;
  }

  /** Records the current distance and returns whether the player is egressing. */
  update(
    player: PositionedObject,
    airborne: boolean,
    surroundings: Surroundings,
    now: number,
  ): boolean {
    if (!airborne) {
      this.readings = [];
      return false;
    }
    const nearestAircraft = nearestDistance(player, surroundings.aircraft);
    const nearestSurface = nearestDistance(player, surroundings.surfaceUnits);
    const aircraftTooClose = nearestAircraft < this.settings.egressAircraftNm;
    const surfaceTooClose = nearestSurface < this.settings.egressGroundNm;
    const nearest = Math.min(nearestAircraft, nearestSurface);
    const noHostiles = nearest === Infinity;
    if (aircraftTooClose || surfaceTooClose || noHostiles) {
      this.readings = [];
      return false;
    }

    const maxDistance = Math.max(...this.readings.map((r) => r.distance));
    const isClosing = nearest < maxDistance - EGRESS_TOLERANCE_NM;
    if (isClosing) {
      this.readings = [];
    }
    this.readings.push({ time: now, distance: nearest });

    // Keep the newest reading that is at least one window old, and every reading after it.
    const windowStart = now - this.settings.egressWindowSeconds * 1000;
    while (this.readings.length > 1 && this.readings[1]!.time <= windowStart) {
      this.readings.shift();
    }
    const oldest = this.readings[0]!;
    const windowIsFull = oldest.time <= windowStart;
    return windowIsFull && nearest > oldest.distance;
  }
}
