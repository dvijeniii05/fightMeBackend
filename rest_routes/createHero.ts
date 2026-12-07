import { randomUUIDv7, type BunRequest } from "bun";
import { createHash, timingSafeEqual } from "node:crypto";
import { insertHero } from "../drizzle/queries/hero";
import type { InsertHero } from "../drizzle/schema/hero";

interface Props {
  req:
    | BunRequest<"/user/registerHero/:heroName">
    | BunRequest<"/misc/createBot/:heroName">;
  isBot?: boolean;
}

export const createHero = async ({ req, isBot = false }: Props) => {
  let betaAccessSource: InsertHero["betaAccessSource"];
  if (!isBot) {
    if (req.method !== "POST") {
      return new Response(null, { status: 405, headers: { Allow: "POST" } });
    }

    const { BETA_STORE_REVIEW_CODE, BETA_INTERNAL_CODE } = process.env;
    if (
      !BETA_STORE_REVIEW_CODE ||
      !BETA_INTERNAL_CODE ||
      BETA_STORE_REVIEW_CODE === BETA_INTERNAL_CODE
    ) {
      return Response.json({ code: "BETA_UNAVAILABLE" }, { status: 503 });
    }

    const body: unknown = await req.json().catch(() => null);
    const betaCode =
      body && typeof body === "object" && "betaCode" in body
        ? body.betaCode
        : null;
    if (typeof betaCode === "string" && betaCode.length <= 128) {
      const digest = createHash("sha256").update(betaCode).digest();
      const matchesStore = timingSafeEqual(
        digest,
        createHash("sha256").update(BETA_STORE_REVIEW_CODE).digest(),
      );
      const matchesInternal = timingSafeEqual(
        digest,
        createHash("sha256").update(BETA_INTERNAL_CODE).digest(),
      );
      if (matchesStore) betaAccessSource = "store_review";
      else if (matchesInternal) betaAccessSource = "internal";
    }
    if (!betaAccessSource) {
      return Response.json({ code: "INVALID_BETA_CODE" }, { status: 403 });
    }
  }

  const { heroName } = req.params;
  const heroId = randomUUIDv7();
  console.log("CREATE_USER_FUNC", heroId, heroName, isBot);

  try {
    await insertHero({
      data: { id: heroId, nickname: heroName, betaAccessSource },
      isBot,
    });
  } catch (err: any) {
    console.log("CREATE_USER_ERROR", err);
    if (err.code === "23505") {
      // 23505 = unique_violation in PostgreSQL
      return new Response(
        JSON.stringify({
          message: "Nickname is already taken.",
          code: "NICKNAME_NOT_UNIQUE",
        }),
        { status: 409 },
      ); // Conflict
    }

    return Response.json(
      { message: `ERROR: hero creaion failed for ${heroName}` },
      { status: 502 },
    );
  }
  console.log(`Hero created with heroId: ${heroId}`);
  return Response.json({ heroId: heroId }, { status: 200 });
};
