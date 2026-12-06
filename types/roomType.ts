import type { InventoryItemType } from "./itemsType";
import type {
  BlockTier,
  ExchangeIndex,
  ExchangeState,
  FableExchangeResolvedPayload,
  FightDirection,
  SkillId,
  WoundZone,
} from "./fableProtocol";
import type { FablePvpPhase, FablePvpStrikeResult } from "./fablePvpProtocol";
import type { PvpMode } from "./fableDuelProtocol";

export type Player = {
  id: string;
  name: string;
  avatar?: number | null;
  hp: number; //current Health
  maxHp: number; //initial Health
  stats: {
    baseDamageBoost: number;
    critChance: number;
    critMultiplier: number;
    evadeChance: number;
    bleedChance: number;
    bleedDamage: number;
    maxBleedStacks: number;
    skillCritChance: number;
  };
  history: {
    win: number;
    loss: number;
  };
  lvl: number;
  exp: number;
  statsPoints: number;
  souls: number;
  shardsA: number;
  shardsB: number;
  shardsC: number;
  items: InventoryItemType[];
  skillLoadout?: SkillId[];
  criticalStrikes?: number;
};

export type Round = {
  roundNumber: number;
  attackSelections: {
    playerId: string;
    attackZone: number;
    attackTime: number;
  }[];
  blockSelections: {
    playerId: string;
    blockZone: number;
    blockTime: number;
  }[];
  results: {
    playerId: string;
    hp: number;
    incomingDamage?: number;
    outgoingDamage?: number;
    isCrit?: boolean;
    isEvade?: boolean;
    isBlocked?: boolean;
    block: string; //in %
    attackZne: number;
    blockZne: number;
  }[];
};

export type RoomType = {
  id: string; //Might not need it since the kay value is already a roomId?
  status: "waiting" | "active" | "finished";
  createdAt: Date; // Date.now()
  startTime: number; // Date.now()
  turnTimeLimit: number; //seconds, default 30 or 60?

  matchResult?: {
    isDraw: boolean;
    winnerId?: string;
    winnerName?: string;
    exp?: number;
    souls?: number;
    shardsA?: number;
    shardsB?: number;
    shardsC?: number;
  };

  creator: {
    heroId: string;
    nickname: string;
    level: number;
    //Should include more user data such as level, maybe some stats
  };

  currentRound: number;

  players: Player[];
  rounds: Round[]; //New roudn is always added as 0 index el into this array
  isPvp: boolean;
  pvpMode?: PvpMode;
  // A challenger's join request is awaiting the creator's answer.
  joinPending?: boolean;
  isDungeon?: boolean;
  shardsType?: string; //  a = greenForge, b = blueForge, c = purpleForge
};

export type FablePlayer = Omit<Player, "skillLoadout"> & {
  skillLoadout: SkillId[];
  stamina: number;
  maxStamina: number;
  nextStrikeBuff?: {
    damageMult: number;
  };
  blockDisabled?: boolean;
  // Zones with one clean hit, and zones wounded for the rest of the fight.
  marks?: WoundZone[];
  wounds?: WoundZone[];
  // Values are snapshotted from the fighter who applied it.
  bleed?: {
    stacks: number;
    maxStacks: number;
    damagePerStack: number;
    appliedBy: string;
  };
};

export type FableExchange = {
  exchangeIndex: ExchangeIndex;
  attackerId: string;
  defenderId: string;
  state: ExchangeState;
  strike: {
    skillId: SkillId;
    direction: FightDirection;
    committedAtMs: number;
    damageBuff: { damageMult: number } | null;
  } | null;
  defense: {
    direction: FightDirection;
    blockOffsetMs: number;
    committedAtMs: number;
  } | null;
  blockTier: BlockTier | null;
  deadlines: {
    attackAtMs: number | null;
    blockAtMs: number | null;
  };
  resolution: FableExchangeResolvedPayload | null;
};

export type FableRound = {
  roundNumber: number;
  activeExchangeIndex: ExchangeIndex;
  exchanges: [FableExchange, FableExchange];
  results: FableExchangeResolvedPayload[];
};

export type FableRoomType = Omit<RoomType, "isPvp" | "players" | "rounds"> & {
  combatVersion: "fable_v2";
  preparationExpiresAtMs?: number;
  isPvp: false;
  players: [FablePlayer, FablePlayer];
  rounds: FableRound[];
};

export type FablePvpStrike = NonNullable<FableExchange["strike"]>;
export type FablePvpDefense = NonNullable<FableExchange["defense"]>;

// One fighter's sealed strike against the other, faced once the defender braces.
export type FablePvpDuel = {
  attackerId: string;
  defenderId: string;
  strike: FablePvpStrike | null;
  bracedAtMs: number | null;
  defense: FablePvpDefense | null;
  defenseDeadlineAtMs: number | null;
  result: FablePvpStrikeResult | null;
};

export type FablePvpRound = {
  roundNumber: number;
  phase: FablePvpPhase;
  planDeadlineAtMs: number;
  braceDeadlineAtMs: number | null;
  // duels[i] is the strike of players[i].
  duels: [FablePvpDuel, FablePvpDuel];
  results: FablePvpStrikeResult[];
};

export type FablePvpRoomType = Omit<
  RoomType,
  "isPvp" | "players" | "rounds"
> & {
  combatVersion: "fable_v2";
  isPvp: true;
  players: [FablePlayer, FablePlayer];
  rounds: FablePvpRound[];
};

// Turn PvP: each round is one fighter's turn with a single live strike.
export type FableTurnRoomType = Omit<
  FableRoomType,
  "isPvp" | "preparationExpiresAtMs"
> & {
  isPvp: true;
  pvpMode: "turns";
  readyIds: string[];
};

export type UserRoomType = {
  id: string;
  isPvp: boolean;
  heroName?: string;
  heroLvl?: number;
  heroId?: string;
};
