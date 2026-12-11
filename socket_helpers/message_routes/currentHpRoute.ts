import { activeHeroesCache, userSockets } from "../socketCache";
import { calculateRegenRate } from "../../helpers/calculateRegenRate";

const hpRegenIntervals = new Map<string, ReturnType<typeof setInterval>>();

const clearHpInterval = (
  heroId: string,
  expected?: ReturnType<typeof setInterval>,
) => {
  const existing = hpRegenIntervals.get(heroId);
  if (!existing) return;
  if (expected && existing !== expected) return;
  clearInterval(existing);
  hpRegenIntervals.delete(heroId);
};

export const currentHpRoute = async (
  ws: Bun.ServerWebSocket<{
    heroId?: string;
  }>,
  parsedMessage: {
    heroId?: string;
  },
) => {
  try {
    const heroId = ws.data.heroId;
    if (
      !heroId ||
      (parsedMessage?.heroId !== undefined &&
        parsedMessage.heroId !== heroId) ||
      userSockets.get(heroId) !== ws
    ) {
      return;
    }

    const hero = activeHeroesCache.get(heroId);
    if (!hero) return;

    clearHpInterval(heroId);

    const interval = setInterval(() => {
      if (userSockets.get(heroId) !== ws) {
        clearHpInterval(heroId, interval);
        return;
      }

      // Re-read from cache each tick to pick up updates (e.g. maxHp changes)
      const currentHero = activeHeroesCache.get(heroId);
      if (!currentHero) {
        clearHpInterval(heroId, interval);
        return;
      }

      if (currentHero.currHp < currentHero.maxHp) {
        const regenPerTick = calculateRegenRate(currentHero.maxHp);
        currentHero.currHp = Math.round(
          Math.min(currentHero.currHp + regenPerTick, currentHero.maxHp),
        );
      }

      try {
        ws.send(
          JSON.stringify({
            type: "current_hp",
            data: {
              maxHp: currentHero.maxHp,
              currHp: currentHero.currHp,
            },
          }),
        );
      } catch {
        clearHpInterval(heroId, interval);
      }
    }, 2000);

    hpRegenIntervals.set(heroId, interval);
  } catch (err) {}
};
