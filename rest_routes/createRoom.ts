import { randomUUIDv7, type BunRequest } from "bun";
import { insertFightRoom } from "../drizzle/queries/fightRoom";
import { selectHero } from "../drizzle/queries/hero";
import { calculateStatsHelper } from "../helpers/calculateStatsHelper";
import { hasPendingJoin } from "../helpers/duelJoinRequests";
import {
  findWaitingPvpRoomByCreator,
  hasActiveNonWaitingRoom,
} from "../helpers/waitingPvpRoom";
import { isValidSkillLoadout } from "../constants/skills";

export const createRoom = async (
  req: BunRequest<"/fight/createRoom/:heroId">,
) => {
  const { heroId } = req.params;
  const roomId = randomUUIDv7();
  console.log("CREATE_ROOM_FUNC", heroId);

  if (findWaitingPvpRoomByCreator(heroId)) {
    return Response.json(
      {
        code: "PVP_ROOM_ALREADY_EXISTS",
        message: "You already have an open duel room.",
      },
      { status: 409 },
    );
  }

  if (hasActiveNonWaitingRoom(heroId) || hasPendingJoin(heroId)) {
    return Response.json(
      {
        code: "ALREADY_IN_ROOM",
        message: "You are already in a duel.",
      },
      { status: 409 },
    );
  }

  try {
    const hero = await selectHero(heroId);
    if (hero) {
      if (
        !isValidSkillLoadout(hero.skillLoadout, hero.lvl, hero.criticalStrikes)
      ) {
        return Response.json(
          { message: "Invalid or locked skill loadout" },
          { status: 400 },
        );
      }

      const caclStats = calculateStatsHelper(hero);

      await insertFightRoom({
        roomId,
        playerOneCalcStats: caclStats,
        playerOne: heroId,
        createdAt: Date.now(),
      });
      console.log(`Room ${roomId} created`);
      return Response.json({ roomId: roomId }, { status: 200 });
    } else {
      console.log("NO_HERO_FOUND");
    }
  } catch (err) {
    console.log("CREATE_ROOM_ERROR", err);
    return Response.json(
      { message: `ERROR: Failed to create room foor ${heroId}` },
      { status: 502 },
    );
  }
};
