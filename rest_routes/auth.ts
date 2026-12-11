import {
  createGuestAccountWithSession,
  revokeSessionById,
} from "../drizzle/queries/account";
import {
  cacheNewSession,
  evictSessionFromCache,
  requireAuth,
} from "../helpers/auth";
import {
  getClientIp,
  guestByInstallLimiter,
  guestByIpLimiter,
  rateLimitedResponse,
} from "../helpers/rateLimit";

const parseOptionalShortString = (
  value: unknown,
  maxLength: number,
): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
};

export const guestSignInRoute = async (req: Request, server?: Bun.Server) => {
  if (req.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  const clientIp = getClientIp(req, server);
  const ipLimit = guestByIpLimiter.check(clientIp);
  if (!ipLimit.allowed) {
    return rateLimitedResponse(ipLimit.retryAfterSeconds);
  }

  let body: unknown = null;
  const contentLength = req.headers.get("content-length");
  if (contentLength !== "0") {
    body = await req.json().catch(() => null);
  }

  const record =
    body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const installId = parseOptionalShortString(record?.installId, 128);
  const platform = parseOptionalShortString(record?.platform, 32);

  if (installId) {
    const installLimit = guestByInstallLimiter.check(installId);
    if (!installLimit.allowed) {
      return rateLimitedResponse(installLimit.retryAfterSeconds);
    }
  }

  try {
    const created = await createGuestAccountWithSession({
      installId,
      platform,
    });

    cacheNewSession({
      sessionId: created.sessionId,
      accountId: created.account.id,
      tokenHash: created.tokenHash,
      expiresAt: created.expiresAt,
    });

    return Response.json(
      {
        token: created.token,
        expiresAt: created.expiresAt.toISOString(),
        account: created.account,
      },
      { status: 201 },
    );
  } catch (error) {
    console.error("Failed to create guest session", error);
    return Response.json(
      { code: "GUEST_SIGNIN_FAILED", message: "Could not create guest session." },
      { status: 500 },
    );
  }
};

export const logoutRoute = async (req: Request) => {
  if (req.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  const authResult = await requireAuth(req);
  if (!authResult.ok) return authResult.response;

  try {
    await revokeSessionById(authResult.auth.sessionId);
    evictSessionFromCache(authResult.auth.tokenHash);
    return Response.json({ ok: true }, { status: 200 });
  } catch (error) {
    console.error("Failed to revoke session", error);
    return Response.json(
      { code: "LOGOUT_FAILED", message: "Could not revoke session." },
      { status: 500 },
    );
  }
};
