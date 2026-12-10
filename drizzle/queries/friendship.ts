import { and, eq, ilike, inArray, ne, or } from "drizzle-orm";
import { db, readDb } from "../db";
import { friendshipSxma } from "../schema/friendship";
import { heroSxma } from "../schema/hero";

export type SocialHeroSummary = {
  id: string;
  nickname: string;
  lvl: number;
  avatar: number | null;
};

export type HeroFriendshipRow = {
  id: number;
  requesterId: string;
  addresseeId: string;
  status: "pending" | "accepted";
  otherHero: SocialHeroSummary;
};

export const searchHeroesByNickname = async (
  heroId: string,
  query: string,
  limit = 20,
): Promise<SocialHeroSummary[]> => {
  const escaped = query.replace(/[\\%_]/g, "\\$&");
  const rows = await readDb
    .select({
      id: heroSxma.id,
      nickname: heroSxma.nickname,
      lvl: heroSxma.lvl,
      avatar: heroSxma.avatar,
    })
    .from(heroSxma)
    .where(
      and(
        ne(heroSxma.id, heroId),
        eq(heroSxma.type, "hero"),
        eq(heroSxma.isDupe, false),
        ilike(heroSxma.nickname, `%${escaped}%`),
      ),
    )
    .limit(limit);

  return rows;
};

export const selectHeroFriendships = async (
  heroId: string,
): Promise<HeroFriendshipRow[]> => {
  const rows = await readDb
    .select({
      id: friendshipSxma.id,
      requesterId: friendshipSxma.requesterId,
      addresseeId: friendshipSxma.addresseeId,
      status: friendshipSxma.status,
    })
    .from(friendshipSxma)
    .where(
      or(
        eq(friendshipSxma.requesterId, heroId),
        eq(friendshipSxma.addresseeId, heroId),
      ),
    );

  if (rows.length === 0) return [];

  const otherHeroIds = Array.from(
    new Set(
      rows.map(row =>
        row.requesterId === heroId ? row.addresseeId : row.requesterId,
      ),
    ),
  );

  const heroes = await readDb
    .select({
      id: heroSxma.id,
      nickname: heroSxma.nickname,
      lvl: heroSxma.lvl,
      avatar: heroSxma.avatar,
    })
    .from(heroSxma)
    .where(inArray(heroSxma.id, otherHeroIds));

  const heroMap = new Map(heroes.map(hero => [hero.id, hero]));

  return rows.flatMap(row => {
    const otherId =
      row.requesterId === heroId ? row.addresseeId : row.requesterId;
    const otherHero = heroMap.get(otherId);
    if (!otherHero) return [];
    return [{ ...row, otherHero }];
  });
};

export const createOrAcceptFriendRequest = async (
  requesterId: string,
  addresseeId: string,
): Promise<
  | { outcome: "created"; friendshipId: number }
  | { outcome: "accepted"; friendshipId: number }
  | { outcome: "already_friends"; friendshipId: number }
  | { outcome: "already_pending"; friendshipId: number }
  | { outcome: "target_not_found" }
> => {
  const [targetHero] = await readDb
    .select({ id: heroSxma.id })
    .from(heroSxma)
    .where(
      and(
        eq(heroSxma.id, addresseeId),
        eq(heroSxma.type, "hero"),
        eq(heroSxma.isDupe, false),
      ),
    )
    .limit(1);

  if (!targetHero) {
    return { outcome: "target_not_found" };
  }

  const existing = await readDb
    .select()
    .from(friendshipSxma)
    .where(
      or(
        and(
          eq(friendshipSxma.requesterId, requesterId),
          eq(friendshipSxma.addresseeId, addresseeId),
        ),
        and(
          eq(friendshipSxma.requesterId, addresseeId),
          eq(friendshipSxma.addresseeId, requesterId),
        ),
      ),
    )
    .limit(1);

  if (existing.length > 0) {
    const row = existing[0]!;
    if (row.status === "accepted") {
      return { outcome: "already_friends", friendshipId: row.id };
    }
    // Reverse pending request exists — auto-accept it.
    if (row.requesterId === addresseeId && row.addresseeId === requesterId) {
      await db
        .update(friendshipSxma)
        .set({ status: "accepted", updatedAt: new Date() })
        .where(eq(friendshipSxma.id, row.id));
      return { outcome: "accepted", friendshipId: row.id };
    }
    return { outcome: "already_pending", friendshipId: row.id };
  }

  const [created] = await db
    .insert(friendshipSxma)
    .values({
      requesterId,
      addresseeId,
      status: "pending",
    })
    .returning({ id: friendshipSxma.id });

  return { outcome: "created", friendshipId: created!.id };
};

export const acceptFriendRequestQuery = async (
  friendshipId: number,
  heroId: string,
) => {
  const [updated] = await db
    .update(friendshipSxma)
    .set({ status: "accepted", updatedAt: new Date() })
    .where(
      and(
        eq(friendshipSxma.id, friendshipId),
        eq(friendshipSxma.addresseeId, heroId),
        eq(friendshipSxma.status, "pending"),
      ),
    )
    .returning({ id: friendshipSxma.id });

  return updated ?? null;
};

export const deleteFriendshipQuery = async (
  friendshipId: number,
  heroId: string,
) => {
  const [deleted] = await db
    .delete(friendshipSxma)
    .where(
      and(
        eq(friendshipSxma.id, friendshipId),
        or(
          eq(friendshipSxma.requesterId, heroId),
          eq(friendshipSxma.addresseeId, heroId),
        ),
      ),
    )
    .returning({ id: friendshipSxma.id });

  return deleted ?? null;
};
