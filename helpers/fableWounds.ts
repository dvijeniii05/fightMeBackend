import { BASIC_BLOCK_REDUCTION } from "../constants/combatTiming";
import type { CombatSkill } from "../constants/skills";
import {
  HITS_TO_WOUND,
  MAX_WOUNDS,
  WOUND_EFFECT_PERCENT,
  WOUND_ZONE_BY_DIRECTION,
  WOUND_ZONES,
} from "../constants/wounds";
import type {
  BlockTier,
  FighterStatus,
  FighterStatusEffect,
  FightDirection,
  WoundZone,
} from "../types/fableProtocol";
import type { FablePlayer, FableRoomType } from "../types/roomType";
import { getBleedTickDamage } from "./fableBleed";

type WoundCarrier = Pick<FablePlayer, "marks" | "wounds">;

const hasWound = (player: WoundCarrier, zone: WoundZone) =>
  player.wounds?.includes(zone) ?? false;

export type WoundStrikeModifiers = {
  outgoingDamageMult: number;
  incomingDamageMult: number;
  basicBlockReduction: number;
};

export const getWoundStrikeModifiers = (
  attacker: WoundCarrier,
  defender: WoundCarrier,
): WoundStrikeModifiers => ({
  outgoingDamageMult: hasWound(attacker, "rightHand")
    ? 1 + WOUND_EFFECT_PERCENT.rightHand / 100
    : 1,
  incomingDamageMult: hasWound(defender, "head")
    ? 1 + WOUND_EFFECT_PERCENT.head / 100
    : 1,
  basicBlockReduction: hasWound(defender, "leftHand")
    ? Math.max(
        0,
        (Math.round(BASIC_BLOCK_REDUCTION * 100) +
          WOUND_EFFECT_PERCENT.leftHand) /
          100,
      )
    : BASIC_BLOCK_REDUCTION,
});

export const getFableSkillCost = (
  skill: Pick<CombatSkill, "cost">,
  player: WoundCarrier,
) =>
  skill.cost > 0 && hasWound(player, "body")
    ? Math.ceil(skill.cost * (1 + WOUND_EFFECT_PERCENT.body / 100))
    : skill.cost;

// Mutates the defender: a clean hit marks or wounds the struck zone, a parry clears its mark.
export const applyFableWoundOutcome = (
  defender: WoundCarrier,
  attackDirection: FightDirection,
  blockTier: BlockTier,
  isEvade: boolean,
) => {
  const zone = WOUND_ZONE_BY_DIRECTION[attackDirection];
  const marks = defender.marks ?? [];
  const wounds = defender.wounds ?? [];

  if (blockTier === "perfect") {
    defender.marks = marks.filter(markedZone => markedZone !== zone);
    return;
  }

  if (blockTier !== "none" || isEvade || wounds.includes(zone)) return;
  if (wounds.length >= MAX_WOUNDS) return;

  if (!marks.includes(zone)) {
    defender.marks = [...marks, zone];
    return;
  }

  // A mark holds one clean hit (HITS_TO_WOUND = 2), so the next one wounds.
  defender.wounds = [...wounds, zone];
  // At the wound limit, remaining marks can never become wounds.
  defender.marks =
    defender.wounds.length >= MAX_WOUNDS
      ? []
      : marks.filter(markedZone => markedZone !== zone);
};

const buildFighterStatus = (
  player: FablePlayer,
  opponentId: string | null,
): FighterStatus => {
  const effects: FighterStatusEffect[] = [];
  const marks = player.marks ?? [];
  const wounds = player.wounds ?? [];

  if (player.nextStrikeBuff) {
    effects.push({
      id: "parry_buff",
      type: "parry_buff",
      kind: "buff",
      zone: null,
      value: player.nextStrikeBuff.damageMult,
      max: null,
      endsOn: "next_strike",
      appliedBy: player.id,
    });
  }

  for (const zone of WOUND_ZONES) {
    if (!marks.includes(zone)) continue;
    effects.push({
      id: `mark:${zone}`,
      type: "mark",
      kind: "debuff",
      zone,
      value: 1,
      max: HITS_TO_WOUND,
      endsOn: "parry_or_wound",
      appliedBy: opponentId,
    });
  }

  for (const zone of WOUND_ZONES) {
    if (!wounds.includes(zone)) continue;
    effects.push({
      id: `wound:${zone}`,
      type: "wound",
      kind: "debuff",
      zone,
      value: WOUND_EFFECT_PERCENT[zone],
      max: null,
      endsOn: "fight_end",
      appliedBy: opponentId,
    });
  }

  if (player.blockDisabled) {
    effects.push({
      id: "block_denied",
      type: "block_denied",
      kind: "debuff",
      zone: null,
      value: 1,
      max: null,
      endsOn: "next_defense",
      appliedBy: opponentId,
    });
  }

  if (player.bleed) {
    effects.push({
      id: "bleed",
      type: "bleed",
      kind: "debuff",
      zone: null,
      value: player.bleed.stacks,
      max: player.bleed.maxStacks,
      endsOn: "fight_end",
      appliedBy: player.bleed.appliedBy,
      tickDamage: getBleedTickDamage(player.bleed),
    });
  }

  return { effects, wounds: wounds.length, maxWounds: MAX_WOUNDS };
};

export const buildFableStatus = (
  room: Pick<FableRoomType, "players">,
): Record<string, FighterStatus> =>
  Object.fromEntries(
    room.players.map(player => [
      player.id,
      buildFighterStatus(
        player,
        room.players.find(candidate => candidate.id !== player.id)?.id ?? null,
      ),
    ]),
  );
