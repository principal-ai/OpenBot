CREATE TABLE "sse_thread_runs" (
	"thread_id" text NOT NULL,
	"run_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"parent_run_id" text,
	"events" jsonb NOT NULL,
	"created_at_ms" bigint NOT NULL,
	CONSTRAINT "sse_thread_runs_thread_id_run_id_pk" PRIMARY KEY("thread_id","run_id")
);
--> statement-breakpoint
CREATE TABLE "sse_threads" (
	"thread_id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sse_thread_runs" ADD CONSTRAINT "sse_thread_runs_thread_id_sse_threads_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."sse_threads"("thread_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sse_thread_runs_thread_idx" ON "sse_thread_runs" USING btree ("thread_id","created_at_ms");--> statement-breakpoint
CREATE INDEX "sse_threads_updated_idx" ON "sse_threads" USING btree ("updated_at");