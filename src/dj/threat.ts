// Within visual range (WVR) tracking and serious threat assessment.

import type { Settings } from "../config";
import { isHelicopter } from "../tacview/acmi";
import { aircraftRating } from "./encyclopedia";
import {
  type PositionedObject,
  distanceBetween,
  isExcludedFromWVR,
  isHostile,
} from "./flight";

export type ThreatSettings = Pick<
  Settings,
  "wvrEnterNm" | "wvrExitNm" | "ratingOverrides" | "threatWeightBase"
>;

/**
 * Tracks WVR state for each pair of a player and another aircraft.
 * Call beginFrame() before checking players and endFrame() after, once per evaluation.
 */
export class ThreatAssessor {
  private settings: ThreatSettings;
  private wvrPairs = new Set<string>();
  private nextPairs = new Set<string>();

  constructor(settings: ThreatSettings) {
    this.settings = settings;
  }

  beginFrame(): void {
    this.nextPairs = new Set();
  }

  /** Drops the WVR state of pairs that were not checked in this frame. */
  endFrame(): void {
    this.wvrPairs = this.nextPairs;
  }

  weight(o: PositionedObject): number {
    const rating = aircraftRating(o.name, this.settings.ratingOverrides);
    return rating === 0 ? 0 : this.settings.threatWeightBase ** rating;
  }

  /** True if hostile weight in WVR of the player exceeds friendly weight, counting the player. */
  isInSeriousFight(
    player: PositionedObject,
    aircraft: PositionedObject[],
  ): boolean {
    if (isExcludedFromWVR(player)) {
      return false;
    }
    let friendly = this.weight(player);
    let hostile = 0;
    for (const other of aircraft) {
      if (other.id === player.id || isExcludedFromWVR(other)) {
        continue;
      }
      const otherIsHostile = isHostile(player.coalition, other.coalition);
      const otherIsFriendly = other.coalition === player.coalition;
      if (!otherIsHostile && !otherIsFriendly) {
        continue;
      }
      const isHostileHelicopter = otherIsHostile && isHelicopter(other);
      if (isHostileHelicopter) {
        continue;
      }
      if (!this.updateWVR(player, other)) {
        continue;
      }
      if (otherIsHostile) {
        hostile += this.weight(other);
      } else {
        friendly += this.weight(other);
      }
    }
    return hostile > friendly;
  }

  /** Updates and returns the WVR state of a pair. Between the entry and exit distances, the state is kept. */
  private updateWVR(
    player: PositionedObject,
    other: PositionedObject,
  ): boolean {
    const key = `${player.id}:${other.id}`;
    const distance = distanceBetween(player, other);
    const wasInWVR = this.wvrPairs.has(key);
    const isEntering = distance < this.settings.wvrEnterNm;
    const isStaying = wasInWVR && distance <= this.settings.wvrExitNm;
    const isInWVR = isEntering || isStaying;
    if (isInWVR) {
      this.nextPairs.add(key);
    }
    return isInWVR;
  }
}
