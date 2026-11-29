import type {
  FableExchangeResolvedPayload,
  FighterStatus,
  FightDirection,
  SkillId,
} from "./fableProtocol";

// Brace PvP round: both fighters seal a strike, then each braces to face the other's.
export type FablePvpPhase = "planning" | "bracing" | "resolved";
export type FablePvpAction = "plan" | "brace" | "defense";
export type FablePvpRejectionReason =
  | "invalid_room"
  | "identity_mismatch"
  | "stale_round"
  | "duplicate_commit"
  | "invalid_direction"
  | "unknown_skill"
  | "skill_not_equipped"
  | "skill_unavailable"
  | "insufficient_stamina"
  | "no_incoming_strike"
  | "not_braced"
  | "invalid_offset"
  | "deadline_expired";

// exchangeIndex is the attacker's index in room.players.
export type FablePvpStrikeResult = FableExchangeResolvedPayload & {
  attackerId: string;
  defenderId: string;
  braceMissed?: boolean;
};

type FablePvpRoundBase = {
  roomId: string;
  roundNumber: number;
};

export type FablePvpCommitPlanMessage = FablePvpRoundBase & {
  type: "pvpCommitPlan";
  heroId: string;
  skillId: SkillId;
  direction: FightDirection;
};

export type FablePvpBraceMessage = FablePvpRoundBase & {
  type: "pvpBrace";
  heroId: string;
};

export type FablePvpCommitDefenseMessage = FablePvpRoundBase & {
  type: "pvpCommitDefense";
  heroId: string;
  direction: FightDirection;
  blockOffsetMs: number;
};

export type FablePvpPlanningStartedMessage = FablePvpRoundBase & {
  type: "pvpPlanningStarted";
  planDeadlineAtMs: number;
  hp: Record<string, number>;
  stamina: Record<string, number>;
  status: Record<string, FighterStatus>;
};

export type FablePvpPlanCommittedMessage = FablePvpRoundBase & {
  type: "pvpPlanCommitted";
  skillId: SkillId;
  direction: FightDirection;
  stamina: number;
};

export type FablePvpPlanProgressMessage = FablePvpRoundBase & {
  type: "pvpPlanProgress";
  plannedIds: string[];
};

export type FablePvpBraceOpenedMessage = FablePvpRoundBase & {
  type: "pvpBraceOpened";
  braceDeadlineAtMs: number;
  incoming: boolean;
};

export type FablePvpIncomingStrikeMessage = FablePvpRoundBase & {
  type: "pvpIncomingStrike";
  direction: FightDirection;
};

export type FablePvpStrikeResolvedMessage = FablePvpRoundBase & {
  type: "pvpStrikeResolved";
} & FablePvpStrikeResult;

export type FablePvpRoundResolvedMessage = FablePvpRoundBase & {
  type: "pvpRoundResolved";
  results: FablePvpStrikeResult[];
};

export type FablePvpRejectedMessage = FablePvpRoundBase & {
  type: "pvpCommitRejected";
  action: FablePvpAction;
  reason: FablePvpRejectionReason;
};

export type FablePvpSnapshotMessage = FablePvpRoundBase & {
  type: "pvpSnapshot";
  serverNowMs: number;
  phase: FablePvpPhase;
  planDeadlineAtMs: number;
  braceDeadlineAtMs: number | null;
  ownPlan: { skillId: SkillId; direction: FightDirection } | null;
  plannedIds: string[];
  incoming: boolean | null;
  braced: boolean;
  incomingDirection: FightDirection | null;
  impactAtMs: number | null;
  defended: boolean;
  results: FablePvpStrikeResult[];
  hp: Record<string, number>;
  stamina: Record<string, number>;
  status: Record<string, FighterStatus>;
  parryBuffActive: boolean;
};

export type FablePvpClientMessage =
  | FablePvpCommitPlanMessage
  | FablePvpBraceMessage
  | FablePvpCommitDefenseMessage;

export type FablePvpServerMessage =
  | FablePvpPlanningStartedMessage
  | FablePvpPlanCommittedMessage
  | FablePvpPlanProgressMessage
  | FablePvpBraceOpenedMessage
  | FablePvpIncomingStrikeMessage
  | FablePvpStrikeResolvedMessage
  | FablePvpRoundResolvedMessage
  | FablePvpRejectedMessage
  | FablePvpSnapshotMessage;
