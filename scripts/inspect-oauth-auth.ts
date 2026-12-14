import assert from "node:assert/strict";
import {
  createLocalJWKSet,
  exportJWK,
  exportPKCS8,
  generateKeyPair,
  jwtVerify,
  SignJWT,
} from "jose";
import { AuthConflictStore, matchesConflictRoster } from "../helpers/authConflicts";
import {
  exchangeAppleAuthorizationCode,
  hashAppleNonce,
  OAuthConfigError,
  OAuthTokenError,
  OAuthUpstreamError,
  revokeAppleRefreshToken,
  verifyAppleIdentityToken,
  verifyGoogleIdToken,
} from "../helpers/oauthProviders";

const run = async () => {
  // 1. Generate local RS256 JWKS for mocked Apple & Google ID tokens.
  const appleIdKey = await generateKeyPair("RS256");
  const applePubJwk = { ...(await exportJWK(appleIdKey.publicKey)), kid: "apple-k1" };
  const appleJwks = createLocalJWKSet({ keys: [applePubJwk] });

  const googleIdKey = await generateKeyPair("RS256");
  const googlePubJwk = { ...(await exportJWK(googleIdKey.publicKey)), kid: "google-k1" };
  const googleJwks = createLocalJWKSet({ keys: [googlePubJwk] });

  const appleEnv = { APPLE_BUNDLE_ID: "strike.forge.abyss" };
  const googleEnv = { GOOGLE_WEB_CLIENT_ID: "google-server-client.apps.googleusercontent.com" };

  // 2. Valid Apple identity token + matching nonce passes.
  const rawNonce = "test-raw-nonce-1234567890";
  const validAppleJwt = await new SignJWT({
    nonce: hashAppleNonce(rawNonce),
    email: "relay@privaterelay.appleid.com",
  })
    .setProtectedHeader({ alg: "RS256", kid: "apple-k1" })
    .setIssuer("https://appleid.apple.com")
    .setAudience("strike.forge.abyss")
    .setSubject("apple-user-sub-001")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(appleIdKey.privateKey);

  const verifiedApple = await verifyAppleIdentityToken(
    { identityToken: validAppleJwt, rawNonce },
    { jwks: appleJwks, env: appleEnv },
  );
  assert.equal(verifiedApple.provider, "apple");
  assert.equal(verifiedApple.subject, "apple-user-sub-001");
  assert.equal(verifiedApple.email, "relay@privaterelay.appleid.com");

  // 3. Mismatched Apple nonce fails with OAuthTokenError.
  await assert.rejects(
    () =>
      verifyAppleIdentityToken(
        { identityToken: validAppleJwt, rawNonce: "wrong-nonce" },
        { jwks: appleJwks, env: appleEnv },
      ),
    err => err instanceof OAuthTokenError && err.code === "INVALID_NONCE",
  );

  // 4. Unconfigured Apple env fails closed with OAuthConfigError.
  await assert.rejects(
    () =>
      verifyAppleIdentityToken(
        { identityToken: validAppleJwt, rawNonce },
        { jwks: appleJwks, env: {} },
      ),
    err => err instanceof OAuthConfigError && err.code === "APPLE_AUTH_UNAVAILABLE",
  );

  // 5. Valid Google ID token passes.
  const validGoogleJwt = await new SignJWT({
    email: "player@example.com",
    email_verified: true,
  })
    .setProtectedHeader({ alg: "RS256", kid: "google-k1" })
    .setIssuer("https://accounts.google.com")
    .setAudience("google-server-client.apps.googleusercontent.com")
    .setSubject("google-user-sub-999")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(googleIdKey.privateKey);

  const verifiedGoogle = await verifyGoogleIdToken(
    { idToken: validGoogleJwt },
    { jwks: googleJwks, env: googleEnv },
  );
  assert.equal(verifiedGoogle.provider, "google");
  assert.equal(verifiedGoogle.subject, "google-user-sub-999");
  assert.equal(verifiedGoogle.email, "player@example.com");

  // 6. Google ID token with wrong audience fails.
  await assert.rejects(
    () =>
      verifyGoogleIdToken(
        { idToken: validGoogleJwt },
        { jwks: googleJwks, env: { GOOGLE_WEB_CLIENT_ID: "other-client" } },
      ),
    err => err instanceof OAuthTokenError && err.code === "INVALID_GOOGLE_TOKEN",
  );

  // 7. Apple ES256 client_secret + authorization code exchange + revocation.
  const appleSecretKey = await generateKeyPair("ES256", { extractable: true });
  const privatePem = await exportPKCS8(appleSecretKey.privateKey);
  const fullAppleEnv = {
    APPLE_BUNDLE_ID: "strike.forge.abyss",
    APPLE_TEAM_ID: "TEAM123456",
    APPLE_KEY_ID: "KEY1234567",
    APPLE_PRIVATE_KEY: privatePem.replace(/\n/g, "\\n"),
  };

  let capturedTokenBody = "";
  const exchangeDeps: NonNullable<Parameters<typeof exchangeAppleAuthorizationCode>[2]> = {
    env: fullAppleEnv,
    jwks: appleJwks,
    fetchImpl: async (_url, init) => {
      capturedTokenBody = String(init.body ?? "");
      return Response.json({
        id_token: validAppleJwt,
        refresh_token: "apple-refresh-tok-001",
      });
    },
  };
  const refreshToken = await exchangeAppleAuthorizationCode(
    "auth-code-xyz",
    verifiedApple,
    exchangeDeps,
  );
  assert.equal(refreshToken, "apple-refresh-tok-001");
  await assert.rejects(
    () => exchangeAppleAuthorizationCode(
      "auth-code-xyz",
      { ...verifiedApple, subject: "different-apple-subject" },
      exchangeDeps,
    ),
    err => err instanceof OAuthTokenError && err.code === "INVALID_APPLE_EXCHANGE_IDENTITY",
  );
  await assert.rejects(
    () => exchangeAppleAuthorizationCode("auth-code-xyz", verifiedApple, {
      ...exchangeDeps,
      fetchImpl: async () => Response.json({ id_token: validAppleJwt }),
    }),
    err => err instanceof OAuthUpstreamError && err.code === "APPLE_TOKEN_EXCHANGE_FAILED",
  );

  const tokenParams = new URLSearchParams(capturedTokenBody);
  assert.equal(tokenParams.get("client_id"), "strike.forge.abyss");
  assert.equal(tokenParams.get("grant_type"), "authorization_code");
  assert.equal(tokenParams.get("code"), "auth-code-xyz");
  const clientSecret = tokenParams.get("client_secret");
  assert.ok(clientSecret);
  const verifiedSecret = await jwtVerify(clientSecret, appleSecretKey.publicKey, {
    issuer: "TEAM123456",
    audience: "https://appleid.apple.com",
    subject: "strike.forge.abyss",
  });
  assert.equal(verifiedSecret.protectedHeader.kid, "KEY1234567");

  await assert.rejects(
    () => exchangeAppleAuthorizationCode("auth-code-xyz", verifiedApple, { env: appleEnv }),
    err => err instanceof OAuthConfigError && err.code === "APPLE_AUTH_UNAVAILABLE",
  );

  // Revocation succeeds on 200 and throws OAuthUpstreamError on 400.
  let capturedRevokeBody = "";
  await revokeAppleRefreshToken("apple-refresh-tok-001", {
    env: fullAppleEnv,
    fetchImpl: async (_url, init) => {
      capturedRevokeBody = String(init.body ?? "");
      return new Response(null, { status: 200 });
    },
  });
  const revokeParams = new URLSearchParams(capturedRevokeBody);
  assert.equal(revokeParams.get("token"), "apple-refresh-tok-001");
  assert.equal(revokeParams.get("token_type_hint"), "refresh_token");

  await assert.rejects(
    () =>
      revokeAppleRefreshToken("apple-refresh-tok-001", {
        env: fullAppleEnv,
        fetchImpl: async () => new Response("bad", { status: 400 }),
      }),
    err => err instanceof OAuthUpstreamError && err.code === "APPLE_REVOCATION_FAILED",
  );

  // 8. AuthConflictStore: create, reject wrong guest/provider, single-use claim, expiry.
  const store = new AuthConflictStore({ ttlMs: 1_000 });
  const now = 10_000;
  const conflictToken = store.create(
    {
      provider: "apple",
      subject: "sub-1",
      email: null,
      appleRefreshToken: "ref-1",
      guestAccountId: "guest-1",
      existingAccountId: "bound-1",
      guestHeroIds: ["guest-hero"],
      existingHeroIds: ["bound-hero"],
      installId: "inst-1",
      platform: "ios",
    },
    now,
  );
  assert.equal(
    store.claim(
      { conflictToken, provider: "google", guestAccountId: "guest-1" },
      now + 100,
    ),
    null,
  );
  assert.equal(
    store.claim(
      { conflictToken, provider: "apple", guestAccountId: "guest-2" },
      now + 100,
    ),
    null,
  );
  const claimed = store.claim(
    { conflictToken, provider: "apple", guestAccountId: "guest-1" },
    now + 100,
  );
  assert.equal(claimed?.existingAccountId, "bound-1");
  assert.equal(claimed?.appleRefreshToken, "ref-1");
  assert.deepEqual(claimed?.guestHeroIds, ["guest-hero"]);
  assert.deepEqual(claimed?.existingHeroIds, ["bound-hero"]);
  assert.equal(matchesConflictRoster(["a", "b"], ["b", "a"]), true);
  assert.equal(matchesConflictRoster(["a"], ["a", "b"]), false);
  assert.equal(matchesConflictRoster(["a", "b"], ["a"]), false);
  assert.equal(matchesConflictRoster(["a"], ["b"]), false);
  // Single-use: second claim returns null.
  assert.equal(
    store.claim(
      { conflictToken, provider: "apple", guestAccountId: "guest-1" },
      now + 200,
    ),
    null,
  );
  // Expiry check.
  const expiringToken = store.create(
    {
      provider: "google",
      subject: "sub-2",
      email: "a@b.c",
      appleRefreshToken: null,
      guestAccountId: "guest-3",
      existingAccountId: "bound-3",
      guestHeroIds: [],
      existingHeroIds: [],
      installId: null,
      platform: "android",
    },
    now,
  );
  assert.equal(
    store.claim(
      { conflictToken: expiringToken, provider: "google", guestAccountId: "guest-3" },
      now + 1_500,
    ),
    null,
  );

  console.log("inspect-oauth-auth: all checks passed");
};

await run();
