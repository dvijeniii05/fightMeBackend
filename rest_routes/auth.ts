import {
  attachIdentityToGuestAccount,
  createBoundAccountWithSession,
  createGuestAccountWithSession,
  resolveConflictKeepGuestAccount,
  revokeSessionById,
  selectAccountIdentities,
  selectAccountIdentityByProviderSubject,
  selectAccountSummary,
  signInToBoundAccount,
  switchGuestToExistingAccount,
  updateIdentityCredentials,
} from "../drizzle/queries/account";
import type { AuthProvider } from "../drizzle/schema/account";
import { authConflictStore } from "../helpers/authConflicts";
import {
  authenticateRequest,
  cacheNewSession,
  disconnectHeroSocket,
  evictAccountFromCache,
  evictSessionFromCache,
  requireAuth,
  type AuthContext,
} from "../helpers/auth";
import {
  exchangeAppleAuthorizationCode,
  OAuthConfigError,
  OAuthTokenError,
  OAuthUpstreamError,
  verifyAppleIdentityToken,
  verifyGoogleIdToken,
} from "../helpers/oauthProviders";
import {
  getClientIp,
  guestByInstallLimiter,
  guestByIpLimiter,
  oauthByIpLimiter,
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

const parseOptionalTokenString = (
  value: unknown,
  maxLength = 8_192,
): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
};

const buildConflictResponse = async (params: {
  provider: AuthProvider;
  subject: string;
  email: string | null;
  appleRefreshToken: string | null;
  guestAccountId: string;
  existingAccountId: string;
  installId: string | null;
  platform: string | null;
}): Promise<Response> => {
  const [currentAccount, existingAccount] = await Promise.all([
    selectAccountSummary(params.guestAccountId),
    selectAccountSummary(params.existingAccountId),
  ]);

  if (!currentAccount || !existingAccount) {
    return Response.json(
      { code: "ACCOUNT_NOT_FOUND", message: "Account no longer exists." },
      { status: 404 },
    );
  }

  const conflictToken = authConflictStore.create({
    provider: params.provider,
    subject: params.subject,
    email: params.email,
    appleRefreshToken: params.appleRefreshToken,
    guestAccountId: params.guestAccountId,
    existingAccountId: params.existingAccountId,
    guestHeroIds: currentAccount.heroes.map(hero => hero.id),
    existingHeroIds: existingAccount.heroes.map(hero => hero.id),
    installId: params.installId,
    platform: params.platform,
  });

  return Response.json(
    {
      code: "ACCOUNT_CONFLICT",
      message: "This sign-in identity is already bound to another account.",
      conflictToken,
      provider: params.provider,
      currentAccount: {
        id: currentAccount.id,
        heroes: currentAccount.heroes,
      },
      existingAccount: {
        id: existingAccount.id,
        heroes: existingAccount.heroes,
      },
    },
    { status: 409 },
  );
};

