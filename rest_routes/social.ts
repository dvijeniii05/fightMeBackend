import type { BunRequest } from "bun";
import {
  acceptFriendRequestQuery,
  createOrAcceptFriendRequest,
  deleteFriendshipQuery,
  searchHeroesByNickname,
  selectHeroFriendships,
  type SocialHeroSummary,
} from "../drizzle/queries/friendship";
import { activeHeroesCache, userSockets } from "../socket_helpers/socketCache";

const isHeroOnline = (heroId: string) =>
  userSockets.has(heroId) || activeHeroesCache.has(heroId);

const withPresence = (hero: SocialHeroSummary) => ({
  ...hero,
  isOnline: isHeroOnline(hero.id),
});

export const getSocialStateRoute = async (
  req: BunRequest<"/social/friends/:heroId">,
) => {
  const { heroId } = req.params;
  try {
    const rows = await selectHeroFriendships(heroId);
    const friends: Array<{
      friendshipId: number;
      hero: SocialHeroSummary & { isOnline: boolean };
    }> = [];
    const incomingRequests: Array<{
      friendshipId: number;
      hero: SocialHeroSummary & { isOnline: boolean };
    }> = [];
    const outgoingRequests: Array<{
      friendshipId: number;
      hero: SocialHeroSummary & { isOnline: boolean };
    }> = [];

    for (const row of rows) {
      const entry = {
        friendshipId: row.id,
        hero: withPresence(row.otherHero),
      };
      if (row.status === "accepted") {
        friends.push(entry);
      } else if (row.addresseeId === heroId) {
        incomingRequests.push(entry);
      } else {
        outgoingRequests.push(entry);
      }
    }

    friends.sort((a, b) => {
      if (a.hero.isOnline !== b.hero.isOnline) {
        return a.hero.isOnline ? -1 : 1;
      }
      return a.hero.nickname.localeCompare(b.hero.nickname);
    });

    return Response.json(
      { friends, incomingRequests, outgoingRequests },
      { status: 200 },
    );
  } catch (error) {
    console.error("Failed to fetch social state", { heroId }, error);
    return Response.json(
      { message: "Could not load allies and requests." },
      { status: 500 },
    );
  }
};

export const searchHeroesRoute = async (
  req: BunRequest<"/social/search/:heroId">,
) => {
  const { heroId } = req.params;
  const url = new URL(req.url);
  const query = (url.searchParams.get("q") ?? "").trim();

  if (query.length < 2) {
    return Response.json({ results: [] }, { status: 200 });
  }

  try {
    const [matches, existingRows] = await Promise.all([
      searchHeroesByNickname(heroId, query),
      selectHeroFriendships(heroId),
    ]);

    const relationByHeroId = new Map<
      string,
      {
        relation: "friend" | "incoming" | "outgoing";
        friendshipId: number;
      }
    >();

    for (const row of existingRows) {
      const otherId = row.otherHero.id;
      if (row.status === "accepted") {
        relationByHeroId.set(otherId, {
          relation: "friend",
          friendshipId: row.id,
        });
      } else if (row.addresseeId === heroId) {
        relationByHeroId.set(otherId, {
          relation: "incoming",
          friendshipId: row.id,
        });
      } else {
        relationByHeroId.set(otherId, {
          relation: "outgoing",
          friendshipId: row.id,
        });
      }
    }

    const results = matches.map(hero => {
      const existing = relationByHeroId.get(hero.id);
      return {
        ...withPresence(hero),
        relation: existing?.relation ?? "none",
        friendshipId: existing?.friendshipId ?? null,
      };
    });

    return Response.json({ results }, { status: 200 });
  } catch (error) {
    console.error("Failed to search heroes", { heroId, query }, error);
    return Response.json(
      { message: "Hero search failed. Try again." },
      { status: 500 },
    );
  }
};

export const sendFriendRequestRoute = async (
  req: BunRequest<"/social/request/:heroId">,
) => {
  const { heroId } = req.params;
  try {
    const body = (await req.json()) as { targetHeroId?: unknown };
    const targetHeroId =
      typeof body.targetHeroId === "string" ? body.targetHeroId.trim() : "";

    if (!targetHeroId) {
      return Response.json(
        { message: "targetHeroId is required." },
        { status: 400 },
      );
    }
    if (targetHeroId === heroId) {
      return Response.json(
        { message: "You cannot add yourself as a friend." },
        { status: 400 },
      );
    }

    const result = await createOrAcceptFriendRequest(heroId, targetHeroId);
    if (result.outcome === "target_not_found") {
      return Response.json({ message: "Hero not found." }, { status: 404 });
    }

    return Response.json(result, { status: 200 });
  } catch (error) {
    console.error("Failed to send friend request", { heroId }, error);
    return Response.json(
      { message: "Friend request could not be sent." },
      { status: 500 },
    );
  }
};

export const acceptFriendRequestRoute = async (
  req: BunRequest<"/social/accept/:heroId/:friendshipId">,
) => {
  const { heroId, friendshipId } = req.params;
  const parsedId = Number(friendshipId);
  if (!Number.isInteger(parsedId) || parsedId <= 0) {
    return Response.json({ message: "Invalid request ID." }, { status: 400 });
  }

  try {
    const accepted = await acceptFriendRequestQuery(parsedId, heroId);
    if (!accepted) {
      return Response.json(
        { message: "Friend request not found." },
        { status: 404 },
      );
    }
    return Response.json({ ok: true, friendshipId: accepted.id }, { status: 200 });
  } catch (error) {
    console.error(
      "Failed to accept friend request",
      { heroId, friendshipId },
      error,
    );
    return Response.json(
      { message: "Could not accept friend request." },
      { status: 500 },
    );
  }
};

export const deleteFriendshipRoute = async (
  req: BunRequest<"/social/friendship/:heroId/:friendshipId">,
) => {
  const { heroId, friendshipId } = req.params;
  const parsedId = Number(friendshipId);
  if (!Number.isInteger(parsedId) || parsedId <= 0) {
    return Response.json(
      { message: "Invalid friendship ID." },
      { status: 400 },
    );
  }

  try {
    const deleted = await deleteFriendshipQuery(parsedId, heroId);
    if (!deleted) {
      return Response.json(
        { message: "Friendship not found." },
        { status: 404 },
      );
    }
    return Response.json({ ok: true, friendshipId: deleted.id }, { status: 200 });
  } catch (error) {
    console.error(
      "Failed to delete friendship",
      { heroId, friendshipId },
      error,
    );
    return Response.json(
      { message: "Could not update friendship." },
      { status: 500 },
    );
  }
};
