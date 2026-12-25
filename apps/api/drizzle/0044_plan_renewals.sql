ALTER TYPE "public"."entitlement_kind" ADD VALUE 'renewal';--> statement-breakpoint
ALTER TABLE "entitlement_event" DROP CONSTRAINT "entitlement_event_grant_period";--> statement-breakpoint
DROP INDEX "entitlement_event_one_grant_per_payment_idx";--> statement-breakpoint
ALTER TABLE "entitlement_event" ADD COLUMN "moved" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_submission" ADD COLUMN "lost_value_ack" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "entitlement_event_one_grant_per_payment_idx" ON "entitlement_event" USING btree ("payment_submission_id") WHERE "entitlement_event"."starts_at" is not null and not "entitlement_event"."moved";--> statement-breakpoint
ALTER TABLE "entitlement_event" ADD CONSTRAINT "entitlement_event_grant_period" CHECK ("entitlement_event"."kind" in ('forfeit', 'refund', 'revoke') or ("entitlement_event"."plan_id" is not null and "entitlement_event"."starts_at" is not null and "entitlement_event"."ends_at" > "entitlement_event"."starts_at"));