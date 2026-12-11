export const GUEST_HERO_CAP = 1;
export const BOUND_HERO_CAP = 3;

// Existing Beginner's weapon templates in item_template:
// 54 = Beginner's sword, 55 = Beginner's axe, 56 = Beginner's dagger, 57 = Beginner's mace
export const STARTER_WEAPON_TEMPLATE_IDS = [54, 55, 56, 57] as const;
export const STARTER_WEAPON_EQUIP_SLOT = 1;

export type StarterWeaponTemplateId =
  (typeof STARTER_WEAPON_TEMPLATE_IDS)[number];

export const isStarterWeaponTemplateId = (
  value: unknown,
): value is StarterWeaponTemplateId =>
  typeof value === "number" &&
  (STARTER_WEAPON_TEMPLATE_IDS as readonly number[]).includes(value);

export const HERO_APPEARANCE_IDS = [1, 2, 3, 4, 5, 6] as const;

export type BirthplaceStatus = "open" | "sealed";

export type BirthplaceOption = {
  id: string;
  status: BirthplaceStatus;
};

export const BIRTHPLACES: readonly BirthplaceOption[] = [
  { id: "red_moon_castle", status: "open" },
  { id: "frostveil_hold", status: "sealed" },
  { id: "phantom_marsh", status: "sealed" },
] as const;

export const getBirthplaceById = (
  id: unknown,
): BirthplaceOption | undefined => {
  if (typeof id !== "string") return undefined;
  return BIRTHPLACES.find(b => b.id === id);
};

export const HERO_NAME_RULES = {
  minLength: 3,
  maxLength: 20,
  pattern: "^[A-Za-z0-9](?:[A-Za-z0-9 _'-]*[A-Za-z0-9])?$",
  description:
    "3-20 characters. Letters, numbers, spaces, hyphens, apostrophes, and underscores. Must start and end with a letter or number.",
} as const;

const HERO_NAME_REGEX = new RegExp(HERO_NAME_RULES.pattern);

export const normalizeHeroName = (raw: string): string =>
  raw.trim().replace(/\s+/g, " ");

export const validateHeroName = (
  raw: unknown,
): { ok: true; nickname: string } | { ok: false; message: string } => {
  if (typeof raw !== "string") {
    return { ok: false, message: "Hero name is required." };
  }
  const nickname = normalizeHeroName(raw);
  if (
    nickname.length < HERO_NAME_RULES.minLength ||
    nickname.length > HERO_NAME_RULES.maxLength
  ) {
    return {
      ok: false,
      message: `Hero name must be ${HERO_NAME_RULES.minLength} to ${HERO_NAME_RULES.maxLength} characters.`,
    };
  }
  if (!HERO_NAME_REGEX.test(nickname)) {
    return {
      ok: false,
      message:
        "Hero name can only contain letters, numbers, single spaces, hyphens, apostrophes, and underscores.",
    };
  }
  return { ok: true, nickname };
};
