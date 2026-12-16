import { deleteFightRoom } from "../drizzle/queries/fightRoom";
import {
  fableFightRoomsCache,
  fablePvpRoomsCache,
  fableTurnRoomsCache,
  fightRoomsCache,
  userRoomsCache,
  userSockets,
} from "../socket_helpers/socketCache";
import type { RoomClosedMessage } from "../types/fableDuelProtocol";
import type { RoomType } from "../types/roomType";
import {
  cancelPendingJoinForRoom,
  publishActiveFightRooms,
} from "./duelJoinRequests";

export const isWaitingPvpRoom = (
  room: RoomType | undefined,
): room is RoomType => Boolean(room && room.isPvp && room.status === "waiting");

export const findWaitingPvpRoomByCreator = (
  heroId: string,
): RoomType | undefined => {
  const mappedId = userRoomsCache.get(heroId)?.id;
  if (mappedId) {
    const mappedRoom = fightRoomsCache.get(mappedId);
    if (isWaitingPvpRoom(mappedRoom) && mappedRoom.creator.heroId === heroId) {
      return mappedRoom;
    }
  }

  for (const room of fightRoomsCache.values()) {
    if (isWaitingPvpRoom(room) && room.creator.heroId === heroId) {
      return room;
    }
  }

  return undefined;
};

export const hasActiveNonWaitingRoom = (heroId: string): boolean => {
  const mapping = userRoomsCache.get(heroId);
  if (!mapping) return false;

  const pveRoom = fableFightRoomsCache.get(mapping.id);
  if (pveRoom) {
    if (pveRoom.status !== "finished") return true;
    userRoomsCache.delete(heroId);
    return false;
  }

  const turnRoom = fableTurnRoomsCache.get(mapping.id);
  if (turnRoom) {
    if (turnRoom.status !== "finished") return true;
    userRoomsCache.delete(heroId);
    return false;
  }

  const pvpRoom = fablePvpRoomsCache.get(mapping.id);
  if (pvpRoom) {
    if (pvpRoom.status !== "finished") return true;
    userRoomsCache.delete(heroId);
    return false;
  }

  const listedRoom = fightRoomsCache.get(mapping.id);
  if (listedRoom) {
    if (listedRoom.status === "active") return true;
    if (isWaitingPvpRoom(listedRoom)) return false;
    userRoomsCache.delete(heroId);
    return false;
  }

  userRoomsCache.delete(heroId);
  return false;
};

export const closeWaitingPvpRoom = (
  server: Bun.Server | null,
  roomId: string,
  options?: { publish?: boolean; deleteFromDb?: boolean },
): boolean => {
  const room = fightRoomsCache.get(roomId);
  if (!isWaitingPvpRoom(room)) return false;

  cancelPendingJoinForRoom(room, "unavailable");
  fightRoomsCache.delete(room.id);

  const creatorId = room.creator.heroId;
  if (userRoomsCache.get(creatorId)?.id === room.id) {
    userRoomsCache.delete(creatorId);
  }
  for (const player of room.players) {
    if (userRoomsCache.get(player.id)?.id === room.id) {
      userRoomsCache.delete(player.id);
    }
  }

  const creatorSocket = userSockets.get(creatorId);
  creatorSocket?.unsubscribe(room.id);
  const closedMessage: RoomClosedMessage = {
    type: "roomClosed",
    roomId: room.id,
  };
  creatorSocket?.send(JSON.stringify(closedMessage));

  if (options?.deleteFromDb !== false) {
    void deleteFightRoom(room.id).catch(error =>
      console.error("Failed to delete waiting PvP room", room.id, error),
    );
  }

  if (server && options?.publish !== false) {
    publishActiveFightRooms(server);
  }

  return true;
};

export const closeWaitingPvpRoomForHero = (
  server: Bun.Server | null,
  heroId: string,
  options?: { publish?: boolean; deleteFromDb?: boolean },
): boolean => {
  const matchingIds: string[] = [];
  for (const room of fightRoomsCache.values()) {
    if (isWaitingPvpRoom(room) && room.creator.heroId === heroId) {
      matchingIds.push(room.id);
    }
  }

  let closedAny = false;
  for (const roomId of matchingIds) {
    if (
      closeWaitingPvpRoom(server, roomId, {
        publish: false,
        deleteFromDb: options?.deleteFromDb,
      })
    ) {
      closedAny = true;
    }
  }

  if (closedAny && server && options?.publish !== false) {
    publishActiveFightRooms(server);
  }

  return closedAny;
};
