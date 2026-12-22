CREATE TABLE "business_settings" (
	"business_id" uuid PRIMARY KEY NOT NULL,
	"default_source" text DEFAULT 'WALK_IN' NOT NULL,
	"kds_sound_enabled" boolean DEFAULT false NOT NULL,
	"stock_deduction_point" text DEFAULT 'ACCEPTED' NOT NULL,
	"negative_stock_policy" text DEFAULT 'WARN_OVERRIDE' NOT NULL,
	"manager_refund_limit_paise" bigint DEFAULT 50000 NOT NULL,
	"max_discount_percent" numeric(5, 2) DEFAULT '10.00' NOT NULL,
	"customer_notice_text" text,
	"customer_retention_months" integer DEFAULT 24 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_settings_stock_deduction_point_check" CHECK ("business_settings"."stock_deduction_point" IN ('ACCEPTED','PREPARING')),
	CONSTRAINT "business_settings_negative_stock_policy_check" CHECK ("business_settings"."negative_stock_policy" IN ('WARN_OVERRIDE','BLOCK')),
	CONSTRAINT "business_settings_manager_refund_limit_check" CHECK ("business_settings"."manager_refund_limit_paise" >= 0),
	CONSTRAINT "business_settings_max_discount_percent_check" CHECK ("business_settings"."max_discount_percent" >= 0 AND "business_settings"."max_discount_percent" <= 100),
	CONSTRAINT "business_settings_customer_retention_months_check" CHECK ("business_settings"."customer_retention_months" > 0)
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invoice_sequences" (
	"business_id" uuid NOT NULL,
	"financial_year" text NOT NULL,
	"last_number" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "invoice_sequences_pkey" PRIMARY KEY("business_id","financial_year")
);
--> statement-breakpoint
CREATE TABLE "operating_hours" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"weekday" smallint NOT NULL,
	"opens_at" time NOT NULL,
	"closes_at" time NOT NULL,
	CONSTRAINT "operating_hours_business_weekday_opens_unique" UNIQUE("business_id","weekday","opens_at"),
	CONSTRAINT "operating_hours_weekday_check" CHECK ("operating_hours"."weekday" BETWEEN 0 AND 6),
	CONSTRAINT "operating_hours_closes_after_opens_check" CHECK ("operating_hours"."closes_at" > "operating_hours"."opens_at")
);
--> statement-breakpoint
CREATE TABLE "order_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"category_id" uuid,
	"target_minutes" integer NOT NULL,
	CONSTRAINT "order_targets_business_category_unique" UNIQUE("business_id","category_id"),
	CONSTRAINT "order_targets_target_minutes_check" CHECK ("order_targets"."target_minutes" > 0)
);
--> statement-breakpoint
CREATE TABLE "tax_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "tax_categories_business_code_unique" UNIQUE("business_id","code")
);
--> statement-breakpoint
CREATE TABLE "tax_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tax_category_id" uuid NOT NULL,
	"component" text NOT NULL,
	"rate_bps" integer NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	CONSTRAINT "tax_rates_rate_bps_check" CHECK ("tax_rates"."rate_bps" >= 0),
	CONSTRAINT "tax_rates_effective_range_check" CHECK ("tax_rates"."effective_to" IS NULL OR "tax_rates"."effective_to" > "tax_rates"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "business_settings" ADD CONSTRAINT "business_settings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_sequences" ADD CONSTRAINT "invoice_sequences_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operating_hours" ADD CONSTRAINT "operating_hours_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_targets" ADD CONSTRAINT "order_targets_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_targets" ADD CONSTRAINT "order_targets_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_categories" ADD CONSTRAINT "tax_categories_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_rates" ADD CONSTRAINT "tax_rates_tax_category_id_tax_categories_id_fk" FOREIGN KEY ("tax_category_id") REFERENCES "public"."tax_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "order_targets_business_default_unique" ON "order_targets" USING btree ("business_id") WHERE "order_targets"."category_id" IS NULL;