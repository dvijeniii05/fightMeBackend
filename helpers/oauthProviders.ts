import { createHash, timingSafeEqual } from "node:crypto";
import {
  createRemoteJWKSet,
  importPKCS8,
  jwtVerify,
  SignJWT,
  type JWTVerifyGetKey,
} from "jose";

const APPLE_ISSUER = "https://appleid.apple.com";
const APPLE_JWKS_URL = new URL("https://appleid.apple.com/auth/keys");
const APPLE_TOKEN_URL = "https://appleid.apple.com/auth/token";
const APPLE_REVOKE_URL = "https://appleid.apple.com/auth/revoke";

const GOOGLE_ISSUERS = [
  "https://accounts.google.com",
  "accounts.google.com",
] as const;
const GOOGLE_JWKS_URL = new URL("https://www.googleapis.com/oauth2/v3/certs");

const APPLE_CLIENT_SECRET_TTL_SECONDS = 5 * 60;
const OAUTH_HTTP_TIMEOUT_MS = 10_000;

const defaultAppleJwks = createRemoteJWKSet(APPLE_JWKS_URL);
const defaultGoogleJwks = createRemoteJWKSet(GOOGLE_JWKS_URL);

export type VerifiedOAuthIdentity = {
  provider: "apple" | "google";
  subject: string;
  email: string | null;
};

export class OAuthConfigError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "OAuthConfigError";
    this.code = code;
  }
}

export class OAuthTokenError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "OAuthTokenError";
    this.code = code;
  }
}

export class OAuthUpstreamError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "OAuthUpstreamError";
    this.code = code;
  }
}

export type OAuthEnv = Record<string, string | undefined>;

const parseCsvEnv = (raw: string | undefined): string[] =>
  (raw ?? "")
    .split(",")
    .map(part => part.trim())
    .filter(Boolean);

const normalizePrivateKeyPem = (raw: string): string =>
  raw.trim().replace(/\\n/g, "\n");

const safeStringEquals = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
};

export const hashAppleNonce = (rawNonce: string): string =>
  createHash("sha256").update(rawNonce).digest("hex");

const getAppleClientId = (env: OAuthEnv = process.env): string | undefined =>
  env.APPLE_BUNDLE_ID?.trim() || undefined;

export const getGoogleAudiences = (env: OAuthEnv = process.env): string[] => {
  const values = [
    ...(env.GOOGLE_WEB_CLIENT_ID?.trim()
      ? [env.GOOGLE_WEB_CLIENT_ID.trim()]
      : []),
    ...(env.GOOGLE_IOS_CLIENT_ID?.trim()
      ? [env.GOOGLE_IOS_CLIENT_ID.trim()]
      : []),
    ...(env.GOOGLE_ANDROID_CLIENT_ID?.trim()
      ? [env.GOOGLE_ANDROID_CLIENT_ID.trim()]
      : []),
    ...parseCsvEnv(env.GOOGLE_CLIENT_IDS),
  ];
  return [...new Set(values)];
};

type AppleServerCredentials = {
  clientId: string;
  teamId: string;
  keyId: string;
  privateKeyPem: string;
};

const getAppleServerCredentials = (
  env: OAuthEnv = process.env,
): AppleServerCredentials | null => {
  const clientId = getAppleClientId(env);
  const teamId = env.APPLE_TEAM_ID?.trim();
  const keyId = env.APPLE_KEY_ID?.trim();
  const rawPrivateKey = env.APPLE_PRIVATE_KEY?.trim();

  if (!clientId || !teamId || !keyId || !rawPrivateKey) {
    return null;
  }

  return {
    clientId,
    teamId,
    keyId,
    privateKeyPem: normalizePrivateKeyPem(rawPrivateKey),
  };
};

export const createAppleClientSecret = async (
  creds: AppleServerCredentials,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> => {
  const privateKey = await importPKCS8(creds.privateKeyPem, "ES256");
  return await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: creds.keyId })
    .setIssuer(creds.teamId)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + APPLE_CLIENT_SECRET_TTL_SECONDS)
    .setAudience(APPLE_ISSUER)
    .setSubject(creds.clientId)
    .sign(privateKey);
};

export const verifyAppleIdentityToken = async (
  params: {
    identityToken: string;
    rawNonce: string;
  },
  deps?: {
    jwks?: JWTVerifyGetKey;
    env?: OAuthEnv;
  },
): Promise<VerifiedOAuthIdentity & { audience: string }> => {
  const audience = getAppleClientId(deps?.env);
  if (!audience) {
    throw new OAuthConfigError(
      "APPLE_AUTH_UNAVAILABLE",
      "Sign in with Apple is not configured on this server.",
    );
  }

  const rawNonce = params.rawNonce.trim();
  if (!rawNonce || rawNonce.length > 256) {
    throw new OAuthTokenError("INVALID_NONCE", "Apple sign-in nonce is invalid.");
  }

  let payload: Record<string, unknown>;
  try {
    const verified = await jwtVerify(
      params.identityToken,
      deps?.jwks ?? defaultAppleJwks,
      {
        issuer: APPLE_ISSUER,
        audience,
        requiredClaims: ["exp"],
      },
    );
    payload = verified.payload as Record<string, unknown>;
  } catch {
    throw new OAuthTokenError(
      "INVALID_APPLE_TOKEN",
      "Apple identity token could not be verified.",
    );
  }

  const tokenNonce = typeof payload.nonce === "string" ? payload.nonce : "";
  const expectedNonce = hashAppleNonce(rawNonce);
  if (!tokenNonce || !safeStringEquals(tokenNonce.toLowerCase(), expectedNonce)) {
    throw new OAuthTokenError(
      "INVALID_NONCE",
      "Apple sign-in nonce did not match.",
    );
  }

  const subject = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!subject || typeof payload.aud !== "string") {
    throw new OAuthTokenError(
      "INVALID_APPLE_TOKEN",
      "Apple identity token is missing a subject or client ID.",
    );
  }

  const email =
    typeof payload.email === "string" && payload.email.trim().length > 0
      ? payload.email.trim()
      : null;

  return {
    provider: "apple",
    subject,
    email,
    audience: payload.aud,
  };
};

