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

## Authentication and Admin Configuration

1. Set `DB_URL` for PostgreSQL (Neon) and `ADMIN_SECRET` for admin routes (`/misc/createItem`, `/misc/createBot/:heroName`, `/misc/createBotWithItems`, `/dashboard`, `/dashboard-ws`). Admin routes fail closed (`503`) if `ADMIN_SECRET` is unset.
2. Apply migrations with `bun run dbmig` before deploying.
3. Player clients obtain an opaque session token via `POST /auth/guest` (and later Apple/Google auth) and send `Authorization: Bearer <token>` on all REST routes and on the `/fightroom` WebSocket upgrade.
4. Admin callers can pass `ADMIN_SECRET` via `x-admin-secret`, `Authorization: Bearer <secret>`, or HTTP Basic Auth (used by `/dashboard` and `/dashboard-ws` in browsers).
