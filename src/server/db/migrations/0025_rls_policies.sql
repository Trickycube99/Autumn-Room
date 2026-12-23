-- WP-19: Row-Level Security policies (DEC-06 and DEC-21).
-- Defense-in-depth layer beneath server-side RBAC. Server code runs as table owner /
-- service_role and still enforces requirePermission() on every mutation and read.
--
-- Helper resolves the current user ID from either Supabase's `auth.uid()` JWT claim
-- or PostgreSQL session setting `app.current_user_id` (plain Postgres CI / tests).

CREATE OR REPLACE FUNCTION public.app_current_user_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub text;
  v_uid uuid;
BEGIN
  v_sub := NULLIF(current_setting('app.current_user_id', true), '');
  IF v_sub IS NOT NULL THEN
    RETURN v_sub::uuid;
  END IF;

  v_sub := NULLIF(current_setting('request.jwt.claim.sub', true), '');
  IF v_sub IS NOT NULL THEN
    RETURN v_sub::uuid;
  END IF;

  BEGIN
    EXECUTE 'SELECT auth.uid()' INTO v_uid;
    RETURN v_uid;
  EXCEPTION WHEN undefined_function OR invalid_schema_name THEN
    RETURN NULL;
  END;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_current_business_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.business_id
  FROM public.users u
  WHERE u.id = public.app_current_user_id()
    AND u.is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.app_has_permission(perm_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users u
    INNER JOIN public.role_permissions rp ON rp.role_id = u.role_id
    INNER JOIN public.permissions p ON p.id = rp.permission_id
    WHERE u.id = public.app_current_user_id()
      AND u.is_active = true
      AND p.key = perm_key
  );
$$;

-- Enable RLS on all 10 protected tables (WP-19 scope).
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;

-- Note: Direct client INSERT/UPDATE/DELETE from non-service roles are default-denied
-- (no write policies exist). All writes go through the server service layer.

-- 1. customers — mirrors permission: customer.view_contact
-- Restricting SELECT to customer.view_contact prevents direct DB reads of phone_e164
-- by roles lacking customer.view_contact (e.g. Kitchen), and enforces business isolation.
CREATE POLICY customers_select_contact_own_business
  ON public.customers
  FOR SELECT
  USING (
    business_id = public.app_current_business_id()
    AND public.app_has_permission('customer.view_contact')
  );

-- 2. customer_addresses — mirrors permission: customer.view_contact
-- Prevents direct DB reads of address columns (line1/line2/landmark) without customer.view_contact.
CREATE POLICY customer_addresses_select_contact_own_business
  ON public.customer_addresses
  FOR SELECT
  USING (
    public.app_has_permission('customer.view_contact')
    AND EXISTS (
      SELECT 1
      FROM public.customers c
      WHERE c.id = customer_addresses.customer_id
        AND c.business_id = public.app_current_business_id()
    )
  );

-- 3. orders — mirrors business-scoped order visibility (DEC-21: blocks cross-business reads & raw WS leakage)
CREATE POLICY orders_select_own_business
  ON public.orders
  FOR SELECT
  USING (business_id = public.app_current_business_id());

-- 4. order_items — mirrors business-scoped order visibility via parent order
CREATE POLICY order_items_select_own_business
  ON public.order_items
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM public.orders o
      WHERE o.id = order_items.order_id
        AND o.business_id = public.app_current_business_id()
    )
  );

-- 5. payments — mirrors permission: order.view_financial
CREATE POLICY payments_select_financial_own_business
  ON public.payments
  FOR SELECT
  USING (
    business_id = public.app_current_business_id()
    AND public.app_has_permission('order.view_financial')
  );

-- 6. refunds — mirrors permission: order.view_financial
CREATE POLICY refunds_select_financial_own_business
  ON public.refunds
  FOR SELECT
  USING (
    business_id = public.app_current_business_id()
    AND public.app_has_permission('order.view_financial')
  );

-- 7. cash_sessions — mirrors permissions: cash.session / cash.paid_out / report.view_financial
CREATE POLICY cash_sessions_select_cash_own_business
  ON public.cash_sessions
  FOR SELECT
  USING (
    business_id = public.app_current_business_id()
    AND (
      public.app_has_permission('cash.session')
      OR public.app_has_permission('cash.paid_out')
      OR public.app_has_permission('report.view_financial')
    )
  );

-- 8. cash_movements — mirrors permissions: cash.session / cash.paid_out / report.view_financial
CREATE POLICY cash_movements_select_cash_own_business
  ON public.cash_movements
  FOR SELECT
  USING (
    (
      public.app_has_permission('cash.session')
      OR public.app_has_permission('cash.paid_out')
      OR public.app_has_permission('report.view_financial')
    )
    AND EXISTS (
      SELECT 1
      FROM public.cash_sessions cs
      WHERE cs.id = cash_movements.cash_session_id
        AND cs.business_id = public.app_current_business_id()
    )
  );

-- 9. audit_logs — mirrors permission: audit.view
CREATE POLICY audit_logs_select_audit_view_own_business
  ON public.audit_logs
  FOR SELECT
  USING (
    business_id = public.app_current_business_id()
    AND public.app_has_permission('audit.view')
  );

-- 10. stock_movements — mirrors permission: inventory.view
CREATE POLICY stock_movements_select_inventory_view_own_business
  ON public.stock_movements
  FOR SELECT
  USING (
    business_id = public.app_current_business_id()
    AND public.app_has_permission('inventory.view')
  );

-- Allow Supabase service_role explicit full access (idempotent, safe on plain Postgres CI).
DO $$
DECLARE
  tbl text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    FOREACH tbl IN ARRAY ARRAY[
      'customers',
      'customer_addresses',
      'payments',
      'refunds',
      'cash_sessions',
      'cash_movements',
      'audit_logs',
      'orders',
      'order_items',
      'stock_movements'
    ]
    LOOP
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)',
        tbl || '_service_role_all',
        tbl
      );
    END LOOP;
  END IF;
END;
$$;
