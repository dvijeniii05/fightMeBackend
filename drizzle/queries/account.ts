import { randomUUIDv7 } from "bun";
import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, readDb } from "../db";
import {
  accountIdentitySxma,
  accountSxma,
  sessionSxma,
  type AuthProvider,
} from "../schema/account";
import { heroSxma, statsSxma } from "../schema/hero";
import { itemInstanceSxma, itemTemplateSxma } from "../schema/item";
import {
  BOUND_HERO_CAP,
  GUEST_HERO_CAP,
  STARTER_WEAPON_EQUIP_SLOT,
  STARTER_WEAPON_TEMPLATE_IDS,
} from "../../constants/onboarding";

export const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export const generateSessionToken = (): string =>
  randomBytes(32).toString("base64url");

export const hashSessionToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

export type AccountHeroSummary = {
  id: string;
  nickname: string;
  lvl: number;
  avatar: number | null;
  sprite: number | null;
  born: string | null;
  location: string | null;
};

export type AccountSummary = {
  id: string;
  isGuest: boolean;
  providers: AuthProvider[];
  heroCap: number;
  heroes: AccountHeroSummary[];
  lastHeroId: string | null;
};

export const createGuestAccountWithSession = async (params: {
  installId?: string | null;
  platform?: string | null;
}) => {
  const accountId = randomUUIDv7();
  const sessionId = randomUUIDv7();
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

  await db.transaction(async tx => {
    await tx.insert(accountSxma).values({
      id: accountId,
      createdAt: now,
      lastSeenAt: now,
    });

    await tx.insert(sessionSxma).values({
      id: sessionId,
      accountId,
      tokenHash,
      installId: params.installId ?? null,
      platform: params.platform ?? null,
      createdAt: now,
      lastUsedAt: now,
      expiresAt,
    });
  });

  return {
    token,
    tokenHash,
    sessionId,
    expiresAt,
    account: {
      id: accountId,
      isGuest: true,
      providers: [] as AuthProvider[],
      heroCap: GUEST_HERO_CAP,
      heroes: [] as AccountHeroSummary[],
      lastHeroId: null,
    } satisfies AccountSummary,
  };
};

export const selectSessionByTokenHash = async (tokenHash: string) => {
  const [row] = await readDb
    .select({
      id: sessionSxma.id,
      accountId: sessionSxma.accountId,
      tokenHash: sessionSxma.tokenHash,
      expiresAt: sessionSxma.expiresAt,
      lastUsedAt: sessionSxma.lastUsedAt,
    })
    .from(sessionSxma)
    .where(eq(sessionSxma.tokenHash, tokenHash))
    .limit(1);

  return row ?? null;
};

export const touchSessionUsage = async (
  sessionId: string,
  accountId: string,
  at: Date,
) => {
  await Promise.all([
    db
      .update(sessionSxma)
      .set({ lastUsedAt: at })
      .where(eq(sessionSxma.id, sessionId)),
    db
      .update(accountSxma)
      .set({ lastSeenAt: at })
      .where(eq(accountSxma.id, accountId)),
  ]);
};

export const revokeSessionById = async (sessionId: string) => {
  const [deleted] = await db
    .delete(sessionSxma)
    .where(eq(sessionSxma.id, sessionId))
    .returning({
      id: sessionSxma.id,
      tokenHash: sessionSxma.tokenHash,
    });

  return deleted ?? null;
};

export const selectAccountSummary = async (
  accountId: string,
): Promise<AccountSummary | null> => {
  const [account] = await readDb
    .select({ id: accountSxma.id })
    .from(accountSxma)
    .where(eq(accountSxma.id, accountId))
    .limit(1);

  if (!account) return null;

  const [identities, heroes] = await Promise.all([
    readDb
      .select({ provider: accountIdentitySxma.provider })
      .from(accountIdentitySxma)
      .where(eq(accountIdentitySxma.accountId, accountId)),
    readDb
      .select({
        id: heroSxma.id,
        nickname: heroSxma.nickname,
        lvl: heroSxma.lvl,
        avatar: heroSxma.avatar,
        sprite: heroSxma.sprite,
        born: heroSxma.born,
        location: heroSxma.location,
      })
      .from(heroSxma)
      .where(
        and(
          eq(heroSxma.accountId, accountId),
          eq(heroSxma.type, "hero"),
          eq(heroSxma.isDupe, false),
        ),
      )
      .orderBy(asc(heroSxma.id)),
  ]);

  const providers = identities.map(i => i.provider);
  const isGuest = providers.length === 0;

  return {
    id: account.id,
    isGuest,
    providers,
    heroCap: isGuest ? GUEST_HERO_CAP : BOUND_HERO_CAP,
    heroes,
    lastHeroId: heroes[0]?.id ?? null,
  };
};

