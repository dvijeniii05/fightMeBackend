import {
  DEFENSE_COMMIT_DEADLINE_MS,
  PVP_BRACE_WINDOW_MS,
  PVP_PLAN_DEADLINE_MS,
  PVP_ROUND_PAUSE_MS,
  PVP_TIMING_SLACK_MS,
  WINDUP_MS,
} from "../constants/combatTiming";
import { COMBAT_SKILLS, isSkillId } from "../constants/skills";
import { expMap } from "../constants/expMap";
import {
  incrementHeroCriticalStrikes,
  updateHeroAfterFight,
  updateHeroCurrHp,
} from "../drizzle/queries/hero";
import {
  activeHeroesCache,
  fablePvpRoomsCache,
  userRoomsCache,
  userSockets,
} from "../socket_helpers/socketCache";
import type { FightDirection } from "../types/fableProtocol";
import type {
  FablePvpAction,
  FablePvpBraceMessage,
  FablePvpBraceOpenedMessage,
  FablePvpCommitDefenseMessage,
  FablePvpCommitPlanMessage,
  FablePvpIncomingStrikeMessage,
  FablePvpPlanCommittedMessage,
  FablePvpPlanningStartedMessage,
  FablePvpPlanProgressMessage,
  FablePvpRejectedMessage,
  FablePvpRejectionReason,
  FablePvpRoundResolvedMessage,
  FablePvpSnapshotMessage,
  FablePvpStrikeResolvedMessage,
  FablePvpStrikeResult,
} from "../types/fablePvpProtocol";
import type {
  FablePlayer,
  FablePressRoomType,
  FablePvpDefense,
  FablePvpDuel,
  FablePvpRoomType,
  FablePvpRound,
  RoomType,
} from "../types/roomType";
import { calculateExp } from "./calculateExpHelper";
import { calculateSouls } from "./calculateSoulsHelper";
import { buildFableStatus, getFableSkillCost } from "./fableWounds";
import { initializeFablePlayer } from "./initializeFablePveRoom";
import { applyFableStrike } from "./resolveFableExchange";

type FightSocket = Bun.ServerWebSocket<{ heroId?: string }>;
type Payload<T> = Omit<T, "type">;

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

const roundKey = (room: FablePvpRoomType, round: FablePvpRound, step: string) =>
  `${room.id}:${round.roundNumber}:${step}`;

const toRoomSnapshot = (
  room: FablePvpRoomType | FablePressRoomType,
): RoomType => ({
  ...room,
  rounds: [],
});

const vitals = (room: FablePvpRoomType) => ({
  hp: Object.fromEntries(room.players.map(player => [player.id, player.hp])),
  stamina: Object.fromEntries(
    room.players.map(player => [player.id, player.stamina]),
  ),
  status: buildFableStatus(room),
});

const sendTo = (heroId: string, message: unknown) =>
  userSockets.get(heroId)?.send(JSON.stringify(message));

const publish = (server: Bun.Server, room: { id: string }, message: unknown) =>
  server.publish(room.id, JSON.stringify(message));

const currentRound = (room: FablePvpRoomType) =>
  room.rounds.find(round => round.roundNumber === room.currentRound);

const isLive = (room: FablePvpRoomType | undefined): room is FablePvpRoomType =>
  !!room && room.status === "active" && !room.matchResult;

const reject = (
  ws: FightSocket,
  payload: { roomId: string; roundNumber: number },
  action: FablePvpAction,
  reason: FablePvpRejectionReason,
) => {
  const message: FablePvpRejectedMessage = {
    type: "pvpCommitRejected",
    roomId: payload.roomId,
    roundNumber: payload.roundNumber,
    action,
    reason,
  };
  ws.send(JSON.stringify(message));
};

// Shared guard: live room, socket owns the hero, payload targets the current round.
const loadRound = (
  ws: FightSocket,
  payload: { roomId: string; roundNumber: number; heroId: string },
  action: FablePvpAction,
) => {
  const room = fablePvpRoomsCache.get(payload.roomId);
  if (!isLive(room)) return reject(ws, payload, action, "invalid_room");
  if (
    ws.data.heroId !== payload.heroId ||
    userSockets.get(payload.heroId) !== ws ||
    !room.players.some(player => player.id === payload.heroId)
  ) {
    return reject(ws, payload, action, "identity_mismatch");
  }
  const round = currentRound(room);
  if (!round || round.roundNumber !== payload.roundNumber) {
    return reject(ws, payload, action, "stale_round");
  }
  return { room, round };
};

