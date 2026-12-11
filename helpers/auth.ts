import { createHash, timingSafeEqual } from "node:crypto";
import {
  hashSessionToken,
  selectHeroOwner,
  selectSessionByTokenHash,
  touchSessionUsage,
} from "../drizzle/queries/account";
import {
  activeHeroesCache,
  userRoomsCache,
  userSockets,
} from "../socket_helpers/socketCache";

export type AuthContext = {
  sessionId: string;
  accountId: string;
  tokenHash: string;
  expiresAt: Date;
};

type CachedSession = AuthContext & {
  cachedAt: number;
  lastTouchedAt: number;
};

type CachedHeroOwner = {
  accountId: string | null;
  type: string | null;
  cachedAt: number;
};

const SESSION_CACHE_TTL_MS = 60 * 1000;
const SESSION_CACHE_MAX_SIZE = 2_000;
const SESSION_TOUCH_INTERVAL_MS = 15 * 60 * 1000;

const HERO_OWNER_CACHE_TTL_MS = 60 * 1000;
const HERO_OWNER_CACHE_MAX_SIZE = 4_000;

const sessionCache = new Map<string, CachedSession>();
const heroOwnerCache = new Map<string, CachedHeroOwner>();

const setSessionCache = (entry: CachedSession) => {
  if (sessionCache.size >= SESSION_CACHE_MAX_SIZE) {
    const oldestKey = sessionCache.keys().next().value;
    if (oldestKey !== undefined) sessionCache.delete(oldestKey);
  }
  sessionCache.set(entry.tokenHash, entry);
};

const setHeroOwnerCache = (heroId: string, entry: CachedHeroOwner) => {
  if (heroOwnerCache.size >= HERO_OWNER_CACHE_MAX_SIZE) {
    const oldestKey = heroOwnerCache.keys().next().value;
    if (oldestKey !== undefined) heroOwnerCache.delete(oldestKey);
  }
  heroOwnerCache.set(heroId, entry);
};

export const cacheNewSession = (session: AuthContext) => {
  const now = Date.now();
  setSessionCache({
    ...session,
    cachedAt: now,
    lastTouchedAt: now,
  });
};

export const cacheHeroOwner = (heroId: string, accountId: string) => {
  setHeroOwnerCache(heroId, {
    accountId,
    type: "hero",
    cachedAt: Date.now(),
  });
};

export const evictSessionFromCache = (tokenHash: string) => {
  sessionCache.delete(tokenHash);
};

export const evictHeroOwnershipFromCache = (heroId: string) => {
  heroOwnerCache.delete(heroId);
};

export const evictAccountFromCache = (
  accountId: string,
  heroIds: string[],
  sessionTokenHashes?: string[],
) => {
  if (sessionTokenHashes) {
    for (const hash of sessionTokenHashes) {
      sessionCache.delete(hash);
    }
  }
  for (const [hash, entry] of sessionCache) {
    if (entry.accountId === accountId) {
      sessionCache.delete(hash);
    }
  }
  for (const heroId of heroIds) {
    heroOwnerCache.delete(heroId);
  }
};

export const extractBearerToken = (req: Request): string | null => {
  const header = req.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  if (!token || token.length > 256) return null;
  return token;
};

export const authenticateRequest = async (
  req: Request,
): Promise<AuthContext | null> => {
  const token = extractBearerToken(req);
  if (!token) return null;

  const tokenHash = hashSessionToken(token);
  const now = Date.now();

  const cached = sessionCache.get(tokenHash);
  if (cached && now - cached.cachedAt < SESSION_CACHE_TTL_MS) {
    if (cached.expiresAt.getTime() <= now) {
      sessionCache.delete(tokenHash);
      return null;
    }
    if (now - cached.lastTouchedAt >= SESSION_TOUCH_INTERVAL_MS) {
      cached.lastTouchedAt = now;
      void touchSessionUsage(
        cached.sessionId,
        cached.accountId,
        new Date(now),
      ).catch(err => console.error("Failed to touch session usage", err));
    }
    return cached;
  }

  const row = await selectSessionByTokenHash(tokenHash);
  if (!row) {
    sessionCache.delete(tokenHash);
    return null;
  }

  if (row.expiresAt.getTime() <= now) {
    sessionCache.delete(tokenHash);
    return null;
  }

  const lastTouchedAt = row.lastUsedAt.getTime();
  const entry: CachedSession = {
    sessionId: row.id,
    accountId: row.accountId,
    tokenHash: row.tokenHash,
    expiresAt: row.expiresAt,
    cachedAt: now,
    lastTouchedAt,
  };

  if (now - lastTouchedAt >= SESSION_TOUCH_INTERVAL_MS) {
    entry.lastTouchedAt = now;
    void touchSessionUsage(row.id, row.accountId, new Date(now)).catch(err =>
      console.error("Failed to touch session usage", err),
    );
  }

  setSessionCache(entry);
  return entry;
};