export const deleteAccountCascade = async (accountId: string) => {
  return await db.transaction(async tx => {
    const [heroes, sessions] = await Promise.all([
      tx
        .select({ id: heroSxma.id })
        .from(heroSxma)
        .where(eq(heroSxma.accountId, accountId)),
      tx
        .select({ tokenHash: sessionSxma.tokenHash })
        .from(sessionSxma)
        .where(eq(sessionSxma.accountId, accountId)),
    ]);

    const [deleted] = await tx
      .delete(accountSxma)
      .where(eq(accountSxma.id, accountId))
      .returning({ id: accountSxma.id });

    if (!deleted) return null;

    return {
      accountId: deleted.id,
      heroIds: heroes.map(h => h.id),
      sessionTokenHashes: sessions.map(s => s.tokenHash),
    };
  });
};

export const selectHeroOwner = async (heroId: string) => {
  const [row] = await readDb
    .select({
      id: heroSxma.id,
      accountId: heroSxma.accountId,
      type: heroSxma.type,
    })
    .from(heroSxma)
    .where(eq(heroSxma.id, heroId))
    .limit(1);

  return row ?? null;
};

export const isNicknameTaken = async (nickname: string): Promise<boolean> => {
  const [existing] = await readDb
    .select({ id: heroSxma.id })
    .from(heroSxma)
    .where(
      and(
        eq(heroSxma.isDupe, false),
        sql`lower(${heroSxma.nickname}) = lower(${nickname})`,
      ),
    )
    .limit(1);

  return Boolean(existing);
};

export const selectStarterWeaponTemplates = async () => {
  const rows = await readDb
    .select()
    .from(itemTemplateSxma)
    .where(inArray(itemTemplateSxma.id, [...STARTER_WEAPON_TEMPLATE_IDS]));

  const byId = new Map(rows.map(row => [row.id, row]));
  return STARTER_WEAPON_TEMPLATE_IDS.map(id => byId.get(id)).filter(
    (row): row is NonNullable<typeof row> => row !== undefined,
  );
};

export type CreateHeroForAccountResult =
  | { ok: true; heroId: string }
  | { ok: false; code: "ACCOUNT_NOT_FOUND" | "HERO_CAP_REACHED" | "INVALID_STARTER_WEAPON" };

export const createHeroForAccount = async (params: {
  accountId: string;
  nickname: string;
  appearanceId: number;
  starterWeaponId: number;
  birthplaceId: string;
}): Promise<CreateHeroForAccountResult> => {
  return await db.transaction(async tx => {
    // Lock account row so concurrent creation requests cannot exceed the hero cap.
    const locked = await tx.execute(
      sql`SELECT id FROM "account" WHERE id = ${params.accountId} FOR UPDATE`,
    );
    if (locked.rows.length === 0) {
      return { ok: false, code: "ACCOUNT_NOT_FOUND" };
    }

    const [identities, existingHeroes, weaponTemplate] = await Promise.all([
      tx
        .select({ id: accountIdentitySxma.id })
        .from(accountIdentitySxma)
        .where(eq(accountIdentitySxma.accountId, params.accountId))
        .limit(1),
      tx
        .select({ id: heroSxma.id })
        .from(heroSxma)
        .where(
          and(
            eq(heroSxma.accountId, params.accountId),
            eq(heroSxma.type, "hero"),
            eq(heroSxma.isDupe, false),
          ),
        ),
      tx
        .select({ id: itemTemplateSxma.id })
        .from(itemTemplateSxma)
        .where(eq(itemTemplateSxma.id, params.starterWeaponId))
        .limit(1),
    ]);

    if (weaponTemplate.length === 0) {
      return { ok: false, code: "INVALID_STARTER_WEAPON" };
    }

    const heroCap = identities.length === 0 ? GUEST_HERO_CAP : BOUND_HERO_CAP;
    if (existingHeroes.length >= heroCap) {
      return { ok: false, code: "HERO_CAP_REACHED" };
    }

    const heroId = randomUUIDv7();

    await tx.insert(heroSxma).values({
      id: heroId,
      accountId: params.accountId,
      nickname: params.nickname,
      avatar: params.appearanceId,
      sprite: params.appearanceId,
      born: params.birthplaceId,
      location: params.birthplaceId,
      type: "hero",
      statsPoints: 5,
    });

    await tx.insert(statsSxma).values({
      ownerId: heroId,
    });

    await tx.insert(itemInstanceSxma).values({
      id: randomUUIDv7(),
      templateId: params.starterWeaponId,
      ownerId: heroId,
      equipped: true,
      equipSlot: STARTER_WEAPON_EQUIP_SLOT,
    });

    return { ok: true, heroId };
  });
};

export const deleteHeroOwnedByAccount = async (
  heroId: string,
  accountId: string,
) => {
  const [deleted] = await db
    .delete(heroSxma)
    .where(
      and(
        eq(heroSxma.id, heroId),
        eq(heroSxma.accountId, accountId),
        eq(heroSxma.type, "hero"),
      ),
    )
    .returning({ id: heroSxma.id });

  return deleted ?? null;
};
