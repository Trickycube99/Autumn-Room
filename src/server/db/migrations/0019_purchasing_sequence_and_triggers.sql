-- Monotonic PO number sequence (no reuse, matching order_number_seq). First PO: PO-1001.
CREATE SEQUENCE IF NOT EXISTS "public"."po_number_seq" START WITH 1000;
--> statement-breakpoint

-- Append-only ledger guards on posted goods receipts and their line items (PUR-03 / DEC-33).
CREATE TRIGGER goods_receipts_append_only
BEFORE UPDATE OR DELETE ON "goods_receipts"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_append_only_mutation();
--> statement-breakpoint
CREATE TRIGGER goods_receipt_items_append_only
BEFORE UPDATE OR DELETE ON "goods_receipt_items"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_append_only_mutation();
