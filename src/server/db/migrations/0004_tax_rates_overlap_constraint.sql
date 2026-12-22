-- Overlap prevention for effective-dated tax rates (04-data-model.md section 2).
-- Ensures no two rates for the same (tax_category_id, component) overlap in [effective_from, effective_to).
CREATE EXTENSION IF NOT EXISTS "btree_gist";
--> statement-breakpoint
ALTER TABLE "tax_rates"
  ADD CONSTRAINT "tax_rates_no_overlap"
  EXCLUDE USING gist (
    "tax_category_id" WITH =,
    "component" WITH =,
    daterange("effective_from", COALESCE("effective_to", 'infinity'::date), '[)') WITH &&
  );
