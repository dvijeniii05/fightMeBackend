export type CombatVersion = "legacy" | "fable_v2";

export type FightDirection = "up" | "right" | "down" | "left";
export type SkillId =
  | "basic"
  | "precise"
  | "heavy"
  | "sunder"
  | "leech"
  | "hidden"
  | "perfect";
export type BlockTier = "perfect" | "basic" | "none";
export type WoundZone = "head" | "rightHand" | "leftHand" | "body";
export type StatusEffectType =
  | "parry_buff"
  | "mark"
  | "wound"
  | "block_denied"
  | "bleed";
export type StatusEffectEnd =
  | "next_strike"
  | "parry_or_wound"
  | "fight_end"
  | "next_defense";

export type FighterStatusEffect = {
  // Stable per fighter: "parry_buff", "mark:head", "wound:head", "block_denied", "bleed".
  id: string;
  type: StatusEffectType;
  kind: "buff" | "debuff";
  zone: WoundZone | null;
  // parry_buff: damage multiplier; mark: clean hits so far; wound: signed percent; block_denied: defenses; bleed: stacks.
  value: number;
  // mark: hits needed for a wound; bleed: max stacks; otherwise null.
  max: number | null;
  endsOn: StatusEffectEnd;
  appliedBy: string | null;
  // bleed only: HP lost on each tick.
  tickDamage?: number;
};

export type FighterStatus = {
  effects: FighterStatusEffect[];
  wounds: number;
  maxWounds: number;
};

export type FableForfeitReason = "attack_timeout";
export type ExchangeState = "awaiting_attack" | "awaiting_block" | "resolved";
export type ExchangeIndex = 0 | 1;
export type StrikeCommitRejectionReason =
  | "invalid_room"
  | "identity_mismatch"
  | "stale_exchange"
  | "not_attacker"
  | "duplicate_commit"
  | "invalid_direction"
  | "unknown_skill"
  | "skill_not_equipped"
  | "skill_unavailable"
  | "insufficient_stamina";
export type DefenseCommitRejectionReason =
  | "invalid_room"
  | "identity_mismatch"
  | "stale_exchange"
  | "not_defender"
  | "duplicate_commit"
  | "invalid_direction"
  | "invalid_offset"
  | "deadline_expired";

type FableExchangeMessageBase = {
  roomId: string;
  roundNumber: number;
  exchangeIndex: ExchangeIndex;
};

export type FableCommitStrikeMessage = FableExchangeMessageBase & {
  type: "commitStrike";
  heroId: string;
  skillId: SkillId;
  direction: FightDirection;
};

export type FableCommitDefenseMessage = FableExchangeMessageBase & {
  type: "commitDefense";
  heroId: string;
  direction: FightDirection;
  blockOffsetMs: number;
};

export type FableExchangeStartedMessage = FableExchangeMessageBase & {
  type: "exchangeStarted";
  attackerId: string;
};

export type FableIncomingStrikeMessage = FableExchangeMessageBase & {
  type: "incomingStrike";
  direction: FightDirection;
};

export type FableStrikeCommittedMessage = FableExchangeMessageBase & {
  type: "strikeCommitted";
  skillId: SkillId;
  direction: FightDirection;
  stamina: number;
};

export type FableExchangeSnapshotMessage = FableExchangeMessageBase & {
  type: "exchangeSnapshot";
  serverNowMs: number;
  state: ExchangeState;
  attackerId: string;
  defenderId: string;
  strike: {
    skillId: SkillId | null;
    direction: FightDirection;
  } | null;
  defense: {
    direction: FightDirection;
    blockOffsetMs: number;
  } | null;
  hp: Record<string, number>;
  stamina: Record<string, number>;
  status: Record<string, FighterStatus>;
  parryBuffActive: boolean;
  attackDeadlineAtMs: number | null;
  impactAtMs: number | null;
  defenseDeadlineAtMs: number | null;
};

export type FableStrikeCommitRejectedMessage = FableExchangeMessageBase & {
  type: "strikeCommitRejected";
  reason: StrikeCommitRejectionReason;
};

export type FableDefenseCommitRejectedMessage = FableExchangeMessageBase & {
  type: "defenseCommitRejected";
  reason: DefenseCommitRejectionReason;
};

export type FableExchangeResolvedPayload = {
  exchangeIndex: ExchangeIndex;
  skillId: SkillId | null;
  attackZone: FightDirection | null;
  blockZone: FightDirection | null;
  blockTier: BlockTier;
  isCrit: boolean;
  isEvade: boolean;
  damage: number;
  heal?: { playerId: string; amount: number };
  // The defender's bleed ticked after this strike; damage is already in hp.
  bleedTick?: { playerId: string; damage: number; stacks: number };
  // A successful bleed roll put a stack on this fighter; stacks is the new total.
  bleedApplied?: { playerId: string; stacks: number };
  hp: Record<string, number>;
  stamina: Record<string, number>;
  status: Record<string, FighterStatus>;
  forfeitReason?: FableForfeitReason;
  parryBuff?: { playerId: string };
};

