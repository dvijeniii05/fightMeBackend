export const WINDUP_MS = 900;
export const PERFECT_BLOCK_MS = 150;
// Valid only before impact: 0 <= attackTime - blockTime <= tolerance.
export const BLOCK_TOLERANCE_MS = 400;
export const BASIC_BLOCK_REDUCTION = 0.6;
export const PARRY_BUFF_MULT = 1.25;
export const HITSTOP_MS = 100;
export const FIGHT_STAMINA = 100;
export const ATTACK_PICK_DEADLINE_MS = 30_000;
export const DEFENSE_COMMIT_DEADLINE_MS = 2300;
export const INTER_EXCHANGE_PAUSE_MS = 1200;
export const INTER_ROUND_PAUSE_MS = 1500;
export const MIN_RESULT_DISPLAY_MS = 500;
export const PVP_PLAN_DEADLINE_MS = 30_000;
export const PVP_BRACE_WINDOW_MS = 10_000;
// Covers own-defense presentation plus the own-strike recap on each client.
export const PVP_ROUND_PAUSE_MS = 4000;
// A defense cannot reach the server sooner than braceAt + (windup - offset).
export const PVP_TIMING_SLACK_MS = 50;
// Turn PvP: both scenes must report ready within this window, else the duel starts anyway.
export const DUEL_PREPARATION_MS = 15_000;
export const DUEL_COUNTDOWN_MS = 3000;
export const JOIN_REQUEST_WINDOW_MS = 60_000;
