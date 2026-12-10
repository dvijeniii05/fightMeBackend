import { relations } from "drizzle-orm";
import {
  pgTable,
  serial,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { heroSxma } from "./hero";

export type FriendshipStatus = "pending" | "accepted";

export const friendshipSxma = pgTable(
  "friendship",
  {
    id: serial("id").primaryKey(),
    requesterId: varchar("requester_id")
      .notNull()
      .references(() => heroSxma.id, { onDelete: "cascade" }),
    addresseeId: varchar("addressee_id")
      .notNull()
      .references(() => heroSxma.id, { onDelete: "cascade" }),
    status: varchar("status")
      .$type<FriendshipStatus>()
      .default("pending")
      .notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("friendship_pair_unique_idx").on(
      table.requesterId,
      table.addresseeId,
    ),
  ],
);

export const friendshipRelations = relations(friendshipSxma, ({ one }) => ({
  requester: one(heroSxma, {
    fields: [friendshipSxma.requesterId],
    references: [heroSxma.id],
    relationName: "friendshipRequester",
  }),
  addressee: one(heroSxma, {
    fields: [friendshipSxma.addresseeId],
    references: [heroSxma.id],
    relationName: "friendshipAddressee",
  }),
}));

export type SelectFriendship = typeof friendshipSxma.$inferSelect;
export type InsertFriendship = typeof friendshipSxma.$inferInsert;
