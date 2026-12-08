import type { FablePlayer } from "../types/roomType";

type BleedTarget = Pick<FablePlayer, "hp" | "bleed">;
type BleedSource = Pick<FablePlayer, "id" | "stats">;

export const getBleedTickDamage = (bleed: NonNullable<FablePlayer["bleed"]>) =>
  Math.max(1, Math.round(bleed.damagePerStack * bleed.stacks));

// Rolled by the attacker whenever its strike deals damage, like a crit.
export const rollBleedChance = (bleedChance: number) =>
  Math.random() * 100 < bleedChance;

// Returns the new stack count, or null when the target was already at max stacks.
export const applyBleedStack = (target: BleedTarget, source: BleedSource) => {
  const maxStacks = source.stats.maxBleedStacks;
  const previousStacks = target.bleed?.stacks ?? 0;
  target.bleed = {
    stacks: Math.min(maxStacks, previousStacks + 1),
    maxStacks,
    damagePerStack: source.stats.bleedDamage,
    appliedBy: source.id,
  };
  return target.bleed.stacks > previousStacks ? target.bleed.stacks : null;
};

// Ticks once after the bleeding fighter defends; stacks last until the fight ends. Returns the HP actually lost.
export const tickBleed = (target: BleedTarget) => {
  const bleed = target.bleed;
  if (!bleed || target.hp <= 0) return null;

  const damage = Math.min(target.hp, getBleedTickDamage(bleed));
  target.hp -= damage;
  return { damage, stacks: bleed.stacks };
};
