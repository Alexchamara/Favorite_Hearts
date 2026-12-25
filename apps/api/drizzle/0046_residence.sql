CREATE TYPE "public"."residence_status" AS ENUM('declared', 'confirmed', 'change_requested');--> statement-breakpoint
ALTER TABLE "payment_channel_setting" ADD COLUMN "account_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_channel_setting" ADD COLUMN "account_confirmed_by_user_id" text;--> statement-breakpoint
ALTER TABLE "payment_channel_setting" ADD COLUMN "account_confirmed_note" text;--> statement-breakpoint
ALTER TABLE "member_account" ADD COLUMN "residence_status" "residence_status";--> statement-breakpoint
ALTER TABLE "member_account" ADD COLUMN "residence_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member_account" ADD COLUMN "residence_confirmed_by_user_id" text;--> statement-breakpoint
ALTER TABLE "member_account" ADD COLUMN "residence_note" text;--> statement-breakpoint
ALTER TABLE "member_account" ADD COLUMN "residence_requested_country" varchar(2);--> statement-breakpoint
ALTER TABLE "member_account" ADD COLUMN "residence_request_reason" text;--> statement-breakpoint
ALTER TABLE "member_account" ADD COLUMN "residence_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member_account" ADD COLUMN "residence_decline_reason" text;--> statement-breakpoint
ALTER TABLE "payment_channel_setting" ADD CONSTRAINT "payment_channel_setting_account_confirmed_by_user_id_auth_user_id_fk" FOREIGN KEY ("account_confirmed_by_user_id") REFERENCES "public"."auth_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_account" ADD CONSTRAINT "member_account_residence_confirmed_by_user_id_auth_user_id_fk" FOREIGN KEY ("residence_confirmed_by_user_id") REFERENCES "public"."auth_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- PayPal goes off until the owner has confirmed the account (pricing v1.1); nobody has yet.
UPDATE "payment_channel_setting" SET "enabled" = false WHERE "channel" = 'paypal';--> statement-breakpoint
-- A country given at an earlier checkout counts as declared; the owner confirms it at the next payment review.
UPDATE "member_account" SET "residence_status" = 'declared' WHERE "residence_country" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_channel_setting" ADD CONSTRAINT "payment_channel_setting_paypal" CHECK (not "payment_channel_setting"."enabled" or "payment_channel_setting"."channel" <> 'paypal' or "payment_channel_setting"."account_confirmed_at" is not null);--> statement-breakpoint
ALTER TABLE "member_account" ADD CONSTRAINT "member_account_residence_status" CHECK (("member_account"."residence_country" is null) = ("member_account"."residence_status" is null));--> statement-breakpoint
ALTER TABLE "member_account" ADD CONSTRAINT "member_account_residence_confirmed" CHECK ("member_account"."residence_status" <> 'confirmed' or "member_account"."residence_confirmed_at" is not null);--> statement-breakpoint
ALTER TABLE "member_account" ADD CONSTRAINT "member_account_residence_requested_iso" CHECK ("member_account"."residence_requested_country" ~ '^[A-Z]{2}$');--> statement-breakpoint
ALTER TABLE "member_account" ADD CONSTRAINT "member_account_residence_request" CHECK (("member_account"."residence_status" is not distinct from 'change_requested') = ("member_account"."residence_requested_country" is not null)
          and ("member_account"."residence_requested_country" is null) = ("member_account"."residence_requested_at" is null));