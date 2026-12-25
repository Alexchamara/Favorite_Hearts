ALTER TABLE "product_price" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "product_price" CASCADE;--> statement-breakpoint
ALTER TABLE "plan" DROP CONSTRAINT "plan_term_positive";--> statement-breakpoint
ALTER TABLE "plan" ALTER COLUMN "term_days" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "plan" DROP COLUMN "term_months";