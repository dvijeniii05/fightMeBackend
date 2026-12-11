CREATE TABLE "account_identity" (
	"id" serial PRIMARY KEY NOT NULL,
	"account_id" varchar NOT NULL,
	"provider" varchar NOT NULL,
	"subject" varchar NOT NULL,
	"email" varchar,
	"apple_refresh_token" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account" (
	"id" varchar PRIMARY KEY NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" varchar PRIMARY KEY NOT NULL,
	"account_id" varchar NOT NULL,
	"token_hash" varchar NOT NULL,
	"install_id" varchar,
	"platform" varchar,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"last_used_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL,
	CONSTRAINT "session_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
DROP INDEX "nickname_unique_idx";--> statement-breakpoint
ALTER TABLE "hero" ADD COLUMN "account_id" varchar;--> statement-breakpoint
ALTER TABLE "account_identity" ADD CONSTRAINT "account_identity_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_identity_provider_subject_idx" ON "account_identity" USING btree ("provider","subject");--> statement-breakpoint
CREATE INDEX "account_identity_account_id_idx" ON "account_identity" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "session_account_id_idx" ON "session" USING btree ("account_id");--> statement-breakpoint
ALTER TABLE "hero" ADD CONSTRAINT "hero_account_id_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hero_account_id_idx" ON "hero" USING btree ("account_id");--> statement-breakpoint
DELETE FROM "fight_room";--> statement-breakpoint
DELETE FROM "hero" WHERE "type" = 'hero';--> statement-breakpoint
CREATE UNIQUE INDEX "nickname_unique_idx" ON "hero" USING btree (lower("nickname")) WHERE "hero"."is_dupe" = false;--> statement-breakpoint
ALTER TABLE "hero" DROP COLUMN "beta_access_source";