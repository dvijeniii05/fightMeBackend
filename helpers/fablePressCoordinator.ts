import {
  ATTACK_PICK_DEADLINE_MS,
  DEFENSE_COMMIT_DEADLINE_MS,
  INTER_ROUND_PAUSE_MS,
  MIN_RESULT_DISPLAY_MS,
  PRESS_CHOICE_WINDOW_MS,
  PVP_TIMING_SLACK_MS,
  WINDUP_MS,
} from "../constants/combatTiming";
import { COMBAT_SKILLS, isSkillId } from "../constants/skills";
import {
  activeHeroesCache,
  fablePressRoomsCache,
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
import type {
  FablePressChoiceMessage,
  FablePressOfferedMessage,
} from "../types/fablePressProtocol";
import type {
  FableExchange,
  FablePressRoomType,
  FableRound,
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

const stepKey = (room: FablePressRoomType, round: FableRound, step: string) =>
  `${room.id}:${round.roundNumber}:${step}`;

const send = (heroId: string, message: unknown) =>
  userSockets.get(heroId)?.send(JSON.stringify(message));

const publish = (
  server: Bun.Server,
  room: FablePressRoomType,
  message: unknown,
) => server.publish(room.id, JSON.stringify(message));

const isLive = (
  room: FablePressRoomType | undefined,
): room is FablePressRoomType =>
  !!room && room.status === "active" && !room.matchResult;

const currentRound = (room: FablePressRoomType) =>
  room.rounds.find(round => round.roundNumber === room.currentRound);

const vitals = (room: FablePressRoomType) => ({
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

// Turn N belongs to players[(N - 1) % 2]; the creator opens.
const beginTurn = (
  server: Bun.Server,
  room: FablePressRoomType,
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
  room.pressOffer = null;
  room.rounds.push(round);
  setTimer(stepKey(room, round, "attack"), attackAtMs, () =>
    forfeitOpener(server, room.id, turnNumber),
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

export const startFablePressRoom = (
  server: Bun.Server,
  legacyRoom: RoomType,
  startedAtMs = Date.now(),
) => {
  if (legacyRoom.players.length !== 2) {
    throw new Error("Press/Recover rooms require exactly two players");
  }
  const [first, second] = legacyRoom.players;
  const room: FablePressRoomType = {
    ...legacyRoom,
    combatVersion: "fable_v2",
    isPvp: true,
    pvpMode: "press",
    pressOffer: null,
    status: "active",
    startTime: startedAtMs,
    currentRound: 0,
    players: [initializeFablePlayer(first), initializeFablePlayer(second)],
    rounds: [],
  };

  fablePressRoomsCache.set(room.id, room);
  for (const player of room.players) {
    userRoomsCache.set(player.id, { id: room.id, isPvp: true });
    userSockets.get(player.id)?.subscribe(room.id);
    const activeHero = activeHeroesCache.get(player.id);
    if (activeHero) activeHero.status = "busy";
  }
  publish(server, room, {
    type: "personal_room_update",
    data: { ...room, rounds: [] },
  });
  beginTurn(server, room, 1);
  return room;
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

// Starts a committed swing: exchange 1 announces itself before the attacker's acceptance.
const startSwing = (
  server: Bun.Server,
  room: FablePressRoomType,
  round: FableRound,
  exchange: FableExchange,
) => {
  const strike = exchange.strike;
  const attacker = room.players.find(player => player.id === exchange.attackerId);
  if (!strike || !attacker) return;

  exchange.state = "awaiting_block";
  exchange.deadlines.attackAtMs = null;
  exchange.deadlines.blockAtMs = strike.committedAtMs + DEFENSE_COMMIT_DEADLINE_MS;
  setTimer(
    stepKey(room, round, `defense:${exchange.exchangeIndex}`),
    exchange.deadlines.blockAtMs,
    () => resolveSwing(server, room, round, exchange, null),
  );

  if (exchange.exchangeIndex === 1) {
    const started: FableExchangeStartedMessage = {
      type: "exchangeStarted",
      roomId: room.id,
      roundNumber: round.roundNumber,
      exchangeIndex: 1,
      attackerId: exchange.attackerId,
    };
    publish(server, room, started);
  }

  const committed: FableStrikeCommittedMessage = {
    type: "strikeCommitted",
    roomId: room.id,
    roundNumber: round.roundNumber,
    exchangeIndex: exchange.exchangeIndex,
    skillId: strike.skillId,
    direction: strike.direction,
    stamina: attacker.stamina,
  };
  send(exchange.attackerId, committed);

  const incoming: FableIncomingStrikeMessage = {
    type: "incomingStrike",
    roomId: room.id,
    roundNumber: round.roundNumber,
    exchangeIndex: exchange.exchangeIndex,
    direction: strike.direction,
  };
  send(exchange.defenderId, incoming);
};

export const commitFablePressStrike = (
  server: Bun.Server,
  ws: FightSocket,
  payload: Payload<FableCommitStrikeMessage>,
) => {
  const room = fablePressRoomsCache.get(payload.roomId);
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
    payload.exchangeIndex !== 0 ||
    round.activeExchangeIndex !== 0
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
  exchange.strike = {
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
  startSwing(server, room, round, exchange);
};

export const commitFablePressDefense = (
  server: Bun.Server,
  ws: FightSocket,
  payload: Payload<FableCommitDefenseMessage>,
) => {
  const room = fablePressRoomsCache.get(payload.roomId);
  if (!isLive(room)) return rejectDefense(ws, payload, "invalid_room");
  if (!ownsSocket(ws, payload.heroId)) {
    return rejectDefense(ws, payload, "identity_mismatch");
  }
  const round = currentRound(room);
  const exchange = round?.exchanges[payload.exchangeIndex];
  if (
    !round ||
    !exchange ||
    round.roundNumber !== payload.roundNumber ||
    round.activeExchangeIndex !== payload.exchangeIndex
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

  resolveSwing(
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
  room: FablePressRoomType,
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

const resolveSwing = (
  server: Bun.Server,
  room: FablePressRoomType,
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

  clearTimer(stepKey(room, round, `defense:${exchange.exchangeIndex}`));
  exchange.defense = defense;
  const outcome = applyFableStrike({
    room,
    attacker,
    defender,
    strike: exchange.strike,
    defense,
    forceMiss,
  });
  const resolution: FableExchangeResolvedPayload = {
    exchangeIndex: exchange.exchangeIndex,
    ...outcome,
  };
  recordResolution(server, room, round, exchange, resolution);

  const impactAtMs = exchange.strike.committedAtMs + WINDUP_MS;
  const cleanHit =
    resolution.blockTier === "none" &&
    !resolution.isEvade &&
    resolution.damage > 0;
  if (exchange.exchangeIndex === 0 && cleanHit && defender.hp > 0) {
    offerPress(server, room, round, impactAtMs);
    return;
  }
  endTurn(server, room, round, impactAtMs);
};

const offerPress = (
  server: Bun.Server,
  room: FablePressRoomType,
  round: FableRound,
  impactAtMs: number,
) => {
  const deadlineAtMs = Math.max(impactAtMs, Date.now()) + PRESS_CHOICE_WINDOW_MS;
  room.pressOffer = { roundNumber: round.roundNumber, deadlineAtMs };
  setTimer(stepKey(room, round, "press"), deadlineAtMs, () => {
    if (room.pressOffer?.roundNumber !== round.roundNumber) return;
    room.pressOffer = null;
    endTurn(server, room, round, impactAtMs);
  });

  const offered: FablePressOfferedMessage = {
    type: "pressOffered",
    roomId: room.id,
    roundNumber: round.roundNumber,
    exchangeIndex: 0,
    windowMs: deadlineAtMs - Date.now(),
  };
  send(round.exchanges[0].attackerId, offered);
};

export const chooseFablePress = (
  server: Bun.Server,
  ws: FightSocket,
  payload: Payload<FablePressChoiceMessage>,
) => {
  const room = fablePressRoomsCache.get(payload.roomId);
  if (!isLive(room) || !ownsSocket(ws, payload.heroId)) return;
  const round = currentRound(room);
  const opener = round?.exchanges[0];
  const offer = room.pressOffer;
  if (
    !round ||
    !opener?.strike ||
    !offer ||
    offer.roundNumber !== payload.roundNumber ||
    round.roundNumber !== payload.roundNumber ||
    opener.attackerId !== payload.heroId ||
    Date.now() > offer.deadlineAtMs
  ) {
    return;
  }

  room.pressOffer = null;
  clearTimer(stepKey(room, round, "press"));
  const openerImpactAtMs = opener.strike.committedAtMs + WINDUP_MS;
  if (!payload.press) {
    endTurn(server, room, round, openerImpactAtMs);
    return;
  }

  const attacker = room.players.find(player => player.id === payload.heroId);
  if (!attacker) return;
  // Pressing gives up the guard against the opponent's reply.
  attacker.blockDisabled = true;
  round.activeExchangeIndex = 1;
  round.exchanges[1].strike = {
    skillId: "basic",
    direction: opener.strike.direction,
    committedAtMs: Date.now(),
    damageBuff: null,
  };
  startSwing(server, room, round, round.exchanges[1]);
};

const forfeitOpener = (
  server: Bun.Server,
  roomId: string,
  turnNumber: number,
) => {
  const room = fablePressRoomsCache.get(roomId);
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
  room: FablePressRoomType,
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
        () => fablePressRoomsCache.delete(room.id),
      ).catch(error =>
        console.error(`[fable-press] Failed to finalize room ${room.id}`, error),
      );
      return;
    }
    beginTurn(server, room, round.roundNumber + 1);
  });
};

const countLandedCrits = (room: FablePressRoomType, heroId: string) =>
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

export const inspectFablePressTimers = (roomId: string) =>
  [...timers.keys()].filter(key => key.startsWith(`${roomId}:`));
