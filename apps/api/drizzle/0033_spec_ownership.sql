CREATE TYPE "public"."ownership_reason" AS ENUM('manager_removed', 'consent_withdrawn');--> statement-breakpoint
CREATE TYPE "public"."ownership_status" AS ENUM('open', 'approved', 'cancelled');--> statement-breakpoint
CREATE TABLE "ownership_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_id" uuid NOT NULL,
	"candidate_user_id" text,
	"reason" "ownership_reason" NOT NULL,
	"status" "ownership_status" DEFAULT 'open' NOT NULL,
	"payment_submission_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "ownership_request_payment_submission_id_unique" UNIQUE("payment_submission_id"),
	CONSTRAINT "ownership_request_decided" CHECK (("ownership_request"."status" = 'open') = ("ownership_request"."decided_at" is null))
);
--> statement-breakpoint
ALTER TABLE "ownership_request" ADD CONSTRAINT "ownership_request_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ownership_request" ADD CONSTRAINT "ownership_request_candidate_user_id_auth_user_id_fk" FOREIGN KEY ("candidate_user_id") REFERENCES "public"."auth_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ownership_request" ADD CONSTRAINT "ownership_request_payment_submission_id_payment_submission_id_fk" FOREIGN KEY ("payment_submission_id") REFERENCES "public"."payment_submission"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ownership_request_one_open_idx" ON "ownership_request" USING btree ("profile_id") WHERE "ownership_request"."status" = 'open';