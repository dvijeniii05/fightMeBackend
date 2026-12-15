# fightmebackend

To install dependencies:

```bash
bun install
```

To run:

```bash
bun run app.ts
```

This project was created using `bun init` in bun v1.1.4. [Bun](https://bun.sh) is a fast all-in-one JavaScript runtime.

## Mobile update policy

`GET /app/version` returns independent `ios` and `android` policies. Edit
`APP_VERSIONS` in [constants/appVersion.ts](constants/appVersion.ts) and deploy
the backend once the release is available in the corresponding store.

Set `APP_STORE_URL_IOS` and `APP_STORE_URL_ANDROID` to enable store links.
Environment variables do not override versions. Use three numeric components (up to
nine digits each), optionally prefixed with `v`. Blank or malformed versions
or a minimum above latest return `null` for that platform only.

The client requires updates below `minimumSupportedVersion`, offers optional
updates below `latestVersion`, and skips checks during combat. The API and
WebSocket do not enforce versions.

## Authentication and Admin Configuration

1. Set `DB_URL` for PostgreSQL (Neon) and `ADMIN_SECRET` for admin routes (`/misc/createItem`, `/misc/createBot/:heroName`, `/misc/createBotWithItems`, `/dashboard`, `/dashboard-ws`). Admin routes fail closed (`503`) if `ADMIN_SECRET` is unset.
2. Apply migrations with `bun run dbmig` before deploying.
3. Player clients obtain an opaque session token via `POST /auth/guest`, `POST /auth/apple`, or `POST /auth/google` and send `Authorization: Bearer <token>` on all REST routes and on the `/fightroom` WebSocket upgrade.
4. Admin callers can pass `ADMIN_SECRET` via `x-admin-secret`, `Authorization: Bearer <secret>`, or HTTP Basic Auth (used by `/dashboard` and `/dashboard-ws` in browsers).
5. Sign in with Apple configuration:
   - `APPLE_BUNDLE_ID` (e.g. `strike.forge.abyss`) is the client ID used for identity verification, code exchange, and token revocation.
   - `APPLE_TEAM_ID`, `APPLE_KEY_ID`, and `APPLE_PRIVATE_KEY` (PKCS#8 ES256 `.p8` PEM; literal `\n` sequences are accepted) are required for Apple sign-in and token revocation. Sign-in requires an authorization code and only stores a refresh token issued for the verified Apple identity.
   - Accounts created by older builds without a refresh token can sign in again to store one. If they request deletion before signing in again, deletion still proceeds and logs that no Apple token was available to revoke.
6. Sign in with Google configuration:
   - `GOOGLE_WEB_CLIENT_ID` (server OAuth client ID; optional `GOOGLE_IOS_CLIENT_ID`, `GOOGLE_ANDROID_CLIENT_ID`, or comma-separated `GOOGLE_CLIENT_IDS` for additional allowed ID token audiences).
   - Provider routes fail closed (`503`) if their required client IDs are unset.
