CREATE TABLE "till_printer_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"till_name" text DEFAULT 'Main' NOT NULL,
	"paper_width" text DEFAULT '80mm' NOT NULL,
	"printer_label" text,
	"kitchen_ticket_enabled" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "till_printer_settings_business_till_unique" UNIQUE("business_id","till_name"),
	CONSTRAINT "till_printer_settings_paper_width_check" CHECK ("till_printer_settings"."paper_width" IN ('58mm','80mm'))
);
--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "aggregator_api_enabled" boolean;--> statement-breakpoint
ALTER TABLE "till_printer_settings" ADD CONSTRAINT "till_printer_settings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "till_printer_settings" ADD CONSTRAINT "till_printer_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;