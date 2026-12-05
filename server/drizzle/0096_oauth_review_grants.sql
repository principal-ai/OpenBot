ALTER TABLE "oauth_grants" ADD COLUMN "review_key" text;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD COLUMN "review_day" text;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD COLUMN "review_count" integer DEFAULT 0 NOT NULL;