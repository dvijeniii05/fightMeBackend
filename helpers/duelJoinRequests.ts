import { JOIN_REQUEST_WINDOW_MS } from "../constants/combatTiming";
import {
  fightRoomsCache,
  userRoomsCache,
  userSockets,
} from "../socket_helpers/socketCache";
import { topic } from "../socket_helpers/socketTopics";
import type {
  JoinCancelMessage,
  JoinRequestEndReason,
  JoinRequestEndedMessage,
  JoinRequestMessage,
  JoinRequestPendingMessage,
  JoinResponseMessage,
} from "../types/fableDuelProtocol";
import type { Player, RoomType } from "../types/roomType";
import { startFablePvpRoom } from "./fablePvpCoordinator";
import { startFableTurnRoom } from "./fableTurnCoordinator";

type FightSocket = Bun.ServerWebSocket<{ heroId?: string }>;
type Payload<T> = Omit<T, "type">;

type PendingJoin = {
  challenger: Player;
  timer: ReturnType<typeof setTimeout>;
};

// One pending challenger per waiting room; the room is locked until answered.
const pendingByRoom = new Map<string, PendingJoin>();
const pendingRoomByChallenger = new Map<string, string>();

const send = (heroId: string, message: unknown) =>
  userSockets.get(heroId)?.send(JSON.stringify(message));

const ownsSocket = (ws: FightSocket, heroId: string) =>
  ws.data.heroId === heroId && userSockets.get(heroId) === ws;

export const publishActiveFightRooms = (server: Bun.Server) =>
  server.publish(
    topic.activeFightRooms,
    JSON.stringify({
      type: topic.activeFightRooms,
      rooms: Array.from(fightRoomsCache.values()),
    }),
  );

export const hasPendingJoin = (heroId: string) =>
  pendingRoomByChallenger.has(heroId);

export const cancelPendingJoinForRoom = (
  room: RoomType,
  reason: JoinRequestEndReason,
) => Boolean(endJoinRequest(room, reason));

const endJoinRequest = (
  room: RoomType,
  reason: JoinRequestEndReason,
) => {
  const pending = pendingByRoom.get(room.id);
  if (!pending) return null;
  clearTimeout(pending.timer);
  pendingByRoom.delete(room.id);
  pendingRoomByChallenger.delete(pending.challenger.id);
  room.joinPending = false;

  const ended: JoinRequestEndedMessage = {
    type: "joinRequestEnded",
    roomId: room.id,
    reason,
  };
  send(room.creator.heroId, ended);
  send(pending.challenger.id, ended);
  return pending;
};

export const requestDuelJoin = (
  server: Bun.Server,
  room: RoomType,
  challenger: Player,
) => {
  if (pendingByRoom.has(room.id) || hasPendingJoin(challenger.id)) return false;

  const timer = setTimeout(() => {
    endJoinRequest(room, "expired");
    publishActiveFightRooms(server);
  }, JOIN_REQUEST_WINDOW_MS);
  pendingByRoom.set(room.id, { challenger, timer });
  pendingRoomByChallenger.set(challenger.id, room.id);
  room.joinPending = true;

  const request: JoinRequestMessage = {
    type: "joinRequest",
    roomId: room.id,
    challenger: {
      heroId: challenger.id,
      nickname: challenger.name,
      level: challenger.lvl,
    },
    windowMs: JOIN_REQUEST_WINDOW_MS,
  };
  send(room.creator.heroId, request);

  const pending: JoinRequestPendingMessage = {
    type: "joinRequestPending",
    roomId: room.id,
    creator: {
      heroId: room.creator.heroId,
      nickname: room.creator.nickname,
      level: room.creator.level,
    },
    windowMs: JOIN_REQUEST_WINDOW_MS,
  };
  send(challenger.id, pending);
  publishActiveFightRooms(server);
  return true;
};

export const respondDuelJoin = (
  server: Bun.Server,
  ws: FightSocket,
  payload: Payload<JoinResponseMessage>,
) => {
  const room = fightRoomsCache.get(payload.roomId);
  if (
    !room ||
    room.creator.heroId !== payload.heroId ||
    !ownsSocket(ws, payload.heroId) ||
    !pendingByRoom.has(room.id)
  ) {
    return;
  }

  const challengerId = pendingByRoom.get(room.id)!.challenger.id;
  const challengerAvailable =
    userSockets.has(challengerId) &&
    !userRoomsCache.has(challengerId) &&
    room.status === "waiting" &&
    room.players.length === 1;
  const reason: JoinRequestEndReason = !payload.accept
    ? "declined"
    : challengerAvailable
      ? "accepted"
      : "unavailable";
  const pending = endJoinRequest(room, reason);

  if (pending && reason === "accepted") {
    room.players.push(pending.challenger);
    fightRoomsCache.delete(room.id);
    if (room.pvpMode === "brace") {
      startFablePvpRoom(server, room);
    } else {
      startFableTurnRoom(server, room);
    }
  }
  publishActiveFightRooms(server);
};

export const cancelDuelJoin = (
  server: Bun.Server,
  ws: FightSocket,
  payload: Payload<JoinCancelMessage>,
) => {
  const room = fightRoomsCache.get(payload.roomId);
  if (
    !room ||
    !ownsSocket(ws, payload.heroId) ||
    pendingByRoom.get(room.id)?.challenger.id !== payload.heroId
  ) {
    return;
  }
  endJoinRequest(room, "cancelled");
  publishActiveFightRooms(server);
};
