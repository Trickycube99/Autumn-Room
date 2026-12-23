CREATE TYPE "public"."movement_type" AS ENUM('OPENING', 'RECEIPT', 'RECIPE_CONSUMPTION', 'RECIPE_RESTORE', 'WASTAGE', 'SPOILAGE', 'EXPIRY_WRITE_OFF', 'RETURN', 'ADJUSTMENT', 'MODIFIER_CONSUMPTION', 'MODIFIER_RESTORE');--> statement-breakpoint
CREATE TABLE "ingredient_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"batch_code" text,
	"received_qty_base" numeric(14, 3) NOT NULL,
	"remaining_qty_base" numeric(14, 3) NOT NULL,
	"unit_cost_paise" bigint,
	"expiry_date" date,
	"goods_receipt_item_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ingredient_batches_received_qty_check" CHECK ("ingredient_batches"."received_qty_base" > 0),
	CONSTRAINT "ingredient_batches_remaining_qty_check" CHECK ("ingredient_batches"."remaining_qty_base" >= 0),
	CONSTRAINT "ingredient_batches_unit_cost_check" CHECK ("ingredient_batches"."unit_cost_paise" IS NULL OR "ingredient_batches"."unit_cost_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ingredient_stock" (
	"ingredient_id" uuid PRIMARY KEY NOT NULL,
	"on_hand_base" numeric(14, 3) DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ingredients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"name" text NOT NULL,
	"base_unit" text NOT NULL,
	"reorder_level_base" numeric(14, 3) DEFAULT '0' NOT NULL,
	"preferred_supplier_id" uuid,
	"default_unit_cost_paise" bigint,
	"is_perishable" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ingredients_business_sku_unique" UNIQUE("business_id","sku"),
	CONSTRAINT "ingredients_base_unit_check" CHECK ("ingredients"."base_unit" IN ('g','ml','pcs')),
	CONSTRAINT "ingredients_reorder_level_check" CHECK ("ingredients"."reorder_level_base" >= 0),
	CONSTRAINT "ingredients_default_unit_cost_check" CHECK ("ingredients"."default_unit_cost_paise" IS NULL OR "ingredients"."default_unit_cost_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "recipe_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recipe_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"quantity" numeric(12, 3) NOT NULL,
	"unit" text NOT NULL,
	"waste_factor_pct" numeric(5, 2) DEFAULT '0' NOT NULL,
	CONSTRAINT "recipe_items_quantity_check" CHECK ("recipe_items"."quantity" > 0),
	CONSTRAINT "recipe_items_waste_factor_pct_check" CHECK ("recipe_items"."waste_factor_pct" >= 0)
);
--> statement-breakpoint
CREATE TABLE "recipes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"effective_to" timestamp with time zone,
	"yield_quantity" numeric(12, 3) DEFAULT '1' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recipes_product_version_unique" UNIQUE("product_id","version"),
	CONSTRAINT "recipes_yield_quantity_check" CHECK ("recipes"."yield_quantity" > 0),
	CONSTRAINT "recipes_effective_range_check" CHECK ("recipes"."effective_to" IS NULL OR "recipes"."effective_to" >= "recipes"."effective_from")
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stock_movements_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"batch_id" uuid,
	"movement_type" "movement_type" NOT NULL,
	"quantity_delta_base" numeric(14, 3) NOT NULL,
	"unit_cost_paise" bigint,
	"reference_type" text,
	"reference_id" text,
	"reason" text,
	"created_by" uuid NOT NULL,
	"override_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_nonzero_delta_check" CHECK ("stock_movements"."quantity_delta_base" <> 0),
	CONSTRAINT "stock_movements_unit_cost_check" CHECK ("stock_movements"."unit_cost_paise" IS NULL OR "stock_movements"."unit_cost_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "unit_conversions" (
	"unit_from" text NOT NULL,
	"unit_to" text NOT NULL,
	"factor" numeric(14, 6) NOT NULL,
	CONSTRAINT "unit_conversions_pkey" PRIMARY KEY("unit_from","unit_to"),
	CONSTRAINT "unit_conversions_factor_check" CHECK ("unit_conversions"."factor" > 0)
);
--> statement-breakpoint
ALTER TABLE "ingredient_batches" ADD CONSTRAINT "ingredient_batches_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredient_stock" ADD CONSTRAINT "ingredient_stock_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_items" ADD CONSTRAINT "recipe_items_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_items" ADD CONSTRAINT "recipe_items_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_batch_id_ingredient_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."ingredient_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_override_by_users_id_fk" FOREIGN KEY ("override_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingredient_batches_fifo_idx" ON "ingredient_batches" USING btree ("ingredient_id","expiry_date","created_at");--> statement-breakpoint
CREATE INDEX "recipe_items_recipe_idx" ON "recipe_items" USING btree ("recipe_id");--> statement-breakpoint
CREATE UNIQUE INDEX "recipes_active_per_product_unique" ON "recipes" USING btree ("product_id") WHERE "recipes"."effective_to" IS NULL;--> statement-breakpoint
CREATE INDEX "stock_movements_ingredient_idx" ON "stock_movements" USING btree ("ingredient_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_movements_ref_idx" ON "stock_movements" USING btree ("reference_type","reference_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movements_consumption_once" ON "stock_movements" USING btree ("reference_type","reference_id","ingredient_id","movement_type") WHERE "stock_movements"."movement_type" = 'RECIPE_CONSUMPTION';--> statement-breakpoint
ALTER TABLE "modifiers" ADD CONSTRAINT "modifiers_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE no action ON UPDATE no action;