const createDuel = (attacker: FablePlayer, defender: FablePlayer): FablePvpDuel => ({
  attackerId: attacker.id,
  defenderId: defender.id,
  strike: null,
  bracedAtMs: null,
  defense: null,
  defenseDeadlineAtMs: null,
  result: null,
});

const beginPlanning = (
  server: Bun.Server,
  room: FablePvpRoomType,
  roundNumber: number,
) => {
  const [first, second] = room.players;
  const round: FablePvpRound = {
    roundNumber,
    phase: "planning",
    planDeadlineAtMs: Date.now() + PVP_PLAN_DEADLINE_MS,
    braceDeadlineAtMs: null,
    duels: [createDuel(first, second), createDuel(second, first)],
    results: [],
  };
  room.currentRound = roundNumber;
  room.rounds.push(round);
  setTimer(roundKey(room, round, "plan"), round.planDeadlineAtMs, () =>
    openBracing(server, room.id, roundNumber),
  );

  const message: FablePvpPlanningStartedMessage = {
    type: "pvpPlanningStarted",
    roomId: room.id,
    roundNumber,
    planDeadlineAtMs: round.planDeadlineAtMs,
    ...vitals(room),
  };
  publish(server, room, message);
};

export const startFablePvpRoom = (
  server: Bun.Server,
  legacyRoom: RoomType,
  startedAtMs = Date.now(),
) => {
  if (legacyRoom.players.length !== 2) {
    throw new Error("Fable PvP rooms require exactly two players");
  }
  const [first, second] = legacyRoom.players;
  const room: FablePvpRoomType = {
    ...legacyRoom,
    combatVersion: "fable_v2",
    isPvp: true,
    status: "active",
    startTime: startedAtMs,
    currentRound: 0,
    players: [initializeFablePlayer(first), initializeFablePlayer(second)],
    rounds: [],
  };

  fablePvpRoomsCache.set(room.id, room);
  for (const player of room.players) {
    userRoomsCache.set(player.id, { id: room.id, isPvp: true });
    userSockets.get(player.id)?.subscribe(room.id);
    const activeHero = activeHeroesCache.get(player.id);
    if (activeHero) activeHero.status = "busy";
  }
  publish(server, room, {
    type: "personal_room_update",
    data: toRoomSnapshot(room),
  });
  beginPlanning(server, room, 1);
  return room;
};

