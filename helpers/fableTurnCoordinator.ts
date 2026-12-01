import {
  ATTACK_PICK_DEADLINE_MS,
  DEFENSE_COMMIT_DEADLINE_MS,
  DUEL_COUNTDOWN_MS,
  DUEL_PREPARATION_MS,
  INTER_ROUND_PAUSE_MS,
  MIN_RESULT_DISPLAY_MS,
  PVP_TIMING_SLACK_MS,
  WINDUP_MS,
} from "../constants/combatTiming";
import { COMBAT_SKILLS, isSkillId } from "../constants/skills";
import {
  activeHeroesCache,
  fableTurnRoomsCache,
  userRoomsCache,
  userSockets,
} from "../socket_helpers/socketCache";
import type {
  DefenseCommitRejectionReason,
  ExchangeIndex,
  FableCommitDefenseMessage,
  FableCommitStrikeMessage,
  FableDefenseCommitRejectedMessage,
  FableExchangeResolvedMessage,
  FableExchangeResolvedPayload,
  FableExchangeStartedMessage,
  FableIncomingStrikeMessage,
  FableRoundResolvedMessage,
  FableStrikeCommitRejectedMessage,
  FableStrikeCommittedMessage,
  FightDirection,
  StrikeCommitRejectionReason,
} from "../types/fableProtocol";
import type { DuelCountdownMessage } from "../types/fableDuelProtocol";
import type {
  FableExchange,
  FableRound,
  FableTurnRoomType,
  RoomType,
} from "../types/roomType";
import { finalizeFableDuel } from "./fablePvpCoordinator";
import { buildFableStatus, getFableSkillCost } from "./fableWounds";
import { initializeFablePlayer } from "./initializeFablePveRoom";
import { applyFableStrike } from "./resolveFableExchange";

type FightSocket = Bun.ServerWebSocket<{ heroId?: string }>;
type Payload<T> = Omit<T, "type">;
type Defense = NonNullable<FableExchange["defense"]>;

const DIRECTIONS: readonly FightDirection[] = ["up", "right", "down", "left"];
const MIN_BLOCK_OFFSET_MS = -1400;
const MAX_BLOCK_OFFSET_MS = 900;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

const clearTimer = (key: string) => {
  const timer = timers.get(key);
  if (timer) clearTimeout(timer);
  timers.delete(key);
};

const setTimer = (key: string, atMs: number, run: () => void) => {
  clearTimer(key);
  const fire = () => {
    const remainingMs = atMs - Date.now();
    if (remainingMs >= 0) {
      timers.set(key, setTimeout(fire, remainingMs + 1));
      return;
    }
    timers.delete(key);
    run();
  };
  timers.set(key, setTimeout(fire, Math.max(0, atMs - Date.now() + 1)));
};

const clearRoomTimers = (roomId: string) => {
  for (const key of [...timers.keys()]) {
    if (key.startsWith(`${roomId}:`)) clearTimer(key);
  }
};

const stepKey = (room: FableTurnRoomType, round: FableRound, step: string) =>
  `${room.id}:${round.roundNumber}:${step}`;

const send = (heroId: string, message: unknown) =>
  userSockets.get(heroId)?.send(JSON.stringify(message));

const publish = (
  server: Bun.Server,
  room: FableTurnRoomType,
  message: unknown,
) => server.publish(room.id, JSON.stringify(message));

const publishRoomUpdate = (server: Bun.Server, room: FableTurnRoomType) =>
  publish(server, room, {
    type: "personal_room_update",
    data: { ...room, rounds: [] },
  });

const isLive = (
  room: FableTurnRoomType | undefined,
): room is FableTurnRoomType =>
  !!room && room.status === "active" && !room.matchResult;

const currentRound = (room: FableTurnRoomType) =>
  room.rounds.find(round => round.roundNumber === room.currentRound);

const vitals = (room: FableTurnRoomType) => ({
  hp: Object.fromEntries(room.players.map(player => [player.id, player.hp])),
  stamina: Object.fromEntries(
    room.players.map(player => [player.id, player.stamina]),
  ),
  status: buildFableStatus(room),
});

const ownsSocket = (ws: FightSocket, heroId: string) =>
  ws.data.heroId === heroId && userSockets.get(heroId) === ws;

const createExchange = (
  exchangeIndex: ExchangeIndex,
  attackerId: string,
  defenderId: string,
  attackAtMs: number | null,
): FableExchange => ({
  exchangeIndex,
  attackerId,
  defenderId,
  state: "awaiting_attack",
  strike: null,
  defense: null,
  blockTier: null,
  deadlines: { attackAtMs, blockAtMs: null },
  resolution: null,
});

