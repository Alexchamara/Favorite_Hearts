CREATE TABLE "audit_anchor" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ok" boolean NOT NULL,
	"head_hash" text,
	"rows" integer NOT NULL,
	"result" jsonb NOT NULL,
	"checked_by_user_id" text
);
--> statement-breakpoint
CREATE INDEX "audit_event_seq_idx" ON "audit_event" USING btree ("seq");--> statement-breakpoint
-- Server only (jobs/audit-chain.ts and the owner's check): no grant to fh_app.
ALTER TABLE "audit_anchor" ENABLE ROW LEVEL SECURITY;
