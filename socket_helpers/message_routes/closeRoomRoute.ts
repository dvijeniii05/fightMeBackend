import {
  closeWaitingPvpRoom,
  isWaitingPvpRoom,
} from "../../helpers/waitingPvpRoom";
import type { CloseRoomMessage } from "../../types/fableDuelProtocol";
import { fightRoomsCache, userSockets } from "../socketCache";

export const closeRoomRoute = (
  server: Bun.Server,
  ws: Bun.ServerWebSocket<{
    heroId?: string;
  }>,
  parsedMessage: Omit<CloseRoomMessage, "type">,
) => {
  if (
    !parsedMessage.heroId ||
    !parsedMessage.roomId ||
    ws.data.heroId !== parsedMessage.heroId ||
    userSockets.get(parsedMessage.heroId) !== ws
  ) {
    return;
  }

  const room = fightRoomsCache.get(parsedMessage.roomId);
  if (!isWaitingPvpRoom(room) || room.creator.heroId !== parsedMessage.heroId) {
    return;
  }

  closeWaitingPvpRoom(server, room.id, { publish: true });
};
