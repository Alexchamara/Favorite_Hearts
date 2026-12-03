CREATE TYPE "public"."payment_product" AS ENUM('plan', 'boost', 'ownership');--> statement-breakpoint
CREATE TYPE "public"."promotion_kind" AS ENUM('boost', 'featured');--> statement-breakpoint
CREATE TABLE "product_price" (
	"product" "payment_product" NOT NULL,
	"currency" "currency" NOT NULL,
	"amount_minor" integer NOT NULL,
	"duration_hours" smallint,
	"updated_by_user_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_price_not_plan" CHECK ("product_price"."product" <> 'plan'),
	CONSTRAINT "product_price_amount" CHECK ("product_price"."amount_minor" > 0),
	CONSTRAINT "product_price_duration" CHECK (("product_price"."product" = 'boost') = ("product_price"."duration_hours" is not null and "product_price"."duration_hours" between 1 and 720))
);
--> statement-breakpoint
CREATE TABLE "profile_promotion" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_id" uuid NOT NULL,
	"kind" "promotion_kind" NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"payment_submission_id" uuid,
	"created_by_user_id" text,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_promotion_payment_submission_id_unique" UNIQUE("payment_submission_id"),
	CONSTRAINT "profile_promotion_period" CHECK ("profile_promotion"."ends_at" > "profile_promotion"."starts_at"),
	CONSTRAINT "profile_promotion_paid" CHECK (("profile_promotion"."kind" = 'boost') = ("profile_promotion"."payment_submission_id" is not null))
);
--> statement-breakpoint
DROP INDEX "payment_submission_one_open_idx";--> statement-breakpoint
ALTER TABLE "payment_submission" ALTER COLUMN "price_version_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_submission" ALTER COLUMN "plan_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_submission" ADD COLUMN "product" "payment_product" DEFAULT 'plan' NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_submission" ADD COLUMN "duration_hours" smallint;--> statement-breakpoint
ALTER TABLE "product_price" ADD CONSTRAINT "product_price_updated_by_user_id_auth_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."auth_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_promotion" ADD CONSTRAINT "profile_promotion_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_promotion" ADD CONSTRAINT "profile_promotion_payment_submission_id_payment_submission_id_fk" FOREIGN KEY ("payment_submission_id") REFERENCES "public"."payment_submission"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_promotion" ADD CONSTRAINT "profile_promotion_created_by_user_id_auth_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."auth_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "product_price_pk" ON "product_price" USING btree ("product","currency");--> statement-breakpoint
CREATE INDEX "profile_promotion_live_idx" ON "profile_promotion" USING btree ("kind","ends_at");--> statement-breakpoint
CREATE INDEX "profile_promotion_profile_idx" ON "profile_promotion" USING btree ("profile_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_submission_one_open_idx" ON "payment_submission" USING btree ("profile_id","product") WHERE "payment_submission"."status" in ('awaiting_proof', 'pending_review', 'held');--> statement-breakpoint
ALTER TABLE "payment_submission" ADD CONSTRAINT "payment_submission_product_fields" CHECK (("payment_submission"."product" = 'plan') = ("payment_submission"."plan_id" is not null and "payment_submission"."price_version_id" is not null)
          and ("payment_submission"."product" = 'boost') = ("payment_submission"."duration_hours" is not null));