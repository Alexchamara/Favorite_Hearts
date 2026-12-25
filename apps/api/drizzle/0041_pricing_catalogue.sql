CREATE TABLE "product_price_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product" "payment_product" NOT NULL,
	"currency" "currency" NOT NULL,
	"amount_minor" integer NOT NULL,
	"duration_hours" smallint,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_to" timestamp with time zone,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_price_version_not_plan" CHECK ("product_price_version"."product" <> 'plan'),
	CONSTRAINT "product_price_version_amount" CHECK ("product_price_version"."amount_minor" > 0),
	CONSTRAINT "product_price_version_duration" CHECK (("product_price_version"."product" = 'boost') = ("product_price_version"."duration_hours" is not null and "product_price_version"."duration_hours" between 1 and 720)),
	CONSTRAINT "product_price_version_dates" CHECK ("product_price_version"."effective_to" is null or "product_price_version"."effective_to" > "product_price_version"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "entitlement_event" ADD COLUMN "shortlist_limit" smallint;--> statement-breakpoint
ALTER TABLE "entitlement_event" ADD COLUMN "included_boosts" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_submission" ADD COLUMN "product_price_version_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_submission" ADD COLUMN "term_days" smallint;--> statement-breakpoint
ALTER TABLE "payment_submission" ADD COLUMN "shortlist_limit" smallint;--> statement-breakpoint
ALTER TABLE "payment_submission" ADD COLUMN "included_boosts" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "plan" ADD COLUMN "term_days" smallint;--> statement-breakpoint
ALTER TABLE "plan" ADD COLUMN "shortlist_limit" smallint;--> statement-breakpoint
ALTER TABLE "plan" ADD COLUMN "included_boosts" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "product_price_version" ADD CONSTRAINT "product_price_version_created_by_user_id_auth_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."auth_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "product_price_version_current_idx" ON "product_price_version" USING btree ("product","currency") WHERE "product_price_version"."effective_to" is null;--> statement-breakpoint
ALTER TABLE "payment_submission" ADD CONSTRAINT "payment_submission_product_price_version_id_product_price_version_id_fk" FOREIGN KEY ("product_price_version_id") REFERENCES "public"."product_price_version"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_submission" ADD CONSTRAINT "payment_submission_one_price" CHECK ("payment_submission"."price_version_id" is null or "payment_submission"."product_price_version_id" is null);--> statement-breakpoint
ALTER TABLE "plan" ADD CONSTRAINT "plan_term_days_range" CHECK ("plan"."term_days" between 1 and 730);--> statement-breakpoint
ALTER TABLE "plan" ADD CONSTRAINT "plan_shortlist_limit_range" CHECK ("plan"."shortlist_limit" between 1 and 1000);--> statement-breakpoint
ALTER TABLE "plan" ADD CONSTRAINT "plan_included_boosts_range" CHECK ("plan"."included_boosts" between 0 and 20);