export type FableExchangeResolvedMessage = {
  type: "exchangeResolved";
  roomId: string;
  roundNumber: number;
} & FableExchangeResolvedPayload;

export type FableRoundResolvedMessage = {
  type: "roundResolved";
  roomId: string;
  roundNumber: number;
  results: readonly FableExchangeResolvedPayload[];
};

export type FableClientMessage =
  | FableCommitStrikeMessage
  | FableCommitDefenseMessage;

export type FableServerMessage =
  | FableExchangeStartedMessage
  | FableIncomingStrikeMessage
  | FableStrikeCommittedMessage
  | FableExchangeSnapshotMessage
  | FableStrikeCommitRejectedMessage
  | FableDefenseCommitRejectedMessage
  | FableExchangeResolvedMessage
  | FableRoundResolvedMessage;

type ProtocolExample<T extends FableClientMessage | FableServerMessage> = T;

export type FableProtocolExamples = [
  ProtocolExample<{
    type: "commitStrike";
    roomId: "room-1";
    roundNumber: 1;
    exchangeIndex: 0;
    heroId: "hero-1";
    skillId: "precise";
    direction: "up";
  }>,
  ProtocolExample<{
    type: "commitDefense";
    roomId: "room-1";
    roundNumber: 1;
    exchangeIndex: 0;
    heroId: "hero-2";
    direction: "up";
    blockOffsetMs: 150;
  }>,
  ProtocolExample<{
    type: "exchangeStarted";
    roomId: "room-1";
    roundNumber: 1;
    exchangeIndex: 0;
    attackerId: "hero-1";
  }>,
  ProtocolExample<{
    type: "incomingStrike";
    roomId: "room-1";
    roundNumber: 1;
    exchangeIndex: 0;
    direction: "up";
  }>,
  ProtocolExample<{
    type: "strikeCommitted";
    roomId: "room-1";
    roundNumber: 1;
    exchangeIndex: 0;
    skillId: "precise";
    direction: "up";
    stamina: 70;
  }>,
  ProtocolExample<{
    type: "exchangeSnapshot";
    roomId: "room-1";
    roundNumber: 1;
    exchangeIndex: 0;
    serverNowMs: 1000;
    state: "awaiting_block";
    attackerId: "hero-1";
    defenderId: "hero-2";
    strike: { skillId: null; direction: "up" };
    defense: null;
    hp: { "hero-1": 1000; "hero-2": 1000 };
    stamina: { "hero-1": 70; "hero-2": 100 };
    status: {
      "hero-1": { effects: []; wounds: 0; maxWounds: 2 };
      "hero-2": {
        effects: [
          {
            id: "mark:head";
            type: "mark";
            kind: "debuff";
            zone: "head";
            value: 1;
            max: 2;
            endsOn: "parry_or_wound";
            appliedBy: "hero-1";
          },
        ];
        wounds: 0;
        maxWounds: 2;
      };
    };
    parryBuffActive: false;
    attackDeadlineAtMs: null;
    impactAtMs: 1900;
    defenseDeadlineAtMs: 3300;
  }>,
  ProtocolExample<{
    type: "strikeCommitRejected";
    roomId: "room-1";
    roundNumber: 1;
    exchangeIndex: 0;
    reason: "insufficient_stamina";
  }>,
  ProtocolExample<{
    type: "defenseCommitRejected";
    roomId: "room-1";
    roundNumber: 1;
    exchangeIndex: 0;
    reason: "invalid_offset";
  }>,
  ProtocolExample<{
    type: "exchangeResolved";
    roomId: "room-1";
    roundNumber: 1;
    exchangeIndex: 0;
    skillId: "precise";
    attackZone: "up";
    blockZone: "up";
    blockTier: "perfect";
    isCrit: true;
    isEvade: false;
    damage: 0;
    hp: { "hero-1": 1000; "hero-2": 1000 };
    stamina: { "hero-1": 70; "hero-2": 100 };
    status: {
      "hero-1": { effects: []; wounds: 0; maxWounds: 2 };
      "hero-2": {
        effects: [
          {
            id: "parry_buff";
            type: "parry_buff";
            kind: "buff";
            zone: null;
            value: 1.25;
            max: null;
            endsOn: "next_strike";
            appliedBy: "hero-2";
          },
        ];
        wounds: 0;
        maxWounds: 2;
      };
    };
    parryBuff: { playerId: "hero-2" };
  }>,
  ProtocolExample<{
    type: "roundResolved";
    roomId: "room-1";
    roundNumber: 1;
    results: [];
  }>,
];