// Turn N belongs to players[(N - 1) % 2]; the creator opens. Exchange 1 stays unused.
const beginTurn = (
  server: Bun.Server,
  room: FableTurnRoomType,
  turnNumber: number,
) => {
  const attacker = room.players[(turnNumber - 1) % 2];
  const defender = room.players[turnNumber % 2];
  const attackAtMs = Date.now() + ATTACK_PICK_DEADLINE_MS;
  const round: FableRound = {
    roundNumber: turnNumber,
    activeExchangeIndex: 0,
    exchanges: [
      createExchange(0, attacker.id, defender.id, attackAtMs),
      createExchange(1, attacker.id, defender.id, null),
    ],
    results: [],
  };
  room.currentRound = turnNumber;
  room.rounds.push(round);
  setTimer(stepKey(room, round, "attack"), attackAtMs, () =>
    forfeitTurn(server, room.id, turnNumber),
  );

  const started: FableExchangeStartedMessage = {
    type: "exchangeStarted",
    roomId: room.id,
    roundNumber: turnNumber,
    exchangeIndex: 0,
    attackerId: attacker.id,
  };
  publish(server, room, started);
};

const preparationKey = (roomId: string) => `${roomId}:0:prepare`;

// Both clients show the versus intro; the duel waits for both scenes, then counts down.
export const startFableTurnRoom = (server: Bun.Server, legacyRoom: RoomType) => {
  if (legacyRoom.players.length !== 2) {
    throw new Error("Turn duels require exactly two players");
  }
  const [first, second] = legacyRoom.players;
  const room: FableTurnRoomType = {
    ...legacyRoom,
    combatVersion: "fable_v2",
    isPvp: true,
    pvpMode: "turns",
    joinPending: false,
    readyIds: [],
    status: "waiting",
    currentRound: 0,
    players: [initializeFablePlayer(first), initializeFablePlayer(second)],
    rounds: [],
  };

  fableTurnRoomsCache.set(room.id, room);
  for (const player of room.players) {
    userRoomsCache.set(player.id, { id: room.id, isPvp: true });
    userSockets.get(player.id)?.subscribe(room.id);
    const activeHero = activeHeroesCache.get(player.id);
    if (activeHero) activeHero.status = "busy";
  }
  publishRoomUpdate(server, room);
  setTimer(preparationKey(room.id), Date.now() + DUEL_PREPARATION_MS, () =>
    activateTurnRoom(server, room.id),
  );
  return room;
};

export const readyFableTurnRoom = (
  server: Bun.Server,
  ws: FightSocket,
  roomId: string,
) => {
  const room = fableTurnRoomsCache.get(roomId);
  const heroId = ws.data.heroId;
  if (
    !room ||
    room.status !== "waiting" ||
    !heroId ||
    !ownsSocket(ws, heroId) ||
    !room.players.some(player => player.id === heroId)
  ) {
    return false;
  }
  if (!room.readyIds.includes(heroId)) room.readyIds.push(heroId);
  if (room.players.every(player => room.readyIds.includes(player.id))) {
    activateTurnRoom(server, room.id);
  }
  return true;
};

const activateTurnRoom = (server: Bun.Server, roomId: string) => {
  const room = fableTurnRoomsCache.get(roomId);
  if (!room || room.status !== "waiting") return;
  clearTimer(preparationKey(roomId));
  const startAtMs = Date.now() + DUEL_COUNTDOWN_MS;
  room.status = "active";
  room.startTime = startAtMs;
  publishRoomUpdate(server, room);
  const countdown: DuelCountdownMessage = {
    type: "duelCountdown",
    roomId,
    windowMs: DUEL_COUNTDOWN_MS,
  };
  publish(server, room, countdown);
  setTimer(`${roomId}:0:start`, startAtMs, () => {
    if (isLive(room) && room.currentRound === 0) beginTurn(server, room, 1);
  });
};

const rejectStrike = (
  ws: FightSocket,
  payload: Payload<FableCommitStrikeMessage>,
  reason: StrikeCommitRejectionReason,
) => {
  const message: FableStrikeCommitRejectedMessage = {
    type: "strikeCommitRejected",
    roomId: payload.roomId,
    roundNumber: payload.roundNumber,
    exchangeIndex: payload.exchangeIndex,
    reason,
  };
  ws.send(JSON.stringify(message));
};

const rejectDefense = (
  ws: FightSocket,
  payload: Payload<FableCommitDefenseMessage>,
  reason: DefenseCommitRejectionReason,
) => {
  const message: FableDefenseCommitRejectedMessage = {
    type: "defenseCommitRejected",
    roomId: payload.roomId,
    roundNumber: payload.roundNumber,
    exchangeIndex: payload.exchangeIndex,
    reason,
  };
  ws.send(JSON.stringify(message));
};

