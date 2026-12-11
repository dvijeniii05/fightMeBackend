import { type BunRequest } from "bun";
import { isHeroAvatarId } from "../constants/characterAppearance";
import {
  BIRTHPLACES,
  HERO_APPEARANCE_IDS,
  HERO_NAME_RULES,
  getBirthplaceById,
  isStarterWeaponTemplateId,
  validateHeroName,
} from "../constants/onboarding";
import {
  createHeroForAccount,
  deleteHeroOwnedByAccount,
  isNicknameTaken,
  selectStarterWeaponTemplates,
} from "../drizzle/queries/account";
import { selectHero, selectPublicHero } from "../drizzle/queries/hero";
import {
  cacheHeroOwner,
  disconnectHeroSocket,
  evictHeroOwnershipFromCache,
  requireAuth,
  requireHeroOwnership,
} from "../helpers/auth";
import {
  nameCheckBySessionLimiter,
  rateLimitedResponse,
} from "../helpers/rateLimit";

const isUniqueViolation = (err: unknown): boolean => {
  if (!err || typeof err !== "object") return false;
  const record = err as { code?: unknown; cause?: { code?: unknown } };
  return record.code === "23505" || record.cause?.code === "23505";
};

export const getHeroCreationOptionsRoute = async (req: Request) => {
  if (req.method !== "GET") {
    return new Response(null, { status: 405, headers: { Allow: "GET" } });
  }

  const authResult = await requireAuth(req);
  if (!authResult.ok) return authResult.response;

  try {
    const starterWeapons = await selectStarterWeaponTemplates();
    return Response.json(
      {
        starterWeapons,
        birthplaces: BIRTHPLACES,
        nameRules: HERO_NAME_RULES,
        appearanceIds: HERO_APPEARANCE_IDS,
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("Failed to load hero creation options", error);
    return Response.json(
      {
        code: "CREATION_OPTIONS_FAILED",
        message: "Could not load hero creation options.",
      },
      { status: 500 },
    );
  }
};

export const checkHeroNameAvailableRoute = async (req: Request) => {
  if (req.method !== "GET") {
    return new Response(null, { status: 405, headers: { Allow: "GET" } });
  }

  const authResult = await requireAuth(req);
  if (!authResult.ok) return authResult.response;

  const rateLimit = nameCheckBySessionLimiter.check(authResult.auth.sessionId);
  if (!rateLimit.allowed) {
    return rateLimitedResponse(rateLimit.retryAfterSeconds);
  }

  const url = new URL(req.url);
  const rawName = url.searchParams.get("name") ?? "";
  const validation = validateHeroName(rawName);
  if (!validation.ok) {
    return Response.json(
      {
        available: false,
        reason: "INVALID_NAME",
        message: validation.message,
      },
      { status: 200 },
    );
  }

  try {
    const taken = await isNicknameTaken(validation.nickname);
    if (taken) {
      return Response.json(
        {
          available: false,
          reason: "TAKEN",
          message: "Nickname is already taken.",
        },
        { status: 200 },
      );
    }

    return Response.json(
      { available: true, nickname: validation.nickname },
      { status: 200 },
    );
  } catch (error) {
    console.error("Failed to check hero name availability", error);
    return Response.json(
      {
        code: "NAME_CHECK_FAILED",
        message: "Could not verify hero name availability.",
      },
      { status: 500 },
    );
  }
};

export const createAccountHeroRoute = async (req: Request) => {
  if (req.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  const authResult = await requireAuth(req);
  if (!authResult.ok) return authResult.response;

  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json(
      { code: "INVALID_BODY", message: "Request body must be JSON." },
      { status: 400 },
    );
  }

  const record = body as Record<string, unknown>;
  const nameValidation = validateHeroName(record.nickname);
  if (!nameValidation.ok) {
    return Response.json(
      { code: "INVALID_NAME", message: nameValidation.message },
      { status: 400 },
    );
  }

  if (!isHeroAvatarId(record.appearanceId)) {
    return Response.json(
      { code: "INVALID_APPEARANCE", message: "Invalid appearance ID." },
      { status: 400 },
    );
  }

  if (!isStarterWeaponTemplateId(record.starterWeaponId)) {
    return Response.json(
      { code: "INVALID_STARTER_WEAPON", message: "Invalid starter weapon ID." },
      { status: 400 },
    );
  }

  const birthplace = getBirthplaceById(record.birthplaceId);
  if (!birthplace) {
    return Response.json(
      { code: "INVALID_BIRTHPLACE", message: "Invalid birthplace ID." },
      { status: 400 },
    );
  }
  if (birthplace.status !== "open") {
    return Response.json(
      {
        code: "BIRTHPLACE_SEALED",
        message: "Selected birthplace is not yet open.",
      },
      { status: 400 },
    );
  }

  try {
    const result = await createHeroForAccount({
      accountId: authResult.auth.accountId,
      nickname: nameValidation.nickname,
      appearanceId: record.appearanceId,
      starterWeaponId: record.starterWeaponId,
      birthplaceId: birthplace.id,
    });

    if (!result.ok) {
      if (result.code === "HERO_CAP_REACHED") {
        return Response.json(
          {
            code: "HERO_CAP_REACHED",
            message: "Hero limit reached for this account.",
          },
          { status: 409 },
        );
      }
      if (result.code === "ACCOUNT_NOT_FOUND") {
        return Response.json(
          { code: "UNAUTHORIZED", message: "Account no longer exists." },
          { status: 401 },
        );
      }
      return Response.json(
        {
          code: "INVALID_STARTER_WEAPON",
          message: "Starter weapon template not available.",
        },
        { status: 400 },
      );
    }

    cacheHeroOwner(result.heroId, authResult.auth.accountId);
    const hero = await selectHero(result.heroId);

    return Response.json({ heroId: result.heroId, hero }, { status: 201 });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return Response.json(
        {
          code: "NICKNAME_NOT_UNIQUE",
          message: "Nickname is already taken.",
        },
        { status: 409 },
      );
    }
    console.error("Failed to create hero", error);
    return Response.json(
      { code: "HERO_CREATE_FAILED", message: "Hero creation failed." },
      { status: 500 },
    );
  }
};

export const deleteAccountHeroRoute = async (
  req:
    | BunRequest<"/heroes/:heroId">
    | BunRequest<"/user/deleteHero/:heroId">,
) => {
  if (req.method !== "DELETE") {
    return new Response(null, { status: 405, headers: { Allow: "DELETE" } });
  }

  const { heroId } = req.params;
  const authResult = await requireHeroOwnership(req, heroId);
  if (!authResult.ok) return authResult.response;

  try {
    const deleted = await deleteHeroOwnedByAccount(
      heroId,
      authResult.auth.accountId,
    );
    if (!deleted) {
      return Response.json(
        { code: "HERO_NOT_FOUND", message: "Hero not found." },
        { status: 404 },
      );
    }

    evictHeroOwnershipFromCache(heroId);
    disconnectHeroSocket(heroId, "Hero deleted");

    return Response.json(
      { message: "Hero deleted.", heroId: deleted.id },
      { status: 200 },
    );
  } catch (error) {
    console.error("DELETE_HERO_ERROR", error);
    return Response.json(
      { message: `ERROR: hero deletion failed for ${heroId}` },
      { status: 502 },
    );
  }
};

export const getPublicHeroRoute = async (
  req: BunRequest<"/heroes/:heroId/public">,
) => {
  if (req.method !== "GET") {
    return new Response(null, { status: 405, headers: { Allow: "GET" } });
  }

  const authResult = await requireAuth(req);
  if (!authResult.ok) return authResult.response;

  const { heroId } = req.params;
  try {
    const hero = await selectPublicHero(heroId);
    if (!hero) {
      return Response.json(
        { code: "HERO_NOT_FOUND", message: "Hero not found." },
        { status: 404 },
      );
    }
    return Response.json(hero, { status: 200 });
  } catch (error) {
    console.error("Failed to fetch public hero profile", { heroId }, error);
    return Response.json(
      { code: "HERO_LOAD_FAILED", message: "Could not load hero profile." },
      { status: 500 },
    );
  }
};
