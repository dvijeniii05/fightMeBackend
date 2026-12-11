import { relations, sql } from "drizzle-orm";
import {
  index,
  integer,
  pgTable,
  serial,
  smallint,
  text,
  uniqueIndex,
  varchar,
  boolean,
  jsonb,
} from "drizzle-orm/pg-core";
import { accountSxma } from "./account";
import { fightRoomSxma } from "./fightRoom";
import { itemInstanceSxma } from "./item";
import type { SkillId } from "../../types/fableProtocol";

export const heroSxma = pgTable(
  "hero",
  {
    id: varchar("id").primaryKey().unique().notNull(),
    accountId: varchar("account_id").references(() => accountSxma.id, {
      onDelete: "cascade",
    }),
    nickname: varchar("nickname").notNull(),
    avatar: smallint("avatar"),
    sprite: smallint("sprite"),
    location: text("location"), // upd to match current location
    born: text("born"),
    lvl: smallint("lvl").default(1).notNull(),
    clan: varchar("clan").default(""), // ref to Clan Sxma
    type: varchar("type").default("hero"), // hero or bot
    exp: integer("exp").default(0).notNull(),
    statsPoints: smallint("available_points").default(0).notNull(), //linked to lvl up
    isDupe: boolean("is_dupe").default(false).notNull(), // to mark if hero is a copied bot
    souls: integer("souls").default(0).notNull(), //main currency
    //resource for enhancing/forging items
    // shards split into A, B, C types and so on to differentiate rarity
    shardsA: integer("shards_a").default(0).notNull(),
    shardsB: integer("shards_b").default(0).notNull(),
    shardsC: integer("shards_c").default(0).notNull(),
    skillLoadout: jsonb("skill_loadout")
      .$type<SkillId[]>()
      .default(["precise"])
      .notNull(),
    criticalStrikes: integer("critical_strikes").default(0).notNull(),
  },
  table => [
    index("hero_account_id_idx").on(table.accountId),
    uniqueIndex("nickname_unique_idx")
      .on(sql`lower(${table.nickname})`)
      .where(sql`${table.isDupe} = false`),
  ],
);

export const statsSxma = pgTable("stats", {
  id: serial("id").primaryKey(),
  ownerId: varchar("owner_id")
    .notNull()
    .references(() => heroSxma.id, { onDelete: "cascade" })
    .unique(),
  strength: smallint("strength").default(5).notNull(),
  mastery: smallint("mastery").default(5).notNull(),
  agility: smallint("agility").default(5).notNull(),
  health: smallint("health").default(5).notNull(),
  knowledge: smallint("knowledge").default(5).notNull(),
  currentHp: smallint("current_hp"),
});

export const heroRelations = relations(heroSxma, ({ one, many }) => ({
  account: one(accountSxma, {
    fields: [heroSxma.accountId],
    references: [accountSxma.id],
  }),
  stats: one(statsSxma, {
    fields: [heroSxma.id],
    references: [statsSxma.ownerId], // Match hero.id → stats.heroId
  }),
  fightRoomPlayerOne: one(fightRoomSxma, {
    fields: [heroSxma.id],
    references: [fightRoomSxma.playerOne],
  }),
  fightRoomPlayerTwo: one(fightRoomSxma, {
    fields: [heroSxma.id],
    references: [fightRoomSxma.playerTwo],
  }),
  items: many(itemInstanceSxma),
}));

export const statsRelations = relations(statsSxma, ({ one }) => ({
  owner: one(heroSxma, {
    fields: [statsSxma.ownerId],
    references: [heroSxma.id],
  }),
}));

export type SelectHero = typeof heroSxma.$inferSelect;
export type InsertHero = typeof heroSxma.$inferInsert;
