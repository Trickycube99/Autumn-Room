-- Order number sequence (D11): first nextval() returns 1001 -> 'AR-1001'.
CREATE SEQUENCE IF NOT EXISTS "order_number_seq" START WITH 1001 INCREMENT BY 1;
--> statement-breakpoint
-- Append-only guard on order_status_events (04-data-model.md section 13 #1).
CREATE TRIGGER order_status_events_append_only
BEFORE UPDATE OR DELETE ON "order_status_events"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_append_only_mutation();
--> statement-breakpoint
-- Canonical PRD 5.1 status transition guard (04-data-model.md section 13 #2 / DEC-16).
CREATE OR REPLACE FUNCTION public.validate_order_status_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  allowed boolean := false;
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;

  CASE OLD.status
    WHEN 'NEW' THEN
      allowed := NEW.status IN ('ACCEPTED', 'CANCELLED');
    WHEN 'ACCEPTED' THEN
      allowed := NEW.status IN ('PREPARING', 'CANCELLED');
    WHEN 'PREPARING' THEN
      allowed := NEW.status IN ('READY', 'CANCELLED');
    WHEN 'READY' THEN
      allowed := NEW.status IN ('DISPATCHED', 'PREPARING');
    WHEN 'DISPATCHED' THEN
      allowed := NEW.status IN ('COMPLETED');
    WHEN 'COMPLETED' THEN
      allowed := false;
    WHEN 'CANCELLED' THEN
      allowed := false;
  END CASE;

  IF NOT allowed THEN
    RAISE EXCEPTION 'Invalid order status transition from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER orders_status_transition_guard
BEFORE UPDATE OF status ON "orders"
FOR EACH ROW
EXECUTE FUNCTION public.validate_order_status_transition();
