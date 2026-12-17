import type { FablePvpRoomType, FableTurnRoomType } from "../../types/roomType";
import {
  fablePvpRoomsCache,
  fableTurnRoomsCache,
  userRoomsCache,
  userSockets,
} from "../socketCache";

const emoteIds = ["laugh", "cry", "rage", "clown"] as const;
type CombatEmoteRequest = {
  type: "combatEmote";
  roomId: string;
  emoteId: (typeof emoteIds)[number];
};
type CombatEmoteEvent = CombatEmoteRequest & { senderId: string };
const lastSent = new WeakMap<FablePvpRoomType | FableTurnRoomType, Map<string, number>>();

export function combatEmoteRoute(
  ws: Bun.ServerWebSocket<{ heroId?: string }>,
  payload: Record<string, unknown>,
) {
  const senderId = ws.data.heroId;
  if (!senderId || userSockets.get(senderId) !== ws) return;
  const mapping = userRoomsCache.get(senderId);
  if (!mapping?.isPvp || mapping.id !== payload.roomId) return;
  const room = fableTurnRoomsCache.get(mapping.id) ?? fablePvpRoomsCache.get(mapping.id);
  if (
    !room?.isPvp || room.status !== "active" || room.matchResult ||
    !room.players.some(player => player.id === senderId)
  ) return;

  const emoteId = emoteIds.find(id => id === payload.emoteId);
  if (!emoteId) return;
  const now = Date.now();
  const timestamps = lastSent.get(room) ?? new Map<string, number>();
  const previous = timestamps.get(senderId);
  if (previous !== undefined && now - previous < 5000) return;
  timestamps.set(senderId, now);
  lastSent.set(room, timestamps);

  const event: CombatEmoteEvent = { type: "combatEmote", roomId: room.id, senderId, emoteId };
  const message = JSON.stringify(event);
  for (const player of room.players) {
    if (userRoomsCache.get(player.id)?.id === room.id) {
      userSockets.get(player.id)?.send(message);
    }
  }
}