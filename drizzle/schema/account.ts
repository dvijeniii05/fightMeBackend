import { relations } from "drizzle-orm";
import {
  index,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { heroSxma } from "./hero";

export type AuthProvider = "apple" | "google";

export const accountSxma = pgTable("account", {
  id: varchar("id").primaryKey().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at").defaultNow().notNull(),
});

export const accountIdentitySxma = pgTable(
  "account_identity",
  {
    id: serial("id").primaryKey(),
    accountId: varchar("account_id")
      .notNull()
      .references(() => accountSxma.id, { onDelete: "cascade" }),
    provider: varchar("provider").$type<AuthProvider>().notNull(),
    subject: varchar("subject").notNull(),
    email: varchar("email"),
    appleRefreshToken: text("apple_refresh_token"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("account_identity_provider_subject_idx").on(
      table.provider,
      table.subject,
    ),
    index("account_identity_account_id_idx").on(table.accountId),
  ],
);

export const sessionSxma = pgTable(
  "session",
  {
    id: varchar("id").primaryKey().notNull(),
    accountId: varchar("account_id")
      .notNull()
      .references(() => accountSxma.id, { onDelete: "cascade" }),
    tokenHash: varchar("token_hash").unique().notNull(),
    installId: varchar("install_id"),
    platform: varchar("platform"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    lastUsedAt: timestamp("last_used_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  table => [index("session_account_id_idx").on(table.accountId)],
);

export const accountRelations = relations(accountSxma, ({ many }) => ({
  identities: many(accountIdentitySxma),
  sessions: many(sessionSxma),
  heroes: many(heroSxma),
}));

export const accountIdentityRelations = relations(
  accountIdentitySxma,
  ({ one }) => ({
    account: one(accountSxma, {
      fields: [accountIdentitySxma.accountId],
      references: [accountSxma.id],
    }),
  }),
);

export const sessionRelations = relations(sessionSxma, ({ one }) => ({
  account: one(accountSxma, {
    fields: [sessionSxma.accountId],
    references: [accountSxma.id],
  }),
}));

export type SelectAccount = typeof accountSxma.$inferSelect;
export type InsertAccount = typeof accountSxma.$inferInsert;
export type SelectAccountIdentity = typeof accountIdentitySxma.$inferSelect;
export type InsertAccountIdentity = typeof accountIdentitySxma.$inferInsert;
export type SelectSession = typeof sessionSxma.$inferSelect;
export type InsertSession = typeof sessionSxma.$inferInsert;
