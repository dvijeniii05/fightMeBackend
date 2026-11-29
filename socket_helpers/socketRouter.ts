import { activeHeroesRoute } from "./message_routes/activeHeroesRoute";
import { activeFightRoomsRoute } from "./message_routes/activeFightRoomsRoute";
import { createBotRoomRoute } from "./message_routes/createBotRoomRoute";
import { createRoomRoute } from "./message_routes/createRoomRoute";
import { currentHpRoute } from "./message_routes/currentHpRoute";
import { joinRoomRoute } from "./message_routes/joinRoomRoute";
import { reconnectRoomRoute } from "./message_routes/reconnectRoomRoute";
import { commitDefenseRoute } from "./message_routes/commitDefenseRoute";
import { commitStrikeRoute } from "./message_routes/commitStrikeRoute";
import { submitAttackRoute } from "./message_routes/submitAttackRoute";
import { submitBlockRoute } from "./message_routes/submitBlockRoute";
import { submitRoundRoute } from "./message_routes/submitRoundRoute";
import {
  cancelPreparedFablePveRoom,
  readyFablePveRoom,
} from "../helpers/activateFablePveRoom";
import {
  braceFablePvp,
  commitFablePvpDefense,
  commitFablePvpPlan,
} from "../helpers/fablePvpCoordinator";
import { fableFightRoomsCache, userSockets } from "./socketCache";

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
    case "createRoom":
      return createRoomRoute(server, ws, rest);
    case "joinRoom":
      return joinRoomRoute(server, ws, rest);
    case "createBotRoom":
      return createBotRoomRoute(server, ws, rest);
    case "encounterReady":
    case "cancelEncounter": {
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
    case "submitRound":
      return await submitRoundRoute(server, ws, rest);
    case "submitAttack":
      return submitAttackRoute(server, ws, rest);
    case "submitBlock":
      return await submitBlockRoute(server, ws, rest);
    case "activeHeroes":
      return activeHeroesRoute(server, ws, rest);
    case "currentHp":
      return currentHpRoute(ws, rest);
    case "commitStrike":
      return commitStrikeRoute(server, ws, rest);
    case "commitDefense":
      return commitDefenseRoute(server, ws, rest);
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
