import type { BunRequest } from "bun";
import { createRoom } from "./rest_routes/createRoom";
import { createHero } from "./rest_routes/createHero";
import { joinRoom } from "./rest_routes/joinRoom";
import {
  activeHeroesCache,
  fightRoomsCache,
  userRoomsCache,
  userSockets,
} from "./socket_helpers/socketCache";
import { sendFableReconnectSnapshot } from "./helpers/sendFableReconnectSnapshot";
import { sendFablePvpSnapshot } from "./helpers/fablePvpCoordinator";
import { topic } from "./socket_helpers/socketTopics";
import { messageRouter } from "./socket_helpers/socketRouter";
import { getHero } from "./rest_routes/getHero";
import { updateHeroCurrHp } from "./drizzle/queries/hero";
import { createBotRoom } from "./rest_routes/createBotRoom";
import { getAllBots } from "./rest_routes/getAllBots";
import { updateHeroStatsRoute } from "./rest_routes/updateHeroStatsRoute";
import { createItem } from "./rest_routes/createItem";
import { getAllShopItems } from "./rest_routes/getAllShopItems";
import { buyItem } from "./rest_routes/buyItem";
import { moveItem } from "./rest_routes/moveItem";
import { createBotWithItems } from "./rest_routes/createBotWithItems";
import { forgeItem } from "./rest_routes/forgeItem";
import { deleteHero } from "./rest_routes/deleteHero";
import { staleRoomDaemon } from "./daemons/staleRoomDaemon";
import { deleteFightRoom } from "./drizzle/queries/fightRoom";
import { updateSkillLoadoutRoute } from "./rest_routes/updateSkillLoadoutRoute";
import { updateHeroAppearanceRoute } from "./rest_routes/updateHeroSpriteRoute";
import {
  acceptFriendRequestRoute,
  deleteFriendshipRoute,
  getSocialStateRoute,
  searchHeroesRoute,
  sendFriendRequestRoute,
} from "./rest_routes/social";
import {
  appleSignInRoute,
  googleSignInRoute,
  guestSignInRoute,
  logoutRoute,
} from "./rest_routes/auth";
import { deleteAccountRoute, getAccountMeRoute } from "./rest_routes/account";
import { getAppVersionRoute } from "./rest_routes/appVersion";
import {
  checkHeroNameAvailableRoute,
  createAccountHeroRoute,
  deleteAccountHeroRoute,
  getHeroCreationOptionsRoute,
  getPublicHeroRoute,
} from "./rest_routes/heroes";
import {
  requireAdmin,
  requireAuth,
  requireHeroOwnership,
  verifyHeroOwnership,
} from "./helpers/auth";

const withOwnedHero =
  <T extends string>(
    handler: (req: BunRequest<T>) => Promise<Response | undefined>,
  ) =>
  async (req: BunRequest<T>) => {
    const heroId = (req.params as { heroId?: string }).heroId ?? "";
    const auth = await requireHeroOwnership(req, heroId);
    if (!auth.ok) return auth.response;
    const response = await handler(req);
    return (
      response ??
      Response.json({ code: "NOT_FOUND", message: "Not found." }, { status: 404 })
    );
  };

const withAuth =
  <T extends string>(handler: (req: BunRequest<T>) => Promise<Response>) =>
  async (req: BunRequest<T>) => {
    const auth = await requireAuth(req);
    if (!auth.ok) return auth.response;
    return await handler(req);
  };

const withAdmin =
  <T extends string>(handler: (req: BunRequest<T>) => Promise<Response>) =>
  async (req: BunRequest<T>) => {
    const admin = requireAdmin(req);
    if (!admin.ok) return admin.response;
    return await handler(req);
  };

// --- Dashboard ---
const dashboardHtml = await Bun.file("./dashboard/dashboard.html").text();
const dashboardClients = new Set<
  Bun.ServerWebSocket<{ heroId?: string; accountId?: string }>
>();

const handleDashboardMessage = async (
  ws: Bun.ServerWebSocket<{ heroId?: string; accountId?: string }>,
  data: unknown,
) => {
  if (!data || typeof data !== "object" || !("action" in data)) {
    throw new Error("Invalid dashboard command");
  }

  if (data.action === "deleteUserRoom") {
    if (!("heroId" in data) || typeof data.heroId !== "string") {
      throw new Error("heroId is required");
    }

    const deleted = userRoomsCache.delete(data.heroId);
    ws.send(
      JSON.stringify({
        type: "dashboardResult",
        action: data.action,
        ok: deleted,
        message: deleted
          ? `Removed room mapping for ${data.heroId}`
          : `No room mapping found for ${data.heroId}`,
      }),
    );
    return;
  }

  if (data.action === "deleteFightRooms") {
    if (
      !("roomIds" in data) ||
      !Array.isArray(data.roomIds) ||
      !data.roomIds.every(roomId => typeof roomId === "string")
    ) {
      throw new Error("roomIds must be an array of strings");
    }

    const roomIds = [...new Set(data.roomIds)];
    for (const roomId of roomIds) {
      await deleteFightRoom(roomId);
      fightRoomsCache.delete(roomId);

      for (const [heroId, userRoom] of userRoomsCache.entries()) {
        if (userRoom.id === roomId) userRoomsCache.delete(heroId);
      }
    }

    ws.send(
      JSON.stringify({
        type: "dashboardResult",
        action: data.action,
        ok: true,
        message: `Deleted ${roomIds.length} fight room${roomIds.length === 1 ? "" : "s"}`,
      }),
    );
    return;
  }

  throw new Error("Unknown dashboard command");
};

