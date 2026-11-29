import type { FightDirection, WoundZone } from "../types/fableProtocol";

export const WOUND_ZONE_BY_DIRECTION: Readonly<
  Record<FightDirection, WoundZone>
> = {
  up: "head",
  right: "rightHand",
  left: "leftHand",
  down: "body",
};

export const WOUND_ZONES: readonly WoundZone[] = [
  "head",
  "rightHand",
  "leftHand",
  "body",
];

// Clean hits on one zone needed to turn a mark into a wound.
export const HITS_TO_WOUND = 2;
export const MAX_WOUNDS = 2;

// Signed percent changes shown to players. Test values, tune freely.
export const WOUND_EFFECT_PERCENT: Readonly<Record<WoundZone, number>> = {
  head: 15, // damage taken
  rightHand: -15, // damage dealt
  leftHand: -15, // basic block reduction, in percentage points
  body: 25, // skill stamina cost
};
