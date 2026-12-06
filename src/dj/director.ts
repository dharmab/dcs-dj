// Computes each player's music category from telemetry.

import type { Settings } from "../config";
import {
  type AcmiState,
  type Coalition,
  isAircraft,
  isHelicopter,
  isSurfaceUnit,
} from "../tacview/acmi";
import { parsePilotCallsign } from "./callsign";
import type { Category } from "./category";
import { aircraftDisplayName } from "./encyclopedia";
import {
  type EgressSettings,
  EgressTracker,
  type Surroundings,
} from "./egress";
import {
  hasPosition,
  isAirborne,
  isHelicopterOnGround,
  isParked,
} from "./flight";
import { ThreatAssessor, type ThreatSettings } from "./threat";

export type DirectorSettings = ThreatSettings &
  EgressSettings &
  Pick<
    Settings,
    | "peaceProbability"
    | "helicopterLandingSeconds"
    | "helicopterGroundAglMeters"
  >;

export interface Player {
  id: string;
  callsign: string;
  pilot: string;
  aircraft: string;
  coalition: Coalition;
  airborne: boolean;
  category: Category;
}

interface PlayerState {
  /** Pilot value of the object, so a new pilot in the same object starts a new state. */
  pilot: string;
  egress: EgressTracker;
  /** Result of this sortie's Peace roll, or null before the first egress. */
  peaceRoll: boolean | null;
  /** True after a helicopter leaves the ground, until it lands. */
  helicopterInSortie: boolean;
  /** Time in milliseconds when a helicopter came to the ground, or null if it is not on the ground. */
  helicopterGroundedSince: number | null;
}

export class Director {
  private settings: DirectorSettings;
  private random: () => number;
  private threats: ThreatAssessor;
  private states = new Map<string, PlayerState>();

  constructor(settings: DirectorSettings, random: () => number = Math.random) {
    this.settings = settings;
    this.random = random;
    this.threats = new ThreatAssessor(settings);
  }

  evaluate(world: AcmiState, now: number): Player[] {
    const surroundings: Surroundings = { aircraft: [], surfaceUnits: [] };
    for (const o of world.objects.values()) {
      if (!hasPosition(o)) {
        continue;
      }
      if (isAircraft(o)) {
        surroundings.aircraft.push(o);
      } else if (isSurfaceUnit(o)) {
        surroundings.surfaceUnits.push(o);
      }
    }

    const players: Player[] = [];
    const seen = new Set<string>();
    this.threats.beginFrame();
    for (const o of surroundings.aircraft) {
      const pilot = o.pilot;
      if (pilot === undefined) {
        continue;
      }
      const callsign = parsePilotCallsign(pilot);
      if (callsign === undefined) {
        continue;
      }
      seen.add(o.id);
      let state = this.states.get(o.id);
      if (!state || state.pilot !== pilot) {
        state = {
          pilot,
          egress: new EgressTracker(this.settings),
          peaceRoll: null,
          helicopterInSortie: false,
          helicopterGroundedSince: null,
        };
        this.states.set(o.id, state);
      }

      const serious = this.threats.isInSeriousFight(o, surroundings.aircraft);
      let landed: boolean;
      let airborne: boolean;
      if (isHelicopter(o)) {
        const onGround = isHelicopterOnGround(
          o,
          this.settings.helicopterGroundAglMeters,
        );
        landed = this.updateHelicopterLanding(state, onGround, now);
        // Helicopters often fly lower than 10 m AGL, so any flight counts as airborne.
        airborne = !landed;
      } else {
        landed = isParked(o);
        airborne = isAirborne(o);
      }
      const egressing = state.egress.update(o, airborne, surroundings, now);

      let category: Category;
      if (landed) {
        // Landing ends the sortie.
        category = "briefing";
        state.peaceRoll = null;
      } else {
        const isFirstEgressOfSortie = egressing && state.peaceRoll === null;
        if (isFirstEgressOfSortie) {
          state.peaceRoll = this.random() < this.settings.peaceProbability;
        }
        if (serious) {
          category = "dogfight";
        } else if (egressing && state.peaceRoll) {
          category = "peace";
        } else {
          category = "mission";
        }
      }

      players.push({
        id: o.id,
        callsign,
        pilot,
        aircraft: aircraftDisplayName(o.name),
        coalition: o.coalition,
        airborne,
        category,
      });
    }
    this.threats.endFrame();

    // A removed object ends the sortie: the player crashed or left the aircraft.
    for (const id of this.states.keys()) {
      if (!seen.has(id)) {
        this.states.delete(id);
      }
    }
    return players;
  }

  /**
   * Returns whether a helicopter has landed. A helicopter that has not left the ground
   * has landed. In a sortie, a helicopter lands after it is on the ground for the
   * landing time, so hovers and cargo stops continue the sortie.
   */
  private updateHelicopterLanding(
    state: PlayerState,
    onGround: boolean,
    now: number,
  ): boolean {
    if (!onGround) {
      state.helicopterInSortie = true;
      state.helicopterGroundedSince = null;
      return false;
    }
    state.helicopterGroundedSince ??= now;
    if (!state.helicopterInSortie) {
      return true;
    }
    const groundedMs = now - state.helicopterGroundedSince;
    const landingMs = this.settings.helicopterLandingSeconds * 1000;
    if (groundedMs >= landingMs) {
      state.helicopterInSortie = false;
      return true;
    }
    return false;
  }
}
