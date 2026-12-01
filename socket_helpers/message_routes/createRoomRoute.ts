import { selectHero } from "../../drizzle/queries/hero";
import { isValidSkillLoadout } from "../../constants/skills";
import { calculateStatsHelper } from "../../helpers/calculateStatsHelper";
import { sendFablePvpSnapshot } from "../../helpers/fablePvpCoordinator";
import { sendFableReconnectSnapshot } from "../../helpers/sendFableReconnectSnapshot";
import { hasPendingJoin } from "../../helpers/duelJoinRequests";
import type { PvpMode } from "../../types/fableDuelProtocol";
import type { RoomType } from "../../types/roomType";
import {
  fableTurnRoomsCache,
  fightRoomsCache,
  userRoomsCache,
  userSockets,
} from "../socketCache";
import { topic } from "../socketTopics";

export const createRoomRoute = async (
  server: Bun.Server,
  ws: Bun.ServerWebSocket<{
    heroId?: string;
  }>,
  parsedMessage: {
    heroId: string;
    roomId: string;
    pvpMode?: PvpMode;
  },
) => {
  console.log("CREATING_ROOM");
  // Get userInfo from DB OR via socket?? (DB is safer)
  // Populate required fields in a const
  // Create a rom in rooms.MAP object

  try {
    if (
      ws.data.heroId !== parsedMessage.heroId ||
      userSockets.get(parsedMessage.heroId) !== ws ||
      hasPendingJoin(parsedMessage.heroId)
    )
      return;
    if (sendFablePvpSnapshot(ws, parsedMessage.heroId)) return;
    const existingRoomId = userRoomsCache.get(parsedMessage.heroId)?.id;
    if (
      existingRoomId &&
      fableTurnRoomsCache.has(existingRoomId) &&
      sendFableReconnectSnapshot(ws, parsedMessage.heroId)
    )
      return;
    const hero = await selectHero(parsedMessage.heroId);
    console.log("Hero", hero);
    if (hero) {
      const { hp: calcHp, ...calcStats } = calculateStatsHelper(hero);
      console.log("CALC_STATS", calcStats);

      const room: RoomType = {
        id: parsedMessage.roomId,
        status: "waiting",
        createdAt: new Date(),
        startTime: 0,
        turnTimeLimit: 60, //seconds. Maybe should be an enum?
        creator: {
          heroId: parsedMessage.heroId,
          nickname: hero.nickname,
          level: hero.lvl,
        },
        currentRound: 1,
        players: [
          {
            id: parsedMessage.heroId,
            name: hero.nickname,
            avatar: hero.avatar,
            hp: calcHp,
            maxHp: calcHp,
            stats: calcStats,
            history: {
              // Need to add to Hero DB object
              win: 0,
              loss: 0,
            },
            lvl: hero.lvl,
            exp: hero.exp,
            statsPoints: hero.statsPoints,
            souls: hero.souls ?? 0,
            shardsA: hero.shardsA ?? 0,
            shardsB: hero.shardsB ?? 0,
            shardsC: hero.shardsC ?? 0,
            items: hero.items ?? [],
            skillLoadout: isValidSkillLoadout(
              hero.skillLoadout,
              hero.lvl,
              hero.criticalStrikes,
            )
              ? hero.skillLoadout
              : undefined,
            criticalStrikes: hero.criticalStrikes,
          },
        ],
        isPvp: true,
        pvpMode: parsedMessage.pvpMode === "turns" ? "turns" : "brace",
        rounds: [],
      };

      fightRoomsCache.set(parsedMessage.roomId, room);
      userRoomsCache.set(parsedMessage.heroId, {
        id: parsedMessage.roomId,
        isPvp: true,
        heroName: hero.nickname,
        heroLvl: hero.lvl,
        heroId: parsedMessage.heroId,
      });

      ws.subscribe(parsedMessage.roomId);
      console.log("FIGHT_ROOMS", fightRoomsCache);

      ws.send(
        JSON.stringify({
          type: "personal_room_update",
          data: room,
        }),
      );

      const roomsArray = Array.from(fightRoomsCache.values());
      // console.log("FIGHT_ROOMS_ARRAY", roomsArray);

      server.publish(
        topic.activeFightRooms,
        JSON.stringify({
          type: topic.activeFightRooms,
          rooms: roomsArray,
        }),
      );
    } else {
      console.log("NO_HERO_FOUND");
    }
  } catch (err) {
    console.log("BAD_ERROR_500");
  }
};