const handleConflictResolution = async (params: {
  provider: AuthProvider;
  auth: AuthContext | null;
  conflictToken: string;
  resolution: unknown;
}): Promise<Response> => {
  if (!params.auth) {
    return Response.json(
      { code: "UNAUTHORIZED", message: "Valid session required." },
      { status: 401 },
    );
  }

  if (
    params.resolution !== "keep_existing" &&
    params.resolution !== "keep_current"
  ) {
    return Response.json(
      {
        code: "INVALID_RESOLUTION",
        message: "resolution must be keep_existing or keep_current.",
      },
      { status: 400 },
    );
  }

  const pending = authConflictStore.claim({
    conflictToken: params.conflictToken,
    provider: params.provider,
    guestAccountId: params.auth.accountId,
  });

  if (!pending) {
    return Response.json(
      {
        code: "CONFLICT_EXPIRED",
        message: "This account choice has expired. Sign in again to continue.",
      },
      { status: 410 },
    );
  }

  if (params.resolution === "keep_existing") {
    const switched = await switchGuestToExistingAccount({
      guestAccountId: pending.guestAccountId,
      existingAccountId: pending.existingAccountId,
      provider: pending.provider,
      subject: pending.subject,
      email: pending.email,
      appleRefreshToken: pending.appleRefreshToken,
      installId: pending.installId,
      platform: pending.platform,
      requireEmptyGuest: false,
      expectedGuestHeroIds: pending.guestHeroIds,
    });

    if (!switched.ok) {
      const status =
        switched.code === "ACCOUNT_NOT_FOUND"
          ? 404
          : switched.code === "IDENTITY_CHANGED"
            ? 410
            : 409;
      return Response.json(
        {
          code: switched.code,
          message: "Could not switch accounts. Sign in again to retry.",
        },
        { status },
      );
    }

    evictAccountFromCache(
      switched.deletedGuest.accountId,
      switched.deletedGuest.heroIds,
      switched.deletedGuest.sessionTokenHashes,
    );
    for (const heroId of switched.deletedGuest.heroIds) {
      disconnectHeroSocket(heroId, "Account abandoned");
    }

    cacheNewSession({
      sessionId: switched.sessionId,
      accountId: switched.account.id,
      tokenHash: switched.tokenHash,
      expiresAt: switched.expiresAt,
    });

    return Response.json(
      {
        token: switched.token,
        expiresAt: switched.expiresAt.toISOString(),
        account: switched.account,
        mode: "conflict_resolved_existing",
      },
      { status: 200 },
    );
  }

  const kept = await resolveConflictKeepGuestAccount({
    guestAccountId: pending.guestAccountId,
    existingAccountId: pending.existingAccountId,
    expectedExistingHeroIds: pending.existingHeroIds,
    provider: pending.provider,
    subject: pending.subject,
    email: pending.email,
    appleRefreshToken: pending.appleRefreshToken,
  });

  if (!kept.ok) {
    const status =
      kept.code === "ACCOUNT_NOT_FOUND"
        ? 404
        : kept.code === "IDENTITY_CHANGED"
          ? 410
          : 409;
    return Response.json(
      {
        code: kept.code,
        message: "Could not bind this account. Sign in again to retry.",
      },
      { status },
    );
  }

  evictAccountFromCache(
    kept.deletedExisting.accountId,
    kept.deletedExisting.heroIds,
    kept.deletedExisting.sessionTokenHashes,
  );
  for (const heroId of kept.deletedExisting.heroIds) {
    disconnectHeroSocket(heroId, "Account replaced");
  }

  return Response.json(
    {
      token: null,
      expiresAt: params.auth.expiresAt.toISOString(),
      account: kept.account,
      mode: "conflict_resolved_current",
    },
    { status: 200 },
  );
};

