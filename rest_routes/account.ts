import {
  deleteAccountCascade,
  selectAccountSummary,
} from "../drizzle/queries/account";
import {
  disconnectHeroSocket,
  evictAccountFromCache,
  requireAuth,
} from "../helpers/auth";

export const getAccountMeRoute = async (req: Request) => {
  if (req.method !== "GET") {
    return new Response(null, { status: 405, headers: { Allow: "GET" } });
  }

  const authResult = await requireAuth(req);
  if (!authResult.ok) return authResult.response;

  try {
    const account = await selectAccountSummary(authResult.auth.accountId);
    if (!account) {
      return Response.json(
        { code: "UNAUTHORIZED", message: "Account no longer exists." },
        { status: 401 },
      );
    }

    return Response.json({ account }, { status: 200 });
  } catch (error) {
    console.error("Failed to fetch account summary", error);
    return Response.json(
      { code: "ACCOUNT_LOAD_FAILED", message: "Could not load account." },
      { status: 500 },
    );
  }
};

export const deleteAccountRoute = async (req: Request) => {
  if (req.method !== "DELETE") {
    return new Response(null, { status: 405, headers: { Allow: "DELETE" } });
  }

  const authResult = await requireAuth(req);
  if (!authResult.ok) return authResult.response;

  try {
    const deleted = await deleteAccountCascade(authResult.auth.accountId);
    if (!deleted) {
      return Response.json(
        { code: "ACCOUNT_NOT_FOUND", message: "Account not found." },
        { status: 404 },
      );
    }

    evictAccountFromCache(
      deleted.accountId,
      deleted.heroIds,
      deleted.sessionTokenHashes,
    );
    for (const heroId of deleted.heroIds) {
      disconnectHeroSocket(heroId, "Account deleted");
    }

    return Response.json({ ok: true }, { status: 200 });
  } catch (error) {
    console.error("Failed to delete account", error);
    return Response.json(
      { code: "ACCOUNT_DELETE_FAILED", message: "Could not delete account." },
      { status: 500 },
    );
  }
};
