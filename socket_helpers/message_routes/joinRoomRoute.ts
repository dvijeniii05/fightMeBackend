import { selectHero } from "../../drizzle/queries/hero";
import { isValidSkillLoadout } from "../../constants/skills";
import { calculateStatsHelper } from "../../helpers/calculateStatsHelper";
import {
  hasPendingJoin,
  publishActiveFightRooms,
  requestDuelJoin,
} from "../../helpers/duelJoinRequests";
import {
  closeWaitingPvpRoomForHero,
  hasActiveNonWaitingRoom,
} from "../../helpers/waitingPvpRoom";
import { fightRoomsCache, userSockets } from "../socketCache";

export const joinRoomRoute = async (
  server: Bun.Server,
  ws: Bun.ServerWebSocket<{
    heroId?: string;
  }>,
  parsedMessage: {
    heroId: string;
    roomId: string;
  },
) => {
  console.log("JOINING_ROOM");

  try {
    if (
      ws.data.heroId !== parsedMessage.heroId ||
      userSockets.get(parsedMessage.heroId) !== ws ||
      hasActiveNonWaitingRoom(parsedMessage.heroId) ||
      hasPendingJoin(parsedMessage.heroId)
    ) {
      return;
    }

    const hero = await selectHero(parsedMessage.heroId);
    if (!hero) {
      console.log("NO_HERO_FOUND");
      return;
    }

    if (
      userSockets.get(parsedMessage.heroId) !== ws ||
      hasActiveNonWaitingRoom(parsedMessage.heroId) ||
      hasPendingJoin(parsedMessage.heroId)
    ) {
      return;
    }

    const selectedRoom = fightRoomsCache.get(parsedMessage.roomId);
    if (!selectedRoom) {
      console.log("NO_ROOM_FOR_THIS_USER");
      return;
    }

    if (
      !selectedRoom.isPvp ||
      selectedRoom.status !== "waiting" ||
      selectedRoom.players.length !== 1 ||
      selectedRoom.joinPending ||
      selectedRoom.creator.heroId === parsedMessage.heroId
    ) {
      ws.send(
        JSON.stringify({
          type: "error",
          message: "Room is not open for joining.",
        }),
      );
      return;
    }

    const { hp: calcHp, ...calcStats } = calculateStatsHelper(hero);
    const closedOwnWaitingRoom = closeWaitingPvpRoomForHero(
      server,
      parsedMessage.heroId,
      { publish: false },
    );

    // The creator accepts or declines; the duel starts only on acceptance.
    const requested = requestDuelJoin(server, selectedRoom, {
      id: parsedMessage.heroId,
      name: hero.nickname,
      avatar: hero.avatar,
      hp: calcHp,
      maxHp: calcHp,
      stats: calcStats,
      lvl: hero.lvl,
      exp: hero.exp,
      statsPoints: hero.statsPoints,
      items: hero.items?.filter(item => item.equipped) ?? [],
      souls: hero.souls ?? 0,
      shardsA: hero.shardsA ?? 0,
      shardsB: hero.shardsB ?? 0,
      shardsC: hero.shardsC ?? 0,
      history: {
        win: 0,
        loss: 0,
      },
      skillLoadout: isValidSkillLoadout(
        hero.skillLoadout,
        hero.lvl,
        hero.criticalStrikes,
      )
        ? hero.skillLoadout
        : undefined,
      criticalStrikes: hero.criticalStrikes,
    });
    if (!requested && closedOwnWaitingRoom) {
      publishActiveFightRooms(server);
    }
  } catch (err) {
    console.log("BAD_ERROR_500", err);
  }
};