const handleProviderAuthRoute = async (
  provider: AuthProvider,
  req: Request,
  server?: Bun.Server,
): Promise<Response> => {
  if (req.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  const clientIp = getClientIp(req, server);
  const ipLimit = oauthByIpLimiter.check(clientIp);
  if (!ipLimit.allowed) {
    return rateLimitedResponse(ipLimit.retryAfterSeconds);
  }

  // If the client sent an Authorization header (e.g. a guest binding their account),
  // fail closed on an invalid/expired token rather than silently signing in fresh.
  const hasAuthHeader = Boolean(req.headers.get("authorization")?.trim());
  const auth = hasAuthHeader ? await authenticateRequest(req) : null;
  if (hasAuthHeader && !auth) {
    return Response.json(
      { code: "UNAUTHORIZED", message: "Valid session required." },
      { status: 401 },
    );
  }

  const body = await req.json().catch(() => null);
  const record =
    body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  if (!record) {
    return Response.json(
      { code: "INVALID_BODY", message: "JSON request body is required." },
      { status: 400 },
    );
  }

  const conflictToken = parseOptionalShortString(record.conflictToken, 256);
  if (conflictToken) {
    try {
      return await handleConflictResolution({
        provider,
        auth,
        conflictToken,
        resolution: record.resolution,
      });
    } catch (error) {
      console.error(`Failed to resolve ${provider} account conflict`, error);
      return Response.json(
        {
          code: "CONFLICT_RESOLUTION_FAILED",
          message: "Could not resolve account conflict.",
        },
        { status: 500 },
      );
    }
  }

  const installId = parseOptionalShortString(record.installId, 128);
  const platform = parseOptionalShortString(record.platform, 32);

  let subject: string;
  let email: string | null = null;
  let appleRefreshToken: string | null = null;

  try {
    if (provider === "apple") {
      const identityToken = parseOptionalTokenString(record.identityToken);
      const rawNonce = parseOptionalShortString(record.rawNonce, 256);
      const authorizationCode = parseOptionalTokenString(
        record.authorizationCode,
        2_048,
      );

      if (!identityToken || !rawNonce || !authorizationCode) {
        return Response.json(
          {
            code: "INVALID_APPLE_REQUEST",
            message: "identityToken, authorizationCode, and rawNonce are required.",
          },
          { status: 400 },
        );
      }

      const verified = await verifyAppleIdentityToken({
        identityToken,
        rawNonce,
      });
      subject = verified.subject;
      email = verified.email;

      appleRefreshToken = await exchangeAppleAuthorizationCode(
        authorizationCode,
        verified,
      );
    } else {
      const idToken = parseOptionalTokenString(record.idToken);
      if (!idToken) {
        return Response.json(
          {
            code: "INVALID_GOOGLE_REQUEST",
            message: "idToken is required.",
          },
          { status: 400 },
        );
      }

      const verified = await verifyGoogleIdToken({ idToken });
      subject = verified.subject;
      email = verified.email;
    }
  } catch (error) {
    if (error instanceof OAuthConfigError) {
      return Response.json(
        { code: error.code, message: error.message },
        { status: 503 },
      );
    }
    if (error instanceof OAuthTokenError) {
      // A 401 tells the client to clear its game session, not retry the provider.
      return Response.json(
        { code: error.code, message: error.message },
        { status: 400 },
      );
    }
    if (error instanceof OAuthUpstreamError) {
      return Response.json(
        { code: error.code, message: error.message },
        { status: 502 },
      );
    }
    console.error(`Unexpected ${provider} token verification failure`, error);
    return Response.json(
      { code: "AUTH_FAILED", message: "Could not verify sign-in credentials." },
      { status: 500 },
    );
  }

  try {
    const existingIdentity = await selectAccountIdentityByProviderSubject(
      provider,
      subject,
    );

    // Case 1 & 2: No active session — sign in (restore) or create a new bound account.
    if (!auth) {
      if (existingIdentity) {
        const signedIn = await signInToBoundAccount({
          accountId: existingIdentity.accountId,
          identityId: existingIdentity.id,
          email,
          appleRefreshToken,
          installId,
          platform,
        });
        if (!signedIn) {
          return Response.json(
            { code: "ACCOUNT_NOT_FOUND", message: "Account no longer exists." },
            { status: 404 },
          );
        }

        cacheNewSession({
          sessionId: signedIn.sessionId,
          accountId: signedIn.account.id,
          tokenHash: signedIn.tokenHash,
          expiresAt: signedIn.expiresAt,
        });

        return Response.json(
          {
            token: signedIn.token,
            expiresAt: signedIn.expiresAt.toISOString(),
            account: signedIn.account,
            mode: "signed_in",
          },
          { status: 200 },
        );
      }

      const created = await createBoundAccountWithSession({
        provider,
        subject,
        email,
        appleRefreshToken,
        installId,
        platform,
      });

      if (!created.ok) {
        // Concurrent creation race on (provider, subject): sign into the winning account.
        const racedIdentity = await selectAccountIdentityByProviderSubject(
          provider,
          subject,
        );
        if (racedIdentity) {
          const signedIn = await signInToBoundAccount({
            accountId: racedIdentity.accountId,
            identityId: racedIdentity.id,
            email,
            appleRefreshToken,
            installId,
            platform,
          });
          if (signedIn) {
            cacheNewSession({
              sessionId: signedIn.sessionId,
              accountId: signedIn.account.id,
              tokenHash: signedIn.tokenHash,
              expiresAt: signedIn.expiresAt,
            });
            return Response.json(
              {
                token: signedIn.token,
                expiresAt: signedIn.expiresAt.toISOString(),
                account: signedIn.account,
                mode: "signed_in",
              },
              { status: 200 },
            );
          }
        }
        return Response.json(
          { code: "AUTH_FAILED", message: "Could not complete sign-in." },
          { status: 409 },
        );
      }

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
          mode: "created",
        },
        { status: 201 },
      );
    }

    // Active session exists: inspect current account binding state.
    const currentIdentities = await selectAccountIdentities(auth.accountId);

    // Case 6: Already bound account (second provider linking is out of scope for v1.0).
    if (currentIdentities.length > 0) {
      const sameIdentity = currentIdentities.find(
        identity =>
          identity.provider === provider && identity.subject === subject,
      );
      if (sameIdentity) {
        await updateIdentityCredentials({
          identityId: sameIdentity.id,
          email,
          appleRefreshToken,
        });
        const account = await selectAccountSummary(auth.accountId);
        if (!account) {
          return Response.json(
            { code: "UNAUTHORIZED", message: "Account no longer exists." },
            { status: 401 },
          );
        }
        return Response.json(
          {
            token: null,
            expiresAt: auth.expiresAt.toISOString(),
            account,
            mode: "already_bound",
          },
          { status: 200 },
        );
      }

      return Response.json(
        {
          code: "ALREADY_BOUND",
          message: "This account is already bound to a sign-in provider.",
        },
        { status: 409 },
      );
    }

    // Case 3: Guest session + unknown identity -> bind in place.
    if (!existingIdentity) {
      const attached = await attachIdentityToGuestAccount({
        accountId: auth.accountId,
        provider,
        subject,
        email,
        appleRefreshToken,
      });

      if (attached.ok) {
        return Response.json(
          {
            token: null,
            expiresAt: auth.expiresAt.toISOString(),
            account: attached.account,
            mode: "bound",
          },
          { status: 200 },
        );
      }

      if (attached.code === "ALREADY_BOUND") {
        return Response.json(
          {
            code: "ALREADY_BOUND",
            message: "This account is already bound to a sign-in provider.",
          },
          { status: 409 },
        );
      }

      if (attached.code === "ACCOUNT_NOT_FOUND") {
        return Response.json(
          { code: "UNAUTHORIZED", message: "Account no longer exists." },
          { status: 401 },
        );
      }
      // attached.code === "IDENTITY_IN_USE": fall through to conflict/restore lookup below.
    }

    const ownedIdentity =
      existingIdentity ??
      (await selectAccountIdentityByProviderSubject(provider, subject));
    if (!ownedIdentity) {
      return Response.json(
        { code: "AUTH_FAILED", message: "Could not complete account binding." },
        { status: 409 },
      );
    }

    // Case 4 & 5: Guest session + identity already owned by another account.
    const guestSummary = await selectAccountSummary(auth.accountId);
    if (!guestSummary) {
      return Response.json(
        { code: "UNAUTHORIZED", message: "Account no longer exists." },
        { status: 401 },
      );
    }

    if (guestSummary.heroes.length === 0) {
      const switched = await switchGuestToExistingAccount({
        guestAccountId: auth.accountId,
        existingAccountId: ownedIdentity.accountId,
        provider,
        subject,
        email,
        appleRefreshToken,
        installId,
        platform,
        requireEmptyGuest: true,
      });

      if (switched.ok) {
        evictAccountFromCache(
          switched.deletedGuest.accountId,
          switched.deletedGuest.heroIds,
          switched.deletedGuest.sessionTokenHashes,
        );
        cacheNewSession({
          sessionId: switched.sessionId,
          accountId: switched.account.id,
          tokenHash: switched.tokenHash,
          expiresAt: switched.expiresAt,
        });

        return Response.json(
          {
            token: switched.token,
            expiresAt: switched.expiresAt.toISOString(),
            account: switched.account,
            mode: "restored",
          },
          { status: 200 },
        );
      }

      if (switched.code !== "GUEST_NOT_EMPTY") {
        return Response.json(
          { code: switched.code, message: "Could not restore bound account." },
          { status: switched.code === "ACCOUNT_NOT_FOUND" ? 404 : 409 },
        );
      }
    }

    return await buildConflictResponse({
      provider,
      subject,
      email,
      appleRefreshToken,
      guestAccountId: auth.accountId,
      existingAccountId: ownedIdentity.accountId,
      installId,
      platform,
    });
  } catch (error) {
    console.error(`Failed to complete ${provider} auth`, error);
    return Response.json(
      { code: "AUTH_FAILED", message: "Could not complete sign-in." },
      { status: 500 },
    );
  }
};

export const appleSignInRoute = async (req: Request, server?: Bun.Server) =>
  await handleProviderAuthRoute("apple", req, server);

export const googleSignInRoute = async (req: Request, server?: Bun.Server) =>
  await handleProviderAuthRoute("google", req, server);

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
