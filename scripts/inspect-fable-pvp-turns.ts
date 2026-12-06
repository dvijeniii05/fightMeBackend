import assert from "node:assert/strict";
import {
  DUEL_COUNTDOWN_MS,
  INTER_ROUND_PAUSE_MS,
  JOIN_REQUEST_WINDOW_MS,
  WINDUP_MS,
} from "../constants/combatTiming";
import {
  cancelDuelJoin,
  requestDuelJoin,
  respondDuelJoin,
} from "../helpers/duelJoinRequests";
import {
  commitFableTurnDefense,
  commitFableTurnStrike,
  inspectFableTurnTimers,
  readyFableTurnRoom,
} from "../helpers/fableTurnCoordinator";
import { sendFableReconnectSnapshot } from "../helpers/sendFableReconnectSnapshot";
import {
  fableTurnRoomsCache,
  fightRoomsCache,
  userRoomsCache,
  userSockets,
} from "../socket_helpers/socketCache";
import type { Player, RoomType } from "../types/roomType";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const createPlayer = (id: string): Player => ({
  id,
  name: id,
  hp: 10_000,
  maxHp: 10_000,
  stats: {
    baseDamageBoost: 100,
    critChance: 0,
    critMultiplier: 2,
    evadeChance: 0,
    bleedChance: 0,
    bleedDamage: 0,
    maxBleedStacks: 3,
    skillCritChance: 0,
  },
  history: { win: 0, loss: 0 },
  lvl: 1,
  exp: 0,
  statsPoints: 0,
  souls: 0,
  shardsA: 0,
  shardsB: 0,
  shardsC: 0,
  items: [],
});

const roomId = "pvp-turns-room";
const published: any[] = [];
const inbox: Record<string, any[]> = { a: [], b: [], c: [] };
const makeSocket = (heroId: "a" | "b" | "c") =>
  ({
    data: { heroId },
    send: (message: string) => inbox[heroId].push(JSON.parse(message)),
    subscribe: () => undefined,
  }) as unknown as Bun.ServerWebSocket<{ heroId?: string }>;
const ws = { a: makeSocket("a"), b: makeSocket("b"), c: makeSocket("c") };
for (const heroId of ["a", "b", "c"] as const) userSockets.set(heroId, ws[heroId]);
const server = {
  publish: (_topic: string, message: string) => {
    published.push(JSON.parse(message));
    return 1;
  },
} as unknown as Bun.Server;

const room: RoomType = {
  id: roomId,
  status: "waiting",
  createdAt: new Date(0),
  startTime: 0,
  turnTimeLimit: 60,
  creator: { heroId: "a", nickname: "a", level: 1 },
  currentRound: 1,
  players: [createPlayer("a")],
  rounds: [],
  isPvp: true,
  pvpMode: "turns",
};
fightRoomsCache.set(roomId, room);
userRoomsCache.set("a", { id: roomId, isPvp: true });

// c requests, then cancels; b requests and is declined; b requests again and is accepted.
assert.equal(requestDuelJoin(server, room, createPlayer("c")), true);
assert.equal(room.joinPending, true);
assert.equal(inbox.a.at(-1).type, "joinRequest");
assert.deepEqual(inbox.a.at(-1).challenger, { heroId: "c", nickname: "c", level: 1 });
assert.equal(inbox.a.at(-1).windowMs, JOIN_REQUEST_WINDOW_MS);
assert.equal(inbox.c.at(-1).type, "joinRequestPending");
assert.equal(requestDuelJoin(server, room, createPlayer("b")), false);

cancelDuelJoin(server, ws.c, { roomId, heroId: "c" });
assert.equal(room.joinPending, false);
assert.equal(inbox.a.at(-1).reason, "cancelled");
assert.equal(inbox.c.at(-1).reason, "cancelled");

