ALTER TABLE "member_account" ADD COLUMN "suspended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member_account" ADD COLUMN "suspension_reason" text;--> statement-breakpoint
ALTER TABLE "photo" ADD COLUMN "staff_hidden_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "suspended_from" "profile_status";--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "suspended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "suspension_reason" text;--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "suspended_with_account" boolean DEFAULT false NOT NULL;