export const commitFableTurnStrike = (
  server: Bun.Server,
  ws: FightSocket,
  payload: Payload<FableCommitStrikeMessage>,
) => {
  const room = fableTurnRoomsCache.get(payload.roomId);
  if (!isLive(room)) return rejectStrike(ws, payload, "invalid_room");
  if (!ownsSocket(ws, payload.heroId)) {
    return rejectStrike(ws, payload, "identity_mismatch");
  }
  const round = currentRound(room);
  const exchange = round?.exchanges[0];
  if (
    !round ||
    !exchange ||
    round.roundNumber !== payload.roundNumber ||
    payload.exchangeIndex !== 0
  ) {
    return rejectStrike(ws, payload, "stale_exchange");
  }
  const attacker = room.players.find(player => player.id === payload.heroId);
  if (exchange.attackerId !== payload.heroId || !attacker) {
    return rejectStrike(ws, payload, "not_attacker");
  }
  if (exchange.strike || exchange.state !== "awaiting_attack") {
    return rejectStrike(ws, payload, "duplicate_commit");
  }
  if (!DIRECTIONS.includes(payload.direction)) {
    return rejectStrike(ws, payload, "invalid_direction");
  }
  if (!isSkillId(payload.skillId)) {
    return rejectStrike(ws, payload, "unknown_skill");
  }
  const skill = COMBAT_SKILLS[payload.skillId];
  if (skill.id !== "basic" && !attacker.skillLoadout.includes(skill.id)) {
    return rejectStrike(ws, payload, "skill_not_equipped");
  }
  if (skill.requiresParryBuff && !attacker.nextStrikeBuff) {
    return rejectStrike(ws, payload, "skill_unavailable");
  }
  const skillCost = getFableSkillCost(skill, attacker);
  if (attacker.stamina < skillCost) {
    return rejectStrike(ws, payload, "insufficient_stamina");
  }

  clearTimer(stepKey(room, round, "attack"));
  attacker.stamina -= skillCost;
  const strike = {
    skillId: skill.id,
    direction: payload.direction,
    committedAtMs: Date.now(),
    damageBuff: attacker.nextStrikeBuff
      ? {
          damageMult:
            attacker.nextStrikeBuff.damageMult + skill.parryBuffBonusMultiplier,
        }
      : null,
  };
  delete attacker.nextStrikeBuff;
  exchange.strike = strike;
  exchange.state = "awaiting_block";
  exchange.deadlines.attackAtMs = null;
  exchange.deadlines.blockAtMs = strike.committedAtMs + DEFENSE_COMMIT_DEADLINE_MS;
  setTimer(stepKey(room, round, "defense"), exchange.deadlines.blockAtMs, () =>
    resolveStrike(server, room, round, exchange, null),
  );

  const committed: FableStrikeCommittedMessage = {
    type: "strikeCommitted",
    roomId: room.id,
    roundNumber: round.roundNumber,
    exchangeIndex: 0,
    skillId: strike.skillId,
    direction: strike.direction,
    stamina: attacker.stamina,
  };
  send(exchange.attackerId, committed);

  const incoming: FableIncomingStrikeMessage = {
    type: "incomingStrike",
    roomId: room.id,
    roundNumber: round.roundNumber,
    exchangeIndex: 0,
    direction: strike.direction,
  };
  send(exchange.defenderId, incoming);
};

export const commitFableTurnDefense = (
  server: Bun.Server,
  ws: FightSocket,
  payload: Payload<FableCommitDefenseMessage>,
) => {
  const room = fableTurnRoomsCache.get(payload.roomId);
  if (!isLive(room)) return rejectDefense(ws, payload, "invalid_room");
  if (!ownsSocket(ws, payload.heroId)) {
    return rejectDefense(ws, payload, "identity_mismatch");
  }
  const round = currentRound(room);
  const exchange = round?.exchanges[0];
  if (
    !round ||
    !exchange ||
    round.roundNumber !== payload.roundNumber ||
    payload.exchangeIndex !== 0
  ) {
    return rejectDefense(ws, payload, "stale_exchange");
  }
  if (exchange.defenderId !== payload.heroId) {
    return rejectDefense(ws, payload, "not_defender");
  }
  if (exchange.defense) {
    return rejectDefense(ws, payload, "duplicate_commit");
  }
  if (exchange.state !== "awaiting_block" || !exchange.strike) {
    return rejectDefense(ws, payload, "stale_exchange");
  }
  if (!DIRECTIONS.includes(payload.direction)) {
    return rejectDefense(ws, payload, "invalid_direction");
  }
  if (
    !Number.isInteger(payload.blockOffsetMs) ||
    payload.blockOffsetMs < MIN_BLOCK_OFFSET_MS ||
    payload.blockOffsetMs > MAX_BLOCK_OFFSET_MS
  ) {
    return rejectDefense(ws, payload, "invalid_offset");
  }
  const nowMs = Date.now();
  if (
    exchange.deadlines.blockAtMs === null ||
    nowMs > exchange.deadlines.blockAtMs
  ) {
    return rejectDefense(ws, payload, "deadline_expired");
  }

  // The defender's windup cannot start before the commit, so too-early receipts miss.
  const elapsedSinceCommitMs = nowMs - exchange.strike.committedAtMs;
  const forceMiss =
    elapsedSinceCommitMs + PVP_TIMING_SLACK_MS < WINDUP_MS - payload.blockOffsetMs;

  resolveStrike(
    server,
    room,
    round,
    exchange,
    {
      direction: payload.direction,
      blockOffsetMs: payload.blockOffsetMs,
      committedAtMs: nowMs,
    },
    forceMiss,
  );
};

const recordResolution = (
  server: Bun.Server,
  room: FableTurnRoomType,
  round: FableRound,
  exchange: FableExchange,
  resolution: FableExchangeResolvedPayload,
) => {
  exchange.blockTier = resolution.blockTier;
  exchange.deadlines.attackAtMs = null;
  exchange.deadlines.blockAtMs = null;
  exchange.resolution = resolution;
  exchange.state = "resolved";
  round.results.push(resolution);
  const message: FableExchangeResolvedMessage = {
    type: "exchangeResolved",
    roomId: room.id,
    roundNumber: round.roundNumber,
    ...resolution,
  };
  publish(server, room, message);
};

const resolveStrike = (
  server: Bun.Server,
  room: FableTurnRoomType,
  round: FableRound,
  exchange: FableExchange,
  defense: Defense | null,
  forceMiss = false,
) => {
  if (
    !isLive(room) ||
    exchange.state !== "awaiting_block" ||
    !exchange.strike ||
    exchange.resolution
  ) {
    return;
  }
  const attacker = room.players.find(player => player.id === exchange.attackerId);
  const defender = room.players.find(player => player.id === exchange.defenderId);
  if (!attacker || !defender) return;

  clearTimer(stepKey(room, round, "defense"));
  exchange.defense = defense;
  const outcome = applyFableStrike({
    room,
    attacker,
    defender,
    strike: exchange.strike,
    defense,
    forceMiss,
  });
  recordResolution(server, room, round, exchange, {
    exchangeIndex: 0,
    ...outcome,
  });
  endTurn(server, room, round, exchange.strike.committedAtMs + WINDUP_MS);
};

const forfeitTurn = (server: Bun.Server, roomId: string, turnNumber: number) => {
  const room = fableTurnRoomsCache.get(roomId);
  if (!isLive(room) || room.currentRound !== turnNumber) return;
  const round = currentRound(room);
  const exchange = round?.exchanges[0];
  if (!round || !exchange || exchange.strike || exchange.resolution) return;

  recordResolution(server, room, round, exchange, {
    exchangeIndex: 0,
    skillId: null,
    attackZone: null,
    blockZone: null,
    blockTier: "none",
    isCrit: false,
    isEvade: false,
    damage: 0,
    ...vitals(room),
    forfeitReason: "attack_timeout",
  });
  endTurn(server, room, round, Date.now());
};

// Lethal checks wait for even turns so both fighters always get a turn per cycle.
const endTurn = (
  server: Bun.Server,
  room: FableTurnRoomType,
  round: FableRound,
  anchorAtMs: number,
) => {
  const resolved: FableRoundResolvedMessage = {
    type: "roundResolved",
    roomId: room.id,
    roundNumber: round.roundNumber,
    results: round.results,
  };
  publish(server, room, resolved);

  const advanceAtMs = Math.max(
    anchorAtMs + INTER_ROUND_PAUSE_MS,
    Date.now() + MIN_RESULT_DISPLAY_MS,
  );
  setTimer(stepKey(room, round, "advance"), advanceAtMs, () => {
    if (!isLive(room) || room.currentRound !== round.roundNumber) return;
    if (
      round.roundNumber % 2 === 0 &&
      room.players.some(player => player.hp <= 0)
    ) {
      clearRoomTimers(room.id);
      void finalizeFableDuel(
        server,
        room,
        heroId => countLandedCrits(room, heroId),
        () => fableTurnRoomsCache.delete(room.id),
      ).catch(error =>
        console.error(`[fable-turns] Failed to finalize room ${room.id}`, error),
      );
      return;
    }
    beginTurn(server, room, round.roundNumber + 1);
  });
};

const countLandedCrits = (room: FableTurnRoomType, heroId: string) =>
  room.rounds.reduce(
    (total, round) =>
      total +
      round.exchanges.filter(
        exchange =>
          exchange.attackerId === heroId &&
          exchange.resolution?.isCrit &&
          exchange.resolution.damage > 0,
      ).length,
    0,
  );

export const inspectFableTurnTimers = (roomId: string) =>
  [...timers.keys()].filter(key => key.startsWith(`${roomId}:`));