export const requireAuth = async (
  req: Request,
): Promise<{ ok: true; auth: AuthContext } | { ok: false; response: Response }> => {
  const auth = await authenticateRequest(req);
  if (!auth) {
    return {
      ok: false,
      response: Response.json(
        { code: "UNAUTHORIZED", message: "Valid session required." },
        { status: 401 },
      ),
    };
  }
  return { ok: true, auth };
};

export const verifyHeroOwnership = async (
  heroId: string,
  accountId: string,
): Promise<"owned" | "not_found" | "forbidden"> => {
  const now = Date.now();
  const cached = heroOwnerCache.get(heroId);
  if (cached && now - cached.cachedAt < HERO_OWNER_CACHE_TTL_MS) {
    if (cached.type !== "hero") return "forbidden";
    return cached.accountId === accountId ? "owned" : "forbidden";
  }

  const row = await selectHeroOwner(heroId);
  if (!row) {
    heroOwnerCache.delete(heroId);
    return "not_found";
  }

  setHeroOwnerCache(heroId, {
    accountId: row.accountId,
    type: row.type,
    cachedAt: now,
  });

  if (row.type !== "hero" || row.accountId !== accountId) {
    return "forbidden";
  }
  return "owned";
};

export const requireHeroOwnership = async (
  req: Request,
  heroId: string,
): Promise<{ ok: true; auth: AuthContext } | { ok: false; response: Response }> => {
  const authResult = await requireAuth(req);
  if (!authResult.ok) return authResult;

  if (!heroId || heroId.length > 128) {
    return {
      ok: false,
      response: Response.json(
        { code: "INVALID_HERO_ID", message: "Invalid hero ID." },
        { status: 400 },
      ),
    };
  }

  const ownership = await verifyHeroOwnership(heroId, authResult.auth.accountId);
  if (ownership === "not_found") {
    return {
      ok: false,
      response: Response.json(
        { code: "HERO_NOT_FOUND", message: "Hero not found." },
        { status: 404 },
      ),
    };
  }
  if (ownership === "forbidden") {
    return {
      ok: false,
      response: Response.json(
        { code: "FORBIDDEN", message: "Hero does not belong to this account." },
        { status: 403 },
      ),
    };
  }

  return authResult;
};

const safeSecretEquals = (candidate: string, expected: string): boolean => {
  if (candidate.length === 0 || candidate.length > 512) return false;
  const candidateDigest = createHash("sha256").update(candidate).digest();
  const expectedDigest = createHash("sha256").update(expected).digest();
  return timingSafeEqual(candidateDigest, expectedDigest);
};

const extractAdminSecretCandidate = (req: Request): string | null => {
  const direct = req.headers.get("x-admin-secret")?.trim();
  if (direct) return direct;

  const authHeader = req.headers.get("authorization")?.trim();
  if (!authHeader) return null;

  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (bearerMatch?.[1]) return bearerMatch[1].trim();

  const basicMatch = /^Basic\s+(.+)$/i.exec(authHeader);
  if (basicMatch?.[1]) {
    try {
      const decoded = Buffer.from(basicMatch[1].trim(), "base64").toString(
        "utf8",
      );
      const colonIdx = decoded.indexOf(":");
      return colonIdx === -1 ? decoded : decoded.slice(colonIdx + 1);
    } catch {
      return null;
    }
  }

  return null;
};

export const requireAdmin = (
  req: Request,
  options?: { challengeBasic?: boolean },
): { ok: true } | { ok: false; response: Response } => {
  const adminSecret = process.env.ADMIN_SECRET?.trim();
  if (!adminSecret) {
    return {
      ok: false,
      response: Response.json(
        { code: "ADMIN_UNAVAILABLE", message: "Admin secret not configured." },
        { status: 503 },
      ),
    };
  }

  const candidate = extractAdminSecretCandidate(req);
  if (!candidate || !safeSecretEquals(candidate, adminSecret)) {
    const headers: Record<string, string> = {};
    if (options?.challengeBasic) {
      headers["WWW-Authenticate"] = 'Basic realm="FightMe Admin"';
    }
    return {
      ok: false,
      response: Response.json(
        { code: "UNAUTHORIZED", message: "Admin authentication required." },
        { status: 401, headers },
      ),
    };
  }

  return { ok: true };
};

export const disconnectHeroSocket = (heroId: string, reason: string) => {
  const ws = userSockets.get(heroId);
  if (ws) {
    userSockets.delete(heroId);
    try {
      ws.close(4003, reason);
    } catch {
      // Socket may already be closing.
    }
  }
  activeHeroesCache.delete(heroId);
  userRoomsCache.delete(heroId);
};
