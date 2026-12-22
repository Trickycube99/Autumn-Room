-- Overlap prevention for versioned modifier effective dates (MEN-03 / DEC-08).
-- Ensures no two versions of the same logical modifier overlap in [effective_from, effective_to).
CREATE EXTENSION IF NOT EXISTS "btree_gist";
--> statement-breakpoint
ALTER TABLE "modifiers"
  ADD CONSTRAINT "modifiers_no_overlap"
  EXCLUDE USING gist (
    "logical_id" WITH =,
    daterange("effective_from", COALESCE("effective_to", 'infinity'::date), '[)') WITH &&
  );
