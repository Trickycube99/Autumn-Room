CREATE TYPE "public"."fulfilment_type" AS ENUM('PICKUP', 'DELIVERY');--> statement-breakpoint
CREATE TYPE "public"."order_channel" AS ENUM('PHONE', 'WHATSAPP', 'WALK_IN', 'ZOMATO', 'SWIGGY', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('NEW', 'ACCEPTED', 'PREPARING', 'READY', 'DISPATCHED', 'COMPLETED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."payment_state" AS ENUM('UNPAID', 'PARTIAL', 'PAID');--> statement-breakpoint
CREATE TABLE "aggregator_orders" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"channel" "order_channel" NOT NULL,
	"aggregator_order_ref" text NOT NULL,
	"aggregator_reported_total_paise" bigint,
	"commission_paise" bigint,
	"commission_bps" integer,
	"settlement_status" text DEFAULT 'PENDING' NOT NULL,
	"settlement_id" uuid,
	"created_by_manual" boolean DEFAULT true NOT NULL,
	CONSTRAINT "aggregator_orders_channel_ref_unique" UNIQUE("channel","aggregator_order_ref"),
	CONSTRAINT "aggregator_orders_channel_check" CHECK ("aggregator_orders"."channel" IN ('ZOMATO','SWIGGY')),
	CONSTRAINT "aggregator_orders_reported_total_check" CHECK ("aggregator_orders"."aggregator_reported_total_paise" IS NULL OR "aggregator_orders"."aggregator_reported_total_paise" >= 0),
	CONSTRAINT "aggregator_orders_commission_paise_check" CHECK ("aggregator_orders"."commission_paise" IS NULL OR "aggregator_orders"."commission_paise" >= 0),
	CONSTRAINT "aggregator_orders_commission_bps_check" CHECK ("aggregator_orders"."commission_bps" IS NULL OR "aggregator_orders"."commission_bps" >= 0),
	CONSTRAINT "aggregator_orders_settlement_status_check" CHECK ("aggregator_orders"."settlement_status" IN ('PENDING','SETTLED','DISPUTED'))
);
--> statement-breakpoint
CREATE TABLE "order_item_modifiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_item_id" uuid NOT NULL,
	"modifier_id" uuid,
	"name_snapshot" text NOT NULL,
	"kind" text NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"price_delta_snapshot_paise" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "order_item_modifiers_kind_check" CHECK ("order_item_modifiers"."kind" IN ('ADD_ON','REMOVE','PREP_NOTE')),
	CONSTRAINT "order_item_modifiers_quantity_check" CHECK ("order_item_modifiers"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"product_id" uuid,
	"product_name_snapshot" text NOT NULL,
	"sku_snapshot" text,
	"variant_id" uuid,
	"variant_name_snapshot" text,
	"quantity" integer NOT NULL,
	"unit_price_snapshot_paise" bigint NOT NULL,
	"line_discount_paise" bigint DEFAULT 0 NOT NULL,
	"tax_category_snapshot" text NOT NULL,
	"tax_rate_snapshot_bps" integer NOT NULL,
	"line_subtotal_paise" bigint NOT NULL,
	"station_snapshot" text,
	"requires_item_completion" boolean DEFAULT false NOT NULL,
	"item_status" text DEFAULT 'PENDING' NOT NULL,
	"prepared_at" timestamp with time zone,
	"notes" text,
	"recipe_id" uuid,
	"cost_snapshot_paise" bigint,
	CONSTRAINT "order_items_quantity_check" CHECK ("order_items"."quantity" > 0),
	CONSTRAINT "order_items_unit_price_check" CHECK ("order_items"."unit_price_snapshot_paise" >= 0),
	CONSTRAINT "order_items_line_discount_check" CHECK ("order_items"."line_discount_paise" >= 0),
	CONSTRAINT "order_items_line_subtotal_check" CHECK ("order_items"."line_subtotal_paise" >= 0),
	CONSTRAINT "order_items_item_status_check" CHECK ("order_items"."item_status" IN ('PENDING','PREPARED')),
	CONSTRAINT "order_items_subtotal_balance_check" CHECK ("order_items"."line_subtotal_paise" = "order_items"."unit_price_snapshot_paise" * "order_items"."quantity" - "order_items"."line_discount_paise")
);
--> statement-breakpoint
CREATE TABLE "order_status_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "order_status_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"order_id" uuid NOT NULL,
	"from_status" "order_status",
	"to_status" "order_status" NOT NULL,
	"changed_by" uuid NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"order_number" text NOT NULL,
	"channel" "order_channel" NOT NULL,
	"external_reference" text,
	"customer_id" uuid,
	"customer_name_snapshot" text,
	"customer_phone_snapshot" text,
	"fulfilment" "fulfilment_type" NOT NULL,
	"delivery_address_snapshot" text,
	"delivery_area_id" uuid,
	"status" "order_status" DEFAULT 'NEW' NOT NULL,
	"payment_state" "payment_state" DEFAULT 'UNPAID' NOT NULL,
	"subtotal_paise" bigint DEFAULT 0 NOT NULL,
	"discount_paise" bigint DEFAULT 0 NOT NULL,
	"delivery_fee_paise" bigint DEFAULT 0 NOT NULL,
	"tax_paise" bigint DEFAULT 0 NOT NULL,
	"total_paise" bigint DEFAULT 0 NOT NULL,
	"amount_paid_paise" bigint DEFAULT 0 NOT NULL,
	"notes" text,
	"promised_at" timestamp with time zone,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone,
	"prep_started_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"dispatched_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "orders_business_order_number_unique" UNIQUE("business_id","order_number"),
	CONSTRAINT "orders_channel_external_ref_unique" UNIQUE("channel","external_reference"),
	CONSTRAINT "orders_subtotal_paise_check" CHECK ("orders"."subtotal_paise" >= 0),
	CONSTRAINT "orders_discount_paise_check" CHECK ("orders"."discount_paise" >= 0),
	CONSTRAINT "orders_delivery_fee_paise_check" CHECK ("orders"."delivery_fee_paise" >= 0),
	CONSTRAINT "orders_tax_paise_check" CHECK ("orders"."tax_paise" >= 0),
	CONSTRAINT "orders_total_paise_check" CHECK ("orders"."total_paise" >= 0),
	CONSTRAINT "orders_amount_paid_paise_check" CHECK ("orders"."amount_paid_paise" >= 0),
	CONSTRAINT "orders_total_balance_check" CHECK ("orders"."total_paise" = "orders"."subtotal_paise" - "orders"."discount_paise" + "orders"."delivery_fee_paise" + "orders"."tax_paise"),
	CONSTRAINT "orders_delivery_location_check" CHECK ("orders"."fulfilment" <> 'DELIVERY' OR "orders"."delivery_address_snapshot" IS NOT NULL OR "orders"."delivery_area_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "aggregator_orders" ADD CONSTRAINT "aggregator_orders_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item_modifiers" ADD CONSTRAINT "order_item_modifiers_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item_modifiers" ADD CONSTRAINT "order_item_modifiers_modifier_id_modifiers_id_fk" FOREIGN KEY ("modifier_id") REFERENCES "public"."modifiers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_status_events" ADD CONSTRAINT "order_status_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_status_events" ADD CONSTRAINT "order_status_events_changed_by_users_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_delivery_area_id_delivery_areas_id_fk" FOREIGN KEY ("delivery_area_id") REFERENCES "public"."delivery_areas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_items_order_idx" ON "order_items" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "order_status_events_order_idx" ON "order_status_events" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "orders_status_idx" ON "orders" USING btree ("business_id","status","received_at");--> statement-breakpoint
CREATE INDEX "orders_channel_idx" ON "orders" USING btree ("business_id","channel","received_at");--> statement-breakpoint
CREATE INDEX "orders_phone_idx" ON "orders" USING btree ("business_id","customer_phone_snapshot");