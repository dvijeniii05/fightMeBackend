import assert from "node:assert/strict";
import {
  PVP_BRACE_WINDOW_MS,
  PVP_ROUND_PAUSE_MS,
  WINDUP_MS,
} from "../constants/combatTiming";
import {
  braceFablePvp,
  commitFablePvpDefense,
  commitFablePvpPlan,
  inspectFablePvpTimers,
  sendFablePvpSnapshot,
  startFablePvpRoom,
} from "../helpers/fablePvpCoordinator";
import {
  fablePvpRoomsCache,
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

const roomId = "pvp-brace-room";
const published: any[] = [];
const inbox: Record<string, any[]> = { a: [], b: [] };
const subscriptions: Record<string, string[]> = { a: [], b: [] };
const makeSocket = (heroId: "a" | "b") =>
  ({
    data: { heroId },
    send: (message: string) => inbox[heroId].push(JSON.parse(message)),
    subscribe: (topic: string) => subscriptions[heroId].push(topic),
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
};

const room = startFablePvpRoom(server, legacy);
assert.equal(fablePvpRoomsCache.get(roomId), room);
assert.deepEqual(subscriptions.a, [roomId]);
assert.deepEqual(subscriptions.b, [roomId]);
assert.equal(userRoomsCache.get("b")?.isPvp, true);
assert.deepEqual(
  published.map(message => message.type),
  ["personal_room_update", "pvpPlanningStarted"],
);

// Round 1: both seal, both brace; a defends too early (implausible), b defends plausibly.
commitFablePvpPlan(server, ws.a, {
  roomId,
  roundNumber: 1,
  heroId: "a",
  skillId: "basic",
  direction: "up",
});
assert.equal(inbox.a.at(-1).type, "pvpPlanCommitted");
assert.equal(room.rounds[0].phase, "planning");
commitFablePvpPlan(server, ws.a, {
  roomId,
  roundNumber: 1,
  heroId: "a",
  skillId: "basic",
  direction: "up",
});
assert.equal(inbox.a.at(-1).reason, "duplicate_commit");
braceFablePvp(server, ws.a, { roomId, roundNumber: 1, heroId: "a" });
assert.equal(inbox.a.at(-1).reason, "stale_round");

commitFablePvpPlan(server, ws.b, {
  roomId,
  roundNumber: 1,
  heroId: "b",
  skillId: "precise",
  direction: "left",
});
assert.equal(room.players[1].stamina, 70);
assert.equal(room.rounds[0].phase, "bracing");
assert.deepEqual(
  [inbox.a.at(-1), inbox.b.at(-1)].map(message => [
    message.type,
    message.incoming,
  ]),
  [
    ["pvpBraceOpened", true],
    ["pvpBraceOpened", true],
  ],
);

commitFablePvpDefense(server, ws.a, {
  roomId,
  roundNumber: 1,
  heroId: "a",
  direction: "left",
  blockOffsetMs: 100,
});
assert.equal(inbox.a.at(-1).reason, "not_braced");

braceFablePvp(server, ws.a, { roomId, roundNumber: 1, heroId: "a" });
assert.deepEqual(inbox.a.at(-1), {
  type: "pvpIncomingStrike",
  roomId,
  roundNumber: 1,
  direction: "left",
});
braceFablePvp(server, ws.b, { roomId, roundNumber: 1, heroId: "b" });
assert.equal(inbox.b.at(-1).direction, "up");

// Too early: a claims a perfect parry before the windup could have played.
commitFablePvpDefense(server, ws.a, {
  roomId,
  roundNumber: 1,
  heroId: "a",
  direction: "left",
  blockOffsetMs: 100,
});
const earlyResult = published.at(-1);
assert.equal(earlyResult.type, "pvpStrikeResolved");
assert.equal(earlyResult.attackerId, "b");
assert.equal(earlyResult.blockTier, "none");

await sleep(WINDUP_MS - 100);
commitFablePvpDefense(server, ws.b, {
  roomId,
  roundNumber: 1,
  heroId: "b",
  direction: "up",
  blockOffsetMs: 100,
});
const plausibleResult = published.find(
  message => message.type === "pvpStrikeResolved" && message.attackerId === "a",
);
assert.equal(plausibleResult.blockTier, "perfect");
assert.equal(plausibleResult.damage, 0);
assert.deepEqual(room.players[1].nextStrikeBuff, { damageMult: 1.25 });
assert.equal(published.at(-1).type, "pvpRoundResolved");
assert.equal(published.at(-1).results.length, 2);
assert.equal(room.rounds[0].phase, "resolved");

const reconnectInbox = inbox.b.length;
assert.equal(sendFablePvpSnapshot(ws.b, "b"), true);
const snapshot = inbox.b.at(-1);
assert.equal(inbox.b.length, reconnectInbox + 2);
assert.equal(snapshot.type, "pvpSnapshot");
assert.equal(snapshot.phase, "resolved");
assert.equal(snapshot.parryBuffActive, true);
assert.deepEqual(snapshot.ownPlan, { skillId: "precise", direction: "left" });

// Round 2: b spends the parry buff; a braces and defends, b never braces -> instant miss.
await sleep(PVP_ROUND_PAUSE_MS + 50);
assert.equal(room.currentRound, 2);
commitFablePvpPlan(server, ws.b, {
  roomId,
  roundNumber: 2,
  heroId: "b",
  skillId: "basic",
  direction: "down",
});
assert.equal(room.rounds[1].duels[1].strike?.damageBuff?.damageMult, 1.25);
assert.equal(room.players[1].nextStrikeBuff, undefined);
commitFablePvpPlan(server, ws.a, {
  roomId,
  roundNumber: 2,
  heroId: "a",
  skillId: "basic",
  direction: "right",
});
braceFablePvp(server, ws.a, { roomId, roundNumber: 2, heroId: "a" });
await sleep(WINDUP_MS);
commitFablePvpDefense(server, ws.a, {
  roomId,
  roundNumber: 2,
  heroId: "a",
  direction: "up",
  blockOffsetMs: 0,
});
const wrongDirection = published.at(-1);
assert.equal(wrongDirection.attackerId, "b");
assert.equal(wrongDirection.blockTier, "none");
assert.equal(room.rounds[1].phase, "bracing");

await sleep(PVP_BRACE_WINDOW_MS);
const braceMiss = published.find(
  message =>
    message.type === "pvpStrikeResolved" &&
    message.roundNumber === 2 &&
    message.attackerId === "a",
);
assert.equal(braceMiss.braceMissed, true);
assert.equal(braceMiss.blockTier, "none");
assert.ok(braceMiss.damage > 0);
assert.equal(room.rounds[1].phase, "resolved");
assert.deepEqual(inspectFablePvpTimers(roomId), [`${roomId}:2:advance`]);

console.log({
  rounds: room.rounds.map(round =>
    round.results.map(result => ({
      attacker: result.attackerId,
      blockTier: result.blockTier,
      damage: result.damage,
      braceMissed: result.braceMissed ?? false,
    })),
  ),
  hp: room.players.map(player => [player.id, player.hp]),
});

fablePvpRoomsCache.delete(roomId);
userRoomsCache.delete("a");
userRoomsCache.delete("b");
process.exit(0);
