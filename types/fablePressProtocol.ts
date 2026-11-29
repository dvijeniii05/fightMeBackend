import type { ExchangeIndex } from "./fableProtocol";

// Chosen by the room creator; "press" runs alternating live turns with Press/Recover.
export type PvpMode = "brace" | "press";

type FablePressMessageBase = {
  roomId: string;
  roundNumber: number;
  exchangeIndex: ExchangeIndex;
};

// Server -> attacker only, after a clean opening hit. windowMs is relative to receipt.
export type FablePressOfferedMessage = FablePressMessageBase & {
  type: "pressOffered";
  windowMs: number;
};

// Client -> Server. No reply by the deadline counts as Recover.
export type FablePressChoiceMessage = FablePressMessageBase & {
  type: "pressChoice";
  heroId: string;
  press: boolean;
};
