import { type BunRequest } from "bun";
import { selectHero, updateHeroStats } from "../drizzle/queries/hero";
import { activeHeroesCache } from "../socket_helpers/socketCache";
import { calculateStatsHelper } from "../helpers/calculateStatsHelper";

const STAT_KEYS = [
  "strength",
  "mastery",
  "agility",
  "health",
  "knowledge",
] as const;

const isValidStatValue = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= 100;

export const updateHeroStatsRoute = async (
  req: BunRequest<"/user/updateHeroStats/:heroId">,
) => {
  if (req.method !== "PUT") {
    return new Response(null, { status: 405, headers: { Allow: "PUT" } });
  }

  const { heroId } = req.params;

  try {
    const body: unknown = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return Response.json(
        { code: "INVALID_BODY", message: "Request body must be JSON." },
        { status: 400 },
      );
    }

    const record = body as Record<string, unknown>;
    const freeStats = record.freeStats;
    if (
      typeof freeStats !== "number" ||
      !Number.isInteger(freeStats) ||
      freeStats < 0
    ) {
      return Response.json(
        { code: "INVALID_STATS", message: "Invalid freeStats value." },
        { status: 400 },
      );
    }

    for (const key of STAT_KEYS) {
      if (!isValidStatValue(record[key])) {
        return Response.json(
          { code: "INVALID_STATS", message: `Invalid ${key} value.` },
          { status: 400 },
        );
      }
    }

    const hero = await selectHero(heroId);
    if (!hero || !hero.stats) {
      return Response.json(
        { code: "HERO_NOT_FOUND", message: "Hero not found." },
        { status: 404 },
      );
    }

    const nextStats = {
      strength: record.strength as number,
      mastery: record.mastery as number,
      agility: record.agility as number,
      health: record.health as number,
      knowledge: record.knowledge as number,
    };

    let spentPoints = 0;
    for (const key of STAT_KEYS) {
      const delta = nextStats[key] - hero.stats[key];
      if (delta < 0) {
        return Response.json(
          { code: "INVALID_STATS", message: `Cannot decrease ${key}.` },
          { status: 400 },
        );
      }
      spentPoints += delta;
    }

    if (spentPoints !== hero.statsPoints - freeStats) {
      return Response.json(
        {
          code: "INVALID_STATS",
          message: "Stat allocation does not match available points.",
        },
        { status: 400 },
      );
    }

    await updateHeroStats({
      ownerId: heroId,
      ...nextStats,
      freeStats,
    });

    const { hp: maxHp } = calculateStatsHelper({
      stats: nextStats,
      items: hero.items ?? [],
    });
    const activeHero = activeHeroesCache.get(heroId);
    if (activeHero) {
      activeHeroesCache.set(heroId, {
        ...activeHero,
        maxHp,
      });
    }

    return Response.json({ status: 200 });
  } catch (err: any) {
    console.log("Error updating hero stats", err);
    return Response.json(
      { message: `ERROR: hero stats update failed` },
      { status: 500 },
    );
  }
};
