// Chosen by the room creator; "turns" alternates one live strike per turn.
export type PvpMode = "brace" | "turns";

export type DuelFighterInfo = {
  heroId: string;
  nickname: string;
  level: number;
};

export type JoinRequestEndReason =
  | "accepted"
  | "declined"
  | "expired"
  | "cancelled"
  | "unavailable";

// windowMs values are relative to receipt, so device clock drift does not matter.

// Server -> room creator.
export type JoinRequestMessage = {
  type: "joinRequest";
  roomId: string;
  challenger: DuelFighterInfo;
  windowMs: number;
};

// Server -> challenger.
export type JoinRequestPendingMessage = {
  type: "joinRequestPending";
  roomId: string;
  creator: DuelFighterInfo;
  windowMs: number;
};

// Server -> creator and challenger.
export type JoinRequestEndedMessage = {
  type: "joinRequestEnded";
  roomId: string;
  reason: JoinRequestEndReason;
};

// Client (creator) -> Server.
export type JoinResponseMessage = {
  type: "joinResponse";
  roomId: string;
  heroId: string;
  accept: boolean;
};

// Client (challenger) -> Server.
export type JoinCancelMessage = {
  type: "joinCancel";
  roomId: string;
  heroId: string;
};

// Client (creator) -> Server.
export type CloseRoomMessage = {
  type: "closeRoom";
  roomId: string;
  heroId: string;
};

// Server -> creator when a waiting PvP room is closed or replaced.
export type RoomClosedMessage = {
  type: "roomClosed";
  roomId: string;
};

// Server -> both fighters once both turn-duel scenes are ready.
export type DuelCountdownMessage = {
  type: "duelCountdown";
  roomId: string;
  windowMs: number;
};

export type DuelServerMessage =
  | JoinRequestMessage
  | JoinRequestPendingMessage
  | JoinRequestEndedMessage
  | RoomClosedMessage
  | DuelCountdownMessage;
