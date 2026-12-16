import { selectHero } from "../../drizzle/queries/hero";
import { deleteFightRoom } from "../../drizzle/queries/fightRoom";
import { isValidSkillLoadout } from "../../constants/skills";
import { calculateStatsHelper } from "../../helpers/calculateStatsHelper";
import { sendFablePvpSnapshot } from "../../helpers/fablePvpCoordinator";
import { sendFableReconnectSnapshot } from "../../helpers/sendFableReconnectSnapshot";
import {
  hasPendingJoin,
  publishActiveFightRooms,
} from "../../helpers/duelJoinRequests";
import {
  findWaitingPvpRoomByCreator,
  hasActiveNonWaitingRoom,
} from "../../helpers/waitingPvpRoom";
import type { RoomType } from "../../types/roomType";
import {
  fightRoomsCache,
  userRoomsCache,
  userSockets,
} from "../socketCache";

const cleanupUnusedRoom = (roomId: string) => {
  void deleteFightRoom(roomId).catch(error =>
    console.error("Failed to delete unused PvP room", roomId, error),
  );
};

export const createRoomRoute = async (
  server: Bun.Server,
  ws: Bun.ServerWebSocket<{
    heroId?: string;
  }>,
  parsedMessage: {
    heroId: string;
    roomId: string;
  },
) => {
  console.log("CREATING_ROOM");

  try {
    if (
      ws.data.heroId !== parsedMessage.heroId ||
      userSockets.get(parsedMessage.heroId) !== ws
    )
      return;

    if (hasPendingJoin(parsedMessage.heroId)) {
      cleanupUnusedRoom(parsedMessage.roomId);
      return;
    }

    if (
      sendFablePvpSnapshot(ws, parsedMessage.heroId) ||
      sendFableReconnectSnapshot(ws, parsedMessage.heroId) ||
      hasActiveNonWaitingRoom(parsedMessage.heroId)
    ) {
      cleanupUnusedRoom(parsedMessage.roomId);
      return;
    }

    const existingWaitingRoom = findWaitingPvpRoomByCreator(
      parsedMessage.heroId,
    );
    if (existingWaitingRoom) {
      if (existingWaitingRoom.id !== parsedMessage.roomId) {
        cleanupUnusedRoom(parsedMessage.roomId);
      }
      ws.send(
        JSON.stringify({
          type: "personal_room_update",
          data: existingWaitingRoom,
        }),
      );
      ws.send(
        JSON.stringify({
          type: "error",
          message: "You already have an open duel room.",
        }),
      );
      return;
    }

    const hero = await selectHero(parsedMessage.heroId);
    console.log("Hero", hero);
    if (hero) {
      if (
        userSockets.get(parsedMessage.heroId) !== ws ||
        hasPendingJoin(parsedMessage.heroId) ||
        hasActiveNonWaitingRoom(parsedMessage.heroId)
      ) {
        cleanupUnusedRoom(parsedMessage.roomId);
        return;
      }

      const concurrentWaitingRoom = findWaitingPvpRoomByCreator(
        parsedMessage.heroId,
      );
      if (concurrentWaitingRoom) {
        if (concurrentWaitingRoom.id !== parsedMessage.roomId) {
          cleanupUnusedRoom(parsedMessage.roomId);
        }
        ws.send(
          JSON.stringify({
            type: "personal_room_update",
            data: concurrentWaitingRoom,
          }),
        );
        ws.send(
          JSON.stringify({
            type: "error",
            message: "You already have an open duel room.",
          }),
        );
        return;
      }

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
        pvpMode: "turns",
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

      publishActiveFightRooms(server);
    } else {
      console.log("NO_HERO_FOUND");
    }
  } catch (err) {
    console.log("BAD_ERROR_500");
  }
};
