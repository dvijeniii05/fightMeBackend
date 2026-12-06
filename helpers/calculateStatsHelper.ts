import {
  BLEED_BASE_MAX_STACKS,
  BLEED_CHANCE_CAP,
  BLEED_CHANCE_PER_AGILITY,
  BLEED_DAMAGE_PER_AGILITY,
  BLEED_DAMAGE_PER_STACK_CAP,
  BLEED_MAX_STACKS_CAP,
} from "../constants/bleed";
import type { InventoryItemType } from "../types/itemsType";

const dummy = {
  strength: 10,
  mastery: 10,
  agility: 10,
  health: 10,
  knowledge: 10,
};

export interface StatsProps {
  strength: number;
  mastery: number;
  agility: number;
  health: number;
  knowledge: number;
}

export interface GearStatsProps {
  hp: number;
  damage: number;
  critChance: number;
  critMultiplier: number;
  evadeChance: number;
  bleedChance: number;
  bleedDamage: number;
  maxBleedStacks: number;
  skillCritChance: number;
  //TODO: add more stats specific to gear + awakenings?
}

export interface CalculatedStatsProps {
  hp: number;
  baseDamageBoost: number;
  critChance: number;
  critMultiplier: number;
  evadeChance: number;
  // In %, already capped.
  bleedChance: number;
  // Bleed damage per stack, already capped.
  bleedDamage: number;
  maxBleedStacks: number;
  skillCritChance: number;
}

//TODO:  should calculate health + default damage + cirt chance + crit mult + evasions chance + 2x damage chance etc
export const totalGearStats = (
  heroItems: InventoryItemType[],
): GearStatsProps => {
  const equippedItems = heroItems.filter(item => item.equipped === true);
  const totalGearStats = equippedItems.reduce(
    (acc, item) => {
      if (
        !item.template.baseStats ||
        typeof item.template.baseStats !== "object"
      )
        return acc;
      const stats = item.template.baseStats as any;
      return {
        hp: acc.hp + (stats.hp || 0),
        damage: acc.damage + (stats.damage || 0),
        critChance: acc.critChance + (stats.critChance || 0),
        critMultiplier: acc.critMultiplier + (stats.critMultiplier || 0),
        evadeChance: acc.evadeChance + (stats.evadeChance || 0),
        bleedChance: acc.bleedChance + (stats.bleedChance || 0),
        bleedDamage: acc.bleedDamage + (stats.bleedDamage || 0),
        maxBleedStacks: acc.maxBleedStacks + (stats.maxBleedStacks || 0),
        skillCritChance: acc.skillCritChance + (stats.skillCritChance || 0),
      };
    },
    {
      hp: 0,
      damage: 0,
      critChance: 0,
      critMultiplier: 0,
      evadeChance: 0,
      bleedChance: 0,
      bleedDamage: 0,
      maxBleedStacks: 0,
      skillCritChance: 0,
    },
  );
  return totalGearStats;
};

export type HeroWithRelations = {
  stats: StatsProps;
  items?: InventoryItemType[];
};

// !! IMPORTANT: create a private npm package for shared calculation engine between client and server
export const calculateStatsHelper = (
  hero: HeroWithRelations,
): CalculatedStatsProps => {
  const stats = hero.stats;
  const gearStats = hero.items
    ? totalGearStats(hero.items)
    : {
        hp: 0,
        damage: 0,
        critChance: 0,
        critMultiplier: 0,
        evadeChance: 0,
        bleedChance: 0,
        bleedDamage: 0,
        maxBleedStacks: 0,
        skillCritChance: 0,
      };

  const capped = (val: number) => Math.min(100, Math.max(0, val)); // Enforce 0–100

  const strength = capped(stats.strength);
  const mastery = capped(stats.mastery);
  const agility = capped(stats.agility);
  const health = capped(stats.health);
  const knowledge = capped(stats.knowledge);

  const baseDamageBoost = Math.round(strength * 1.5 + gearStats.damage);
  const hp = Math.round(health * 10 + gearStats.hp);

  const critChance = Math.round(mastery * 0.3 * 10) / 10 + gearStats.critChance;
  const critMultiplier =
    Math.round((1.5 + mastery * 0.02) * 100) / 100 + gearStats.critMultiplier;

  const evadeChance =
    Math.round(agility * 0.3 * 10) / 10 + gearStats.evadeChance;
  const bleedChance = Math.min(
    BLEED_CHANCE_CAP,
    Math.round(agility * BLEED_CHANCE_PER_AGILITY * 10) / 10 +
      gearStats.bleedChance,
  );
  const bleedDamage = Math.min(
    BLEED_DAMAGE_PER_STACK_CAP,
    Math.round(agility * BLEED_DAMAGE_PER_AGILITY * 10) / 10 +
      gearStats.bleedDamage,
  );
  const maxBleedStacks = Math.min(
    BLEED_MAX_STACKS_CAP,
    BLEED_BASE_MAX_STACKS + gearStats.maxBleedStacks,
  );

  const skillCritChance =
    Math.round(knowledge * 0.15 * 10) / 10 + gearStats.skillCritChance;

  return {
    hp,
    baseDamageBoost,
    critChance,
    critMultiplier,
    evadeChance,
    bleedChance,
    bleedDamage,
    maxBleedStacks,
    skillCritChance,
  };
};