export const commitFablePvpPlan = (
  server: Bun.Server,
  ws: FightSocket,
  payload: Payload<FablePvpCommitPlanMessage>,
) => {
  const loaded = loadRound(ws, payload, "plan");
  if (!loaded) return;
  const { room, round } = loaded;
  if (round.phase !== "planning") {
    return reject(ws, payload, "plan", "stale_round");
  }

  const duel = round.duels.find(item => item.attackerId === payload.heroId);
  const attacker = room.players.find(player => player.id === payload.heroId);
  if (!duel || !attacker) return reject(ws, payload, "plan", "stale_round");
  if (duel.strike) return reject(ws, payload, "plan", "duplicate_commit");
  if (!DIRECTIONS.includes(payload.direction)) {
    return reject(ws, payload, "plan", "invalid_direction");
  }
  if (!isSkillId(payload.skillId)) {
    return reject(ws, payload, "plan", "unknown_skill");
  }
  const skill = COMBAT_SKILLS[payload.skillId];
  if (skill.id !== "basic" && !attacker.skillLoadout.includes(skill.id)) {
    return reject(ws, payload, "plan", "skill_not_equipped");
  }
  if (skill.requiresParryBuff && !attacker.nextStrikeBuff) {
    return reject(ws, payload, "plan", "skill_unavailable");
  }
  const skillCost = getFableSkillCost(skill, attacker);
  if (attacker.stamina < skillCost) {
    return reject(ws, payload, "plan", "insufficient_stamina");
  }

  attacker.stamina -= skillCost;
  duel.strike = {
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

  const committed: FablePvpPlanCommittedMessage = {
    type: "pvpPlanCommitted",
    roomId: room.id,
    roundNumber: round.roundNumber,
    skillId: skill.id,
    direction: payload.direction,
    stamina: attacker.stamina,
  };
  ws.send(JSON.stringify(committed));

  const progress: FablePvpPlanProgressMessage = {
    type: "pvpPlanProgress",
    roomId: room.id,
    roundNumber: round.roundNumber,
    plannedIds: round.duels
      .filter(item => item.strike !== null)
      .map(item => item.attackerId),
  };
  publish(server, room, progress);

  if (round.duels.every(item => item.strike !== null)) {
    openBracing(server, room.id, round.roundNumber);
  }
};

const openBracing = (server: Bun.Server, roomId: string, roundNumber: number) => {
  const room = fablePvpRoomsCache.get(roomId);
  const round = room && currentRound(room);
  if (
    !isLive(room) ||
    !round ||
    round.roundNumber !== roundNumber ||
    round.phase !== "planning"
  ) {
    return;
  }

  clearTimer(roundKey(room, round, "plan"));
  round.phase = "bracing";
  round.braceDeadlineAtMs = Date.now() + PVP_BRACE_WINDOW_MS;

  for (const duel of round.duels) {
    if (!duel.strike) forfeitDuel(server, room, round, duel);
  }

  for (const player of room.players) {
    const incomingDuel = round.duels.find(duel => duel.defenderId === player.id);
    const opened: FablePvpBraceOpenedMessage = {
      type: "pvpBraceOpened",
      roomId: room.id,
      roundNumber,
      braceDeadlineAtMs: round.braceDeadlineAtMs,
      incoming: !!incomingDuel?.strike && !incomingDuel.result,
    };
    sendTo(player.id, opened);
  }

  setTimer(roundKey(room, round, "brace"), round.braceDeadlineAtMs, () =>
    expireBrace(server, room.id, roundNumber),
  );
  completeRoundIfDone(server, room, round);
};

const expireBrace = (server: Bun.Server, roomId: string, roundNumber: number) => {
  const room = fablePvpRoomsCache.get(roomId);
  const round = room && currentRound(room);
  if (!isLive(room) || !round || round.roundNumber !== roundNumber) return;
  if (round.phase !== "bracing") return;

  for (const duel of round.duels) {
    if (duel.strike && duel.bracedAtMs === null && !duel.result) {
      resolveDuel(server, room, round, duel, null, { braceMissed: true });
    }
  }
};

export const braceFablePvp = (
  server: Bun.Server,
  ws: FightSocket,
  payload: Payload<FablePvpBraceMessage>,
) => {
  const loaded = loadRound(ws, payload, "brace");
  if (!loaded) return;
  const { room, round } = loaded;
  if (round.phase !== "bracing") {
    return reject(ws, payload, "brace", "stale_round");
  }
  const duel = round.duels.find(item => item.defenderId === payload.heroId);
  if (!duel?.strike || duel.result) {
    return reject(ws, payload, "brace", "no_incoming_strike");
  }
  if (duel.bracedAtMs !== null) {
    return reject(ws, payload, "brace", "duplicate_commit");
  }
  const nowMs = Date.now();
  if (round.braceDeadlineAtMs === null || nowMs > round.braceDeadlineAtMs) {
    return reject(ws, payload, "brace", "deadline_expired");
  }

  duel.bracedAtMs = nowMs;
  duel.defenseDeadlineAtMs = nowMs + DEFENSE_COMMIT_DEADLINE_MS;
  setTimer(
    roundKey(room, round, `defense:${duel.defenderId}`),
    duel.defenseDeadlineAtMs,
    () => {
      if (!isLive(room) || duel.result) return;
      resolveDuel(server, room, round, duel, null);
    },
  );

  const incoming: FablePvpIncomingStrikeMessage = {
    type: "pvpIncomingStrike",
    roomId: room.id,
    roundNumber: round.roundNumber,
    direction: duel.strike.direction,
  };
  ws.send(JSON.stringify(incoming));
};

export const commitFablePvpDefense = (
  server: Bun.Server,
  ws: FightSocket,
  payload: Payload<FablePvpCommitDefenseMessage>,
) => {
  const loaded = loadRound(ws, payload, "defense");
  if (!loaded) return;
  const { room, round } = loaded;
  const duel = round.duels.find(item => item.defenderId === payload.heroId);
  if (round.phase !== "bracing" || !duel?.strike) {
    return reject(ws, payload, "defense", "stale_round");
  }
  if (duel.bracedAtMs === null) {
    return reject(ws, payload, "defense", "not_braced");
  }
  if (duel.defense || duel.result) {
    return reject(ws, payload, "defense", "duplicate_commit");
  }
  if (!DIRECTIONS.includes(payload.direction)) {
    return reject(ws, payload, "defense", "invalid_direction");
  }
  if (
    !Number.isInteger(payload.blockOffsetMs) ||
    payload.blockOffsetMs < MIN_BLOCK_OFFSET_MS ||
    payload.blockOffsetMs > MAX_BLOCK_OFFSET_MS
  ) {
    return reject(ws, payload, "defense", "invalid_offset");
  }
  const nowMs = Date.now();
  if (duel.defenseDeadlineAtMs === null || nowMs > duel.defenseDeadlineAtMs) {
    return reject(ws, payload, "defense", "deadline_expired");
  }

  // The swipe cannot precede the windup the client was shown, so too-early receipts miss.
  const elapsedSinceBraceMs = nowMs - duel.bracedAtMs;
  const forceMiss =
    elapsedSinceBraceMs + PVP_TIMING_SLACK_MS < WINDUP_MS - payload.blockOffsetMs;

  resolveDuel(
    server,
    room,
    round,
    duel,
    {
      direction: payload.direction,
      blockOffsetMs: payload.blockOffsetMs,
      committedAtMs: nowMs,
    },
    { forceMiss },
  );
};

const publishResult = (
  server: Bun.Server,
  room: FablePvpRoomType,
  round: FablePvpRound,
  duel: FablePvpDuel,
  result: FablePvpStrikeResult,
) => {
  duel.result = result;
  round.results.push(result);
  const message: FablePvpStrikeResolvedMessage = {
    type: "pvpStrikeResolved",
    roomId: room.id,
    roundNumber: round.roundNumber,
    ...result,
  };
  publish(server, room, message);
};

const forfeitDuel = (
  server: Bun.Server,
  room: FablePvpRoomType,
  round: FablePvpRound,
  duel: FablePvpDuel,
) => {
  if (duel.result) return;
  publishResult(server, room, round, duel, {
    exchangeIndex: room.players[0].id === duel.attackerId ? 0 : 1,
    attackerId: duel.attackerId,
    defenderId: duel.defenderId,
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
};

const resolveDuel = (
  server: Bun.Server,
  room: FablePvpRoomType,
  round: FablePvpRound,
  duel: FablePvpDuel,
  defense: FablePvpDefense | null,
  options: { braceMissed?: boolean; forceMiss?: boolean } = {},
) => {
  if (duel.result || !duel.strike) return;
  const attacker = room.players.find(player => player.id === duel.attackerId);
  const defender = room.players.find(player => player.id === duel.defenderId);
  if (!attacker || !defender) return;

  clearTimer(roundKey(room, round, `defense:${duel.defenderId}`));
  duel.defense = defense;
  const outcome = applyFableStrike({
    room,
    attacker,
    defender,
    strike: duel.strike,
    defense,
    forceMiss: options.forceMiss,
  });
  publishResult(server, room, round, duel, {
    exchangeIndex: room.players[0].id === duel.attackerId ? 0 : 1,
    attackerId: duel.attackerId,
    defenderId: duel.defenderId,
    ...outcome,
    ...(options.braceMissed ? { braceMissed: true } : {}),
  });
  completeRoundIfDone(server, room, round);
};

const completeRoundIfDone = (
  server: Bun.Server,
  room: FablePvpRoomType,
  round: FablePvpRound,
) => {
  if (round.phase !== "bracing" || round.duels.some(duel => !duel.result)) {
    return;
  }
  round.phase = "resolved";
  clearTimer(roundKey(room, round, "brace"));

  const resolved: FablePvpRoundResolvedMessage = {
    type: "pvpRoundResolved",
    roomId: room.id,
    roundNumber: round.roundNumber,
    results: round.results,
  };
  publish(server, room, resolved);

  setTimer(roundKey(room, round, "advance"), Date.now() + PVP_ROUND_PAUSE_MS, () => {
    if (!isLive(room) || room.currentRound !== round.roundNumber) return;
    if (room.players.some(player => player.hp <= 0)) {
      void finalizeFableDuel(
        server,
        room,
        heroId => countLandedCrits(room, heroId),
        () => fablePvpRoomsCache.delete(room.id),
      ).catch(error =>
        console.error(`[fable-pvp] Failed to finalize room ${room.id}`, error),
      );
      return;
    }
    beginPlanning(server, room, round.roundNumber + 1);
  });
};

const countLandedCrits = (room: FablePvpRoomType, heroId: string) =>
  room.rounds.reduce(
    (total, round) =>
      total +
      round.duels.filter(
        duel =>
          duel.attackerId === heroId &&
          duel.result?.isCrit &&
          duel.result.damage > 0,
      ).length,
    0,
  );

// Shared by Brace and Press/Recover rooms: persists HP, crits, and winner rewards once.
export const finalizeFableDuel = async (
  server: Bun.Server,
  room: FablePvpRoomType | FablePressRoomType,
  countCrits: (heroId: string) => number,
  removeRoom: () => void,
) => {
  room.status = "finished";
  clearRoomTimers(room.id);

  const [first, second] = room.players;
  const isDraw = first.hp <= 0 && second.hp <= 0;
  const winner = isDraw ? null : first.hp <= 0 ? second : first;
  const loser = winner ? (winner === first ? second : first) : null;

  try {
    for (const player of room.players) {
      await updateHeroCurrHp({ heroId: player.id, currHp: player.hp });
      await incrementHeroCriticalStrikes(player.id, countCrits(player.id));
      const activeHero = activeHeroesCache.get(player.id);
      if (activeHero) {
        activeHero.currHp = player.hp;
        activeHero.status = "idle";
      }
    }

    if (winner && loser) {
      const exp = calculateExp(true, winner.lvl, loser.lvl, false);
      const souls = calculateSouls(true, winner.lvl, loser.lvl, false);
      const isLvlUp = winner.exp + exp >= expMap[winner.lvl + 1];
      await updateHeroAfterFight({
        heroId: winner.id,
        exp: winner.exp + exp,
        lvl: isLvlUp ? winner.lvl + 1 : winner.lvl,
        statsPoints: isLvlUp ? winner.statsPoints + 5 : winner.statsPoints,
        souls: winner.souls + souls,
        shards: { a: winner.shardsA, b: winner.shardsB, c: winner.shardsC },
      });
      const activeWinner = activeHeroesCache.get(winner.id);
      if (isLvlUp && activeWinner) activeWinner.lvl++;
      room.matchResult = {
        isDraw: false,
        winnerId: winner.id,
        winnerName: winner.name,
        exp,
        souls,
        shardsA: 0,
        shardsB: 0,
        shardsC: 0,
      };
    } else {
      room.matchResult = { isDraw: true, exp: 0 };
    }
  } finally {
    room.matchResult ??= isDraw
      ? { isDraw: true, exp: 0 }
      : { isDraw: false, winnerId: winner?.id, winnerName: winner?.name };
    publish(server, room, {
      type: "personal_room_update",
      data: toRoomSnapshot(room),
    });
    for (const player of room.players) {
      if (userRoomsCache.get(player.id)?.id === room.id) {
        userRoomsCache.delete(player.id);
      }
    }
    removeRoom();
  }
};

export const sendFablePvpSnapshot = (
  ws: FightSocket,
  heroId: string,
  serverNowMs = Date.now(),
) => {
  const mapping = userRoomsCache.get(heroId);
  const room = mapping ? fablePvpRoomsCache.get(mapping.id) : undefined;
  const player = room?.players.find(candidate => candidate.id === heroId);
  if (!room || !player) return false;

  ws.subscribe(room.id);
  ws.send(
    JSON.stringify({ type: "personal_room_update", data: toRoomSnapshot(room) }),
  );

  const round = currentRound(room);
  if (!isLive(room) || !round) return true;

  const ownDuel = round.duels.find(duel => duel.attackerId === heroId);
  const incomingDuel = round.duels.find(duel => duel.defenderId === heroId);
  const braced = incomingDuel?.bracedAtMs != null;
  const snapshot: FablePvpSnapshotMessage = {
    type: "pvpSnapshot",
    roomId: room.id,
    roundNumber: round.roundNumber,
    serverNowMs,
    phase: round.phase,
    planDeadlineAtMs: round.planDeadlineAtMs,
    braceDeadlineAtMs: round.braceDeadlineAtMs,
    ownPlan: ownDuel?.strike
      ? { skillId: ownDuel.strike.skillId, direction: ownDuel.strike.direction }
      : null,
    plannedIds: round.duels
      .filter(duel => duel.strike !== null)
      .map(duel => duel.attackerId),
    incoming:
      round.phase === "planning"
        ? null
        : !!incomingDuel?.strike && !incomingDuel.result?.forfeitReason,
    braced,
    incomingDirection:
      braced && incomingDuel?.strike ? incomingDuel.strike.direction : null,
    impactAtMs:
      braced && incomingDuel?.bracedAtMs != null
        ? incomingDuel.bracedAtMs + WINDUP_MS
        : null,
    defended: !!incomingDuel?.defense || !!incomingDuel?.result,
    results: round.results,
    ...vitals(room),
    parryBuffActive: player.nextStrikeBuff !== undefined,
  };
  ws.send(JSON.stringify(snapshot));
  return true;
};

export const inspectFablePvpTimers = (roomId: string) =>
  [...timers.keys()].filter(key => key.startsWith(`${roomId}:`));
