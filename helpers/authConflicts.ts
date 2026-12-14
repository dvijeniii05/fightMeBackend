import { randomBytes } from "node:crypto";
import type { AuthProvider } from "../drizzle/schema/account";

export type PendingAuthConflict = {
  provider: AuthProvider;
  subject: string;
  email: string | null;
  appleRefreshToken: string | null;
  guestAccountId: string;
  existingAccountId: string;
  guestHeroIds: string[];
  existingHeroIds: string[];
  installId: string | null;
  platform: string | null;
  expiresAt: number;
};

const CONFLICT_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_CONFLICTS = 2_000;

export const matchesConflictRoster = (
  previewedIds: readonly string[],
  currentIds: readonly string[],
): boolean => {
  const preview = new Set(previewedIds);
  return (
    preview.size === currentIds.length &&
    currentIds.every(id => preview.delete(id))
  );
};

export class AuthConflictStore {
  private readonly entries = new Map<string, PendingAuthConflict>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options?: { ttlMs?: number; maxEntries?: number }) {
    this.ttlMs = options?.ttlMs ?? CONFLICT_TTL_MS;
    this.maxEntries = options?.maxEntries ?? MAX_PENDING_CONFLICTS;
  }

  create(
    data: Omit<PendingAuthConflict, "expiresAt">,
    now = Date.now(),
  ): string {
    this.prune(now);
    const token = randomBytes(32).toString("base64url");
    this.entries.set(token, {
      ...data,
      expiresAt: now + this.ttlMs,
    });
    return token;
  }

  claim(
    params: {
      conflictToken: string;
      provider: AuthProvider;
      guestAccountId: string;
    },
    now = Date.now(),
  ): PendingAuthConflict | null {
    const entry = this.entries.get(params.conflictToken);
    if (!entry) return null;

    if (entry.expiresAt <= now) {
      this.entries.delete(params.conflictToken);
      return null;
    }

    if (
      entry.provider !== params.provider ||
      entry.guestAccountId !== params.guestAccountId
    ) {
      return null;
    }

    this.entries.delete(params.conflictToken);
    return entry;
  }

  private prune(now: number) {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(key);
      }
    }
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

export const authConflictStore = new AuthConflictStore();
