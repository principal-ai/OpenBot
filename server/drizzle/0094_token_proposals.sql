CREATE TABLE "token_proposals" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token_id" text NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "can_propose" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "token_proposals" ADD CONSTRAINT "token_proposals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "token_proposals_user_idx" ON "token_proposals" USING btree ("user_id","status","created_at");--> statement-breakpoint
CREATE INDEX "token_proposals_token_idx" ON "token_proposals" USING btree ("token_id","created_at");