const newServer: Bun.Server = Bun.serve({
  port: 3003,
  hostname: "0.0.0.0",
  async fetch(req, server) {
    const url = new URL(req.url);

    // Serve dashboard HTML (admin-gated)
    if (url.pathname === "/dashboard") {
      const admin = requireAdmin(req, { challengeBasic: true });
      if (!admin.ok) return admin.response;
      return new Response(dashboardHtml, {
        headers: { "Content-Type": "text/html" },
      });
    }

    // Dashboard live WebSocket (admin-gated)
    if (url.pathname === "/dashboard-ws") {
      const admin = requireAdmin(req);
      if (!admin.ok) return admin.response;
      const success = server.upgrade(req, {
        data: { heroId: "__dashboard__" },
      });
      return success
        ? undefined
        : new Response("WebSocket upgrade failed", { status: 400 });
    }

    if (url.pathname === "/fightroom") {
      const authResult = await requireAuth(req);
      if (!authResult.ok) return authResult.response;

      const heroId = url.searchParams.get("heroId");
      if (!heroId || heroId.length > 128) {
        return Response.json(
          { code: "INVALID_HERO_ID", message: "heroId is required." },
          { status: 400 },
        );
      }

      const ownership = await verifyHeroOwnership(
        heroId,
        authResult.auth.accountId,
      );
      if (ownership === "not_found") {
        return Response.json(
          { code: "HERO_NOT_FOUND", message: "Hero not found." },
          { status: 404 },
        );
      }
      if (ownership === "forbidden") {
        return Response.json(
          {
            code: "FORBIDDEN",
            message: "Hero does not belong to this account.",
          },
          { status: 403 },
        );
      }

      const success = server.upgrade(req, {
        data: {
          heroId,
          accountId: authResult.auth.accountId,
          roomId: url.searchParams.get("roomId"),
          type: url.searchParams.get("type"),
        },
      });

      return success
        ? undefined
        : new Response("WebSocket upgrade failed", { status: 400 });
    }

    // handle HTTP request normally
    return new Response("unhandled request", { status: 501 });
  },
  routes: {
    // --- App Config ---
    "/app/version": async req => await getAppVersionRoute(req),

    // --- Auth & Account ---
    "/auth/guest": async (req, server) => await guestSignInRoute(req, server),
    "/auth/apple": async (req, server) => await appleSignInRoute(req, server),
    "/auth/google": async (req, server) => await googleSignInRoute(req, server),
    "/auth/logout": async req => await logoutRoute(req),
    "/account/me": async req => await getAccountMeRoute(req),
    "/account": async req => await deleteAccountRoute(req),

    // --- Heroes ---
    "/heroes/creation-options": async req =>
      await getHeroCreationOptionsRoute(req),
    "/heroes/name-available": async req =>
      await checkHeroNameAvailableRoute(req),
    "/heroes": async req => await createAccountHeroRoute(req),
    "/heroes/:heroId": async req => await deleteAccountHeroRoute(req),
    "/heroes/:heroId/public": async req => await getPublicHeroRoute(req),

    // --- Hero-scoped REST routes (owner-only) ---
    "/user/getHero/:heroId": withOwnedHero(getHero),
    "/user/updateHeroStats/:heroId": withOwnedHero(updateHeroStatsRoute),
    "/user/updateSkillLoadout/:heroId": withOwnedHero(updateSkillLoadoutRoute),
    "/user/updateAppearance/:heroId":
      withOwnedHero<"/user/updateAppearance/:heroId">(
        updateHeroAppearanceRoute,
      ),
    "/user/updateSprite/:heroId": withOwnedHero<"/user/updateSprite/:heroId">(
      updateHeroAppearanceRoute,
    ),
    "/user/deleteHero/:heroId": async req => await deleteHero(req),
    "/fight/createRoom/:heroId": withOwnedHero(createRoom),
    "/fight/createBotRoom/:heroId/:botId": withOwnedHero(createBotRoom),
    "/fight/joinRoom/:heroId/:roomId": withOwnedHero(joinRoom),
    "/shop/buyItem/:heroId": withOwnedHero(buyItem),
    "/inventory/moveItem/:heroId": withOwnedHero(moveItem),
    "/inventory/forgeItem/:heroId": withOwnedHero(forgeItem),
    "/social/friends/:heroId": withOwnedHero(getSocialStateRoute),
    "/social/search/:heroId": withOwnedHero(searchHeroesRoute),
    "/social/request/:heroId": withOwnedHero(sendFriendRequestRoute),
    "/social/accept/:heroId/:friendshipId": withOwnedHero(
      acceptFriendRequestRoute,
    ),
    "/social/friendship/:heroId/:friendshipId": withOwnedHero(
      deleteFriendshipRoute,
    ),

    // --- Authenticated player catalog routes ---
    "/misc/getAllBots": withAuth(async () => await getAllBots()),
    "/shop/getItems": withAuth(getAllShopItems),

    // --- Admin routes ---
    "/misc/createBot/:heroName": withAdmin(async req =>
      await createHero({ req, isBot: true }),
    ),
    "/misc/createBotWithItems": withAdmin(createBotWithItems),
    "/misc/createItem": withAdmin(createItem),
  },
  websocket: {
    async open(
      ws: Bun.ServerWebSocket<{ heroId?: string; accountId?: string }>,
    ) {
      const { heroId } = ws.data;

      // Dashboard client — just track it, don't treat as a game socket
      if (heroId === "__dashboard__") {
        dashboardClients.add(ws);
        return;
      }

      if (!heroId) {
        ws.close(4401, "Unauthorised Access");
      } else {
        const previousSocket = userSockets.get(heroId);
        userSockets.set(heroId, ws);
        if (previousSocket && previousSocket !== ws) {
          previousSocket.close(4001, "Connection replaced");
        }
        console.log(`Hero with ${heroId} is connected`);
        if (!sendFableReconnectSnapshot(ws, heroId)) {
          sendFablePvpSnapshot(ws, heroId);
        }
      }
    },
    async message(ws, message: string) {
      try {
        const data = JSON.parse(message);
        if (ws.data.heroId === "__dashboard__") {
          await handleDashboardMessage(ws, data);
          return;
        }

        console.log("WS_CHECK", ws);
        console.log("IN_MESSAGE?", data);
        await messageRouter(newServer, ws, data);
      } catch (err) {
        console.error("Bad WS message:", err);
        if (ws.data.heroId === "__dashboard__") {
          ws.send(
            JSON.stringify({
              type: "dashboardResult",
              ok: false,
              message: err instanceof Error ? err.message : "Command failed",
            }),
          );
        }
      }
    },
    async close(ws) {
      // Dashboard client cleanup
      if (ws.data.heroId === "__dashboard__") {
        dashboardClients.delete(ws);
        return;
      }

      console.log(`Player ${ws.data.heroId} disconnected`);
      // Clean up disconnected players from rooms
      if (ws.data.heroId) {
        if (userSockets.get(ws.data.heroId) !== ws) return;
        userSockets.delete(ws.data.heroId);
        //‼️ Add logic to handle user disconnection & reconneciton to still have a rest penalty if not reconnected in time.
        await updateHeroCurrHp({
          heroId: ws.data.heroId,
          currHp: activeHeroesCache.get(ws.data.heroId)?.currHp ?? 0,
        });
        activeHeroesCache.delete(ws.data.heroId);
        newServer.publish(
          topic.activeHeroes,
          JSON.stringify({
            type: "all_active_heroes",
            heroes: Array.from(activeHeroesCache.entries()),
          }),
        );
      }
      // for (const [roomId, room] of fightRooms.entries()) {
      //   if (room.player1 === ws || room.player2 === ws) {
      //     fightRooms.delete(roomId);
      //     console.log(`Room ${roomId} deleted due to player disconnect`);
      //   }
      // }
    },
  },
});

// console.log(`Listening on ${server.hostname}:${server.port}`);
console.log(`Listening on ${newServer.hostname}:${newServer.port}`);
console.log(
  `Dashboard: http://${newServer.hostname}:${newServer.port}/dashboard`,
);

// --- Broadcast cache snapshot to dashboard clients every 1s ---
setInterval(() => {
  if (dashboardClients.size === 0) return;
  const snapshot = JSON.stringify({
    userSockets: Array.from(userSockets.keys()),
    activeHeroes: Array.from(activeHeroesCache.entries()),
    fightRooms: Array.from(fightRoomsCache.entries()),
    userRooms: Array.from(userRoomsCache.entries()),
  });
  for (const client of dashboardClients) {
    client.send(snapshot);
  }
}, 1000);

/*
!! IMPORTANT !! ==> This seems to be a really expensive daemon/logic in terms of service load AND "write" methods to DB.
Maybe, mechanism should be reworked compeltely, and usee something else instead of HP regen? Maybe a rest timer that scales
with players' HP + lvl? i.e. 1000 hp = 5 min of rest if coming from 0?
*/
// ✅ Explicitly start the health regen daemon after server boots
// hpRegenDaemon(newServer);

// ✅ Remove fight rooms stuck in 'waiting' for over an hour
staleRoomDaemon();
