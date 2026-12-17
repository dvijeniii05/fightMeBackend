import { activeHeroesRoute } from "./message_routes/activeHeroesRoute";
import { activeFightRoomsRoute } from "./message_routes/activeFightRoomsRoute";
import { closeRoomRoute } from "./message_routes/closeRoomRoute";
import { createBotRoomRoute } from "./message_routes/createBotRoomRoute";
import { createRoomRoute } from "./message_routes/createRoomRoute";
import { currentHpRoute } from "./message_routes/currentHpRoute";
import { joinRoomRoute } from "./message_routes/joinRoomRoute";
import { reconnectRoomRoute } from "./message_routes/reconnectRoomRoute";
import { commitDefenseRoute } from "./message_routes/commitDefenseRoute";
import { commitStrikeRoute } from "./message_routes/commitStrikeRoute";
import { combatEmoteRoute } from "./message_routes/combatEmote";
import {
  cancelPreparedFablePveRoom,
  readyFablePveRoom,
} from "../helpers/activateFablePveRoom";
import {
  braceFablePvp,
  commitFablePvpDefense,
  commitFablePvpPlan,
} from "../helpers/fablePvpCoordinator";
import {
  commitFableTurnDefense,
  commitFableTurnStrike,
  readyFableTurnRoom,
} from "../helpers/fableTurnCoordinator";
import {
  cancelDuelJoin,
  respondDuelJoin,
} from "../helpers/duelJoinRequests";
import {
  fableFightRoomsCache,
  fableTurnRoomsCache,
  userSockets,
} from "./socketCache";

export const messageRouter = async (
  server: Bun.Server,
  ws: Bun.ServerWebSocket<{
    heroId?: string;
  }>,
  message: any,
) => {
  const { type, ...rest } = message;
  console.log("MESSAGE_ROUTER_msg_type:", type);
  switch (type) {
    case "combatEmote":
      return combatEmoteRoute(ws, rest);
    case "createRoom":
      return createRoomRoute(server, ws, rest);
    case "closeRoom":
      return closeRoomRoute(server, ws, rest);
    case "joinRoom":
      return joinRoomRoute(server, ws, rest);
    case "createBotRoom":
      return createBotRoomRoute(server, ws, rest);
    case "encounterReady":
    case "cancelEncounter": {
      if (type === "encounterReady" && fableTurnRoomsCache.has(rest.roomId)) {
        readyFableTurnRoom(server, ws, rest.roomId);
        return;
      }
      const room = fableFightRoomsCache.get(rest.roomId);
      if (
        !room ||
        !ws.data.heroId ||
        userSockets.get(ws.data.heroId) !== ws ||
        room.players[0].id !== ws.data.heroId
      ) {
        ws.send(
          JSON.stringify({
            type: "encounterPreparationEnded",
            roomId: rest.roomId,
            reason: "unavailable",
          }),
        );
        return;
      }
      if (type === "cancelEncounter") {
        cancelPreparedFablePveRoom(room.id, "cancelled");
      } else {
        readyFablePveRoom(server, ws, room.id);
      }
      return;
    }
    case "reconnectRoom":
      return reconnectRoomRoute(server, ws, rest);
    case "activeFightRooms":
      return activeFightRoomsRoute(ws);
    case "activeHeroes":
      return activeHeroesRoute(server, ws, rest);
    case "currentHp":
      return currentHpRoute(ws, rest);
    case "commitStrike":
      return fableTurnRoomsCache.has(rest.roomId)
        ? commitFableTurnStrike(server, ws, rest)
        : commitStrikeRoute(server, ws, rest);
    case "commitDefense":
      return fableTurnRoomsCache.has(rest.roomId)
        ? commitFableTurnDefense(server, ws, rest)
        : commitDefenseRoute(server, ws, rest);
    case "joinResponse":
      return respondDuelJoin(server, ws, rest);
    case "joinCancel":
      return cancelDuelJoin(server, ws, rest);
    case "pvpCommitPlan":
      return commitFablePvpPlan(server, ws, rest);
    case "pvpBrace":
      return braceFablePvp(server, ws, rest);
    case "pvpCommitDefense":
      return commitFablePvpDefense(server, ws, rest);
    default:
      ws.send(JSON.stringify({ type: "error", message: "Unknown type" }));
  }
};
