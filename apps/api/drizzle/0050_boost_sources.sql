CREATE TYPE "public"."boost_source" AS ENUM('paid', 'included');--> statement-breakpoint
CREATE TYPE "public"."promotion_end_reason" AS ENUM('owner', 'refund', 'engaged_or_married', 'violation', 'plan_ended');--> statement-breakpoint
ALTER TABLE "profile_promotion" DROP CONSTRAINT "profile_promotion_paid";--> statement-breakpoint
ALTER TABLE "entitlement_event" ADD COLUMN "moved_from_id" uuid;--> statement-breakpoint
ALTER TABLE "profile_promotion" ADD COLUMN "source" "boost_source";--> statement-breakpoint
ALTER TABLE "profile_promotion" ADD COLUMN "entitlement_event_id" uuid;--> statement-breakpoint
ALTER TABLE "profile_promotion" ADD COLUMN "end_reason" "promotion_end_reason";--> statement-breakpoint
ALTER TABLE "entitlement_event" ADD CONSTRAINT "entitlement_event_moved_from_id_entitlement_event_id_fk" FOREIGN KEY ("moved_from_id") REFERENCES "public"."entitlement_event"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_promotion" ADD CONSTRAINT "profile_promotion_entitlement_event_id_entitlement_event_id_fk" FOREIGN KEY ("entitlement_event_id") REFERENCES "public"."entitlement_event"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- Every Boost until now was paid for.
UPDATE "profile_promotion" SET "source" = 'paid' WHERE "kind" = 'boost';--> statement-breakpoint
ALTER TABLE "profile_promotion" ADD CONSTRAINT "profile_promotion_source" CHECK (("profile_promotion"."kind" = 'boost') = ("profile_promotion"."source" is not null)
          and ("profile_promotion"."source" is not distinct from 'paid') = ("profile_promotion"."payment_submission_id" is not null)
          and ("profile_promotion"."source" is not distinct from 'included') = ("profile_promotion"."entitlement_event_id" is not null));--> statement-breakpoint
ALTER TABLE "profile_promotion" ADD CONSTRAINT "profile_promotion_end_reason" CHECK ("profile_promotion"."end_reason" is null or "profile_promotion"."ended_at" is not null);