export const verifyGoogleIdToken = async (
  params: { idToken: string },
  deps?: {
    jwks?: JWTVerifyGetKey;
    env?: OAuthEnv;
  },
): Promise<VerifiedOAuthIdentity> => {
  const audiences = getGoogleAudiences(deps?.env);
  if (audiences.length === 0) {
    throw new OAuthConfigError(
      "GOOGLE_AUTH_UNAVAILABLE",
      "Sign in with Google is not configured on this server.",
    );
  }

  let payload: Record<string, unknown>;
  try {
    const verified = await jwtVerify(
      params.idToken,
      deps?.jwks ?? defaultGoogleJwks,
      {
        issuer: [...GOOGLE_ISSUERS],
        audience: audiences,
        requiredClaims: ["exp"],
      },
    );
    payload = verified.payload as Record<string, unknown>;
  } catch {
    throw new OAuthTokenError(
      "INVALID_GOOGLE_TOKEN",
      "Google ID token could not be verified.",
    );
  }

  const subject = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!subject) {
    throw new OAuthTokenError(
      "INVALID_GOOGLE_TOKEN",
      "Google ID token is missing a subject.",
    );
  }

  const emailVerified =
    payload.email_verified === undefined ||
    payload.email_verified === true ||
    payload.email_verified === "true";

  const email =
    emailVerified &&
    typeof payload.email === "string" &&
    payload.email.trim().length > 0
      ? payload.email.trim()
      : null;

  return {
    provider: "google",
    subject,
    email,
  };
};

type OAuthFetch = (url: string, init: RequestInit) => Promise<Response>;

const fetchWithTimeout = async (
  fetchImpl: OAuthFetch,
  url: string,
  init: RequestInit,
): Promise<Response> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), OAUTH_HTTP_TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
};

export const exchangeAppleAuthorizationCode = async (
  authorizationCode: string,
  identity: { subject: string; audience: string },
  deps?: {
    env?: OAuthEnv;
    fetchImpl?: OAuthFetch;
    jwks?: JWTVerifyGetKey;
  },
): Promise<string> => {
  const creds = getAppleServerCredentials(deps?.env);
  if (!creds) {
    throw new OAuthConfigError(
      "APPLE_AUTH_UNAVAILABLE",
      "Apple authorization code exchange is not configured.",
    );
  }
  if (identity.audience !== creds.clientId) {
    throw new OAuthTokenError(
      "INVALID_APPLE_TOKEN",
      "Apple identity token does not match the configured exchange client.",
    );
  }

  const clientSecret = await createAppleClientSecret(creds);
  const form = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: clientSecret,
    code: authorizationCode,
    grant_type: "authorization_code",
  });

  let response: Response;
  try {
    response = await fetchWithTimeout(deps?.fetchImpl ?? fetch, APPLE_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });
  } catch {
    throw new OAuthUpstreamError(
      "APPLE_TOKEN_EXCHANGE_FAILED",
      "Could not reach Apple to complete authorization.",
    );
  }

  const payload = (await response.json().catch(() => null)) as {
    refresh_token?: unknown;
    id_token?: unknown;
    error?: unknown;
  } | null;

  if (
    !response.ok ||
    typeof payload?.refresh_token !== "string" ||
    !payload.refresh_token.trim() ||
    typeof payload.id_token !== "string"
  ) {
    const errorTag =
      typeof payload?.error === "string" ? payload.error : `http_${response.status}`;
    console.warn(`Apple authorization code exchange failed (${errorTag})`);
    throw new OAuthUpstreamError(
      "APPLE_TOKEN_EXCHANGE_FAILED",
      "Could not exchange Apple authorization code.",
    );
  }

  try {
    await jwtVerify(payload.id_token, deps?.jwks ?? defaultAppleJwks, {
      issuer: APPLE_ISSUER,
      audience: identity.audience,
      subject: identity.subject,
      requiredClaims: ["exp"],
    });
  } catch {
    throw new OAuthTokenError(
      "INVALID_APPLE_EXCHANGE_IDENTITY",
      "Apple authorization code does not match the verified identity.",
    );
  }

  return payload.refresh_token;
};

export const revokeAppleRefreshToken = async (
  refreshToken: string,
  deps?: {
    env?: OAuthEnv;
    fetchImpl?: OAuthFetch;
  },
): Promise<void> => {
  const creds = getAppleServerCredentials(deps?.env);
  if (!creds) {
    throw new OAuthConfigError(
      "APPLE_REVOCATION_UNAVAILABLE",
      "Apple token revocation credentials are not configured.",
    );
  }

  const clientSecret = await createAppleClientSecret(creds);
  const form = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: clientSecret,
    token: refreshToken,
    token_type_hint: "refresh_token",
  });

  let response: Response;
  try {
    response = await fetchWithTimeout(
      deps?.fetchImpl ?? fetch,
      APPLE_REVOKE_URL,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      },
    );
  } catch {
    throw new OAuthUpstreamError(
      "APPLE_REVOCATION_FAILED",
      "Could not reach Apple to revoke sign-in token.",
    );
  }

  if (!response.ok) {
    console.warn(`Apple token revocation failed (http_${response.status})`);
    throw new OAuthUpstreamError(
      "APPLE_REVOCATION_FAILED",
      "Apple rejected token revocation.",
    );
  }
};
