import assert from "node:assert/strict";
import {
  INTER_ROUND_PAUSE_MS,
  PRESS_CHOICE_WINDOW_MS,
  WINDUP_MS,
} from "../constants/combatTiming";
import {
  chooseFablePress,
  commitFablePressDefense,
  commitFablePressStrike,
  inspectFablePressTimers,
  startFablePressRoom,
} from "../helpers/fablePressCoordinator";
import { sendFableReconnectSnapshot } from "../helpers/sendFableReconnectSnapshot";
import {
  fablePressRoomsCache,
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
    fastChance: 0,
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

const roomId = "pvp-press-room";
const published: any[] = [];
const inbox: Record<string, any[]> = { a: [], b: [] };
const makeSocket = (heroId: "a" | "b") =>
  ({
    data: { heroId },
    send: (message: string) => inbox[heroId].push(JSON.parse(message)),
    subscribe: () => undefined,
  }) as unknown as Bun.ServerWebSocket<{ heroId?: string }>;
const ws = { a: makeSocket("a"), b: makeSocket("b") };
userSockets.set("a", ws.a);
userSockets.set("b", ws.b);
const server = {
  publish: (_topic: string, message: string) => {
    published.push(JSON.parse(message));
    return 1;
  },
} as unknown as Bun.Server;

const legacy: RoomType = {
  id: roomId,
  status: "waiting",
  createdAt: new Date(0),
  startTime: 0,
  turnTimeLimit: 60,
  creator: { heroId: "a", nickname: "a", level: 1 },
  currentRound: 1,
  players: [createPlayer("a"), createPlayer("b")],
  rounds: [],
  isPvp: true,
  pvpMode: "press",
};

const room = startFablePressRoom(server, legacy);
assert.equal(fablePressRoomsCache.get(roomId), room);
assert.deepEqual(
  published.map(message => message.type),
  ["personal_room_update", "exchangeStarted"],
);
assert.equal(published[1].attackerId, "a");

// Turn 1: b cannot strike out of turn; a lands a clean hit and presses.
commitFablePressStrike(server, ws.b, {
  roomId,
  roundNumber: 1,
  exchangeIndex: 0,
  heroId: "b",
  skillId: "basic",
  direction: "up",
});
assert.equal(inbox.b.at(-1).reason, "not_attacker");

commitFablePressStrike(server, ws.a, {
  roomId,
  roundNumber: 1,
  exchangeIndex: 0,
  heroId: "a",
  skillId: "basic",
  direction: "left",
});
assert.equal(inbox.a.at(-1).type, "strikeCommitted");
assert.deepEqual(inbox.b.at(-1), {
  type: "incomingStrike",
  roomId,
  roundNumber: 1,
  exchangeIndex: 0,
  direction: "left",
});

commitFablePressDefense(server, ws.b, {
  roomId,
  roundNumber: 1,
  exchangeIndex: 0,
  heroId: "b",
  direction: "up",
  blockOffsetMs: -1,
});
assert.equal(published.at(-1).type, "exchangeResolved");
assert.equal(published.at(-1).blockTier, "none");
const offer = inbox.a.at(-1);
assert.equal(offer.type, "pressOffered");
assert.ok(offer.windowMs >= PRESS_CHOICE_WINDOW_MS);

chooseFablePress(server, ws.b, {
  roomId,
  roundNumber: 1,
  exchangeIndex: 0,
  heroId: "b",
  press: true,
});
assert.notEqual(room.pressOffer, null);

chooseFablePress(server, ws.a, {
  roomId,
  roundNumber: 1,
  exchangeIndex: 0,
  heroId: "a",
  press: true,
});
assert.equal(room.pressOffer, null);
assert.equal(room.players[0].blockDisabled, true);
assert.equal(published.at(-1).type, "exchangeStarted");
assert.equal(published.at(-1).exchangeIndex, 1);
assert.deepEqual(
  [inbox.a.at(-1).type, inbox.a.at(-1).exchangeIndex, inbox.a.at(-1).direction],
  ["strikeCommitted", 1, "left"],
);
assert.equal(inbox.b.at(-1).direction, "left");

// The press swing is blocked plausibly; the turn ends either way.
await sleep(WINDUP_MS - 300);
commitFablePressDefense(server, ws.b, {
  roomId,
  roundNumber: 1,
  exchangeIndex: 1,
  heroId: "b",
  direction: "left",
  blockOffsetMs: 300,
});
const pressResult = published.at(-2);
assert.equal(pressResult.type, "exchangeResolved");
assert.equal(pressResult.exchangeIndex, 1);
assert.equal(pressResult.blockTier, "basic");
assert.equal(published.at(-1).type, "roundResolved");
assert.equal(published.at(-1).results.length, 2);
assert.equal(inbox.a.filter(message => message.type === "pressOffered").length, 1);

// Turn 2: b replies; a's perfect-timed block is denied by the press.
await sleep(300 + INTER_ROUND_PAUSE_MS + 50);
assert.equal(room.currentRound, 2);
assert.equal(published.at(-1).type, "exchangeStarted");
assert.equal(published.at(-1).attackerId, "b");

commitFablePressStrike(server, ws.b, {
  roomId,
  roundNumber: 2,
  exchangeIndex: 0,
  heroId: "b",
  skillId: "basic",
  direction: "down",
});
await sleep(WINDUP_MS - 100);
commitFablePressDefense(server, ws.a, {
  roomId,
  roundNumber: 2,
  exchangeIndex: 0,
  heroId: "a",
  direction: "down",
  blockOffsetMs: 100,
});
const deniedBlock = published.find(
  message =>
    message.type === "exchangeResolved" &&
    message.roundNumber === 2 &&
    message.exchangeIndex === 0,
);
assert.equal(deniedBlock.blockTier, "none");
assert.equal(room.players[0].blockDisabled, undefined);
assert.equal(inbox.b.at(-1).type, "pressOffered");

// Reconnect mid-offer returns the shared exchange snapshot.
const before = inbox.b.length;
assert.equal(sendFableReconnectSnapshot(ws.b, "b"), true);
assert.equal(inbox.b.length, before + 2);
assert.equal(inbox.b.at(-1).type, "exchangeSnapshot");
assert.equal(inbox.b.at(-1).roundNumber, 2);

// b recovers: turn ends without a press swing.
chooseFablePress(server, ws.b, {
  roomId,
  roundNumber: 2,
  exchangeIndex: 0,
  heroId: "b",
  press: false,
});
assert.equal(published.at(-1).type, "roundResolved");
assert.equal(published.at(-1).results.length, 1);
assert.equal(room.rounds[1].exchanges[1].strike, null);
assert.deepEqual(inspectFablePressTimers(roomId), [`${roomId}:2:advance`]);

console.log({
  turns: room.rounds.map(round =>
    round.results.map(result => ({
      exchangeIndex: result.exchangeIndex,
      blockTier: result.blockTier,
      damage: result.damage,
    })),
  ),
  hp: room.players.map(player => [player.id, player.hp]),
});

fablePressRoomsCache.delete(roomId);
userRoomsCache.delete("a");
userRoomsCache.delete("b");
process.exit(0);
