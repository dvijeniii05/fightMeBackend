import { selectHero } from "../../drizzle/queries/hero";
import { isValidSkillLoadout } from "../../constants/skills";
import { calculateStatsHelper } from "../../helpers/calculateStatsHelper";
import { startFablePvpRoom } from "../../helpers/fablePvpCoordinator";
import { startFablePressRoom } from "../../helpers/fablePressCoordinator";
import { fightRoomsCache, userRoomsCache, userSockets } from "../socketCache";
import { topic } from "../socketTopics";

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
      userRoomsCache.has(parsedMessage.heroId)
    ) {
      return;
    }

    const hero = await selectHero(parsedMessage.heroId);
    if (!hero) {
      console.log("NO_HERO_FOUND");
      return;
    }

    const selectedRoom = fightRoomsCache.get(parsedMessage.roomId);
    if (!selectedRoom) {
      console.log("NO_ROOM_FOR_THIS_USER");
      return;
    }

    if (
      selectedRoom.status !== "waiting" ||
      selectedRoom.players.length !== 1 ||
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
    selectedRoom.players.push({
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

    // Joined duels leave the legacy cache and run the creator's chosen Fable PvP mode.
    fightRoomsCache.delete(selectedRoom.id);
    if (selectedRoom.pvpMode === "press") {
      startFablePressRoom(server, selectedRoom);
    } else {
      startFablePvpRoom(server, selectedRoom);
    }

    server.publish(
      topic.activeFightRooms,
      JSON.stringify({
        type: topic.activeFightRooms,
        rooms: Array.from(fightRoomsCache.values()),
      }),
    );
  } catch (err) {
    console.log("BAD_ERROR_500", err);
  }
};