assert.equal(requestDuelJoin(server, room, createPlayer("b")), true);
respondDuelJoin(server, ws.b, { roomId, heroId: "b", accept: true });
assert.equal(room.joinPending, true);
respondDuelJoin(server, ws.a, { roomId, heroId: "a", accept: false });
assert.equal(inbox.b.at(-1).reason, "declined");
assert.equal(fightRoomsCache.has(roomId), true);

assert.equal(requestDuelJoin(server, room, createPlayer("b")), true);
respondDuelJoin(server, ws.a, { roomId, heroId: "a", accept: true });
assert.equal(inbox.a.at(-1).reason, "accepted");
assert.equal(inbox.b.at(-1).reason, "accepted");
assert.equal(fightRoomsCache.has(roomId), false);
const duel = fableTurnRoomsCache.get(roomId);
assert.ok(duel);
assert.equal(duel.status, "waiting");
assert.equal(published.at(-2).type, "personal_room_update");

// Both scenes report ready, then the countdown opens turn 1.
readyFableTurnRoom(server, ws.a, roomId);
readyFableTurnRoom(server, ws.a, roomId);
assert.equal(duel.status, "waiting");
readyFableTurnRoom(server, ws.b, roomId);
assert.equal(duel.status, "active");
assert.equal(published.at(-1).type, "duelCountdown");
assert.equal(published.at(-1).windowMs, DUEL_COUNTDOWN_MS);
assert.equal(duel.currentRound, 0);

await sleep(DUEL_COUNTDOWN_MS + 50);
assert.equal(published.at(-1).type, "exchangeStarted");
assert.equal(published.at(-1).attackerId, "a");

commitFableTurnStrike(server, ws.b, {
  roomId,
  roundNumber: 1,
  exchangeIndex: 0,
  heroId: "b",
  skillId: "basic",
  direction: "up",
});
assert.equal(inbox.b.at(-1).reason, "not_attacker");

commitFableTurnStrike(server, ws.a, {
  roomId,
  roundNumber: 1,
  exchangeIndex: 0,
  heroId: "a",
  skillId: "basic",
  direction: "left",
});
assert.equal(inbox.a.at(-1).type, "strikeCommitted");
assert.equal(inbox.b.at(-1).type, "incomingStrike");

// A clean hit ends the turn immediately: no extra swing.
commitFableTurnDefense(server, ws.b, {
  roomId,
  roundNumber: 1,
  exchangeIndex: 0,
  heroId: "b",
  direction: "up",
  blockOffsetMs: -1,
});
assert.equal(published.at(-2).type, "exchangeResolved");
assert.equal(published.at(-2).blockTier, "none");
assert.equal(published.at(-1).type, "roundResolved");
assert.equal(published.at(-1).results.length, 1);

await sleep(WINDUP_MS + INTER_ROUND_PAUSE_MS + 50);
assert.equal(duel.currentRound, 2);
assert.equal(published.at(-1).attackerId, "b");

commitFableTurnStrike(server, ws.b, {
  roomId,
  roundNumber: 2,
  exchangeIndex: 0,
  heroId: "b",
  skillId: "basic",
  direction: "down",
});
await sleep(WINDUP_MS - 100);
commitFableTurnDefense(server, ws.a, {
  roomId,
  roundNumber: 2,
  exchangeIndex: 0,
  heroId: "a",
  direction: "down",
  blockOffsetMs: 100,
});
assert.equal(published.at(-2).blockTier, "perfect");

const before = inbox.b.length;
assert.equal(sendFableReconnectSnapshot(ws.b, "b"), true);
assert.equal(inbox.b.length, before + 2);
assert.equal(inbox.b.at(-1).type, "exchangeSnapshot");
assert.deepEqual(inspectFableTurnTimers(roomId), [`${roomId}:2:advance`]);

console.log({ hp: duel.players.map(player => [player.id, player.hp]) });

fableTurnRoomsCache.delete(roomId);
userRoomsCache.clear();
process.exit(0);
