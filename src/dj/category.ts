import type { Category } from "../protocol";

export type { Category };

/** Categories ordered from lowest to highest intensity. */
export const CATEGORIES: readonly Category[] = [
  "briefing",
  "peace",
  "mission",
  "dogfight",
];

export function intensity(c: Category): number {
  return CATEGORIES.indexOf(c);
}
