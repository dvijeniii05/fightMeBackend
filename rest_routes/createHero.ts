import { randomUUIDv7, type BunRequest } from "bun";
import { insertHero } from "../drizzle/queries/hero";

interface Props {
  req: BunRequest<"/misc/createBot/:heroName">;
  isBot?: boolean;
}

export const createHero = async ({ req, isBot = true }: Props) => {
  const { heroName } = req.params;
  const heroId = randomUUIDv7();
  console.log("CREATE_BOT_FUNC", heroId, heroName, isBot);

  try {
    await insertHero({
      data: { id: heroId, nickname: heroName },
      isBot,
    });
  } catch (err: any) {
    console.log("CREATE_BOT_ERROR", err);
    if (err.code === "23505" || err.cause?.code === "23505") {
      return new Response(
        JSON.stringify({
          message: "Nickname is already taken.",
          code: "NICKNAME_NOT_UNIQUE",
        }),
        { status: 409 },
      );
    }

    return Response.json(
      { message: `ERROR: bot creation failed for ${heroName}` },
      { status: 502 },
    );
  }
  console.log(`Bot created with heroId: ${heroId}`);
  return Response.json({ heroId }, { status: 200 });
};
