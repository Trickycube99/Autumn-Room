# Data Model: PostgreSQL Schema (v1.1)

This is the logical and physical schema for the MVP, written as PostgreSQL DDL. Drizzle schema files must mirror it. Exact names may be adjusted by the DB agent if the Drizzle conventions require it, but the constraints, relationships, and ledger rules are binding.

Conventions:
- Primary keys: `uuid` default `gen_random_uuid()`, except where noted.
- Money: `bigint` in paise, named `*_paise`. Check constraints forbid negatives where they should.
- Timestamps: `timestamptz`, UTC. `created_at` on every table. `updated_at` where rows change.
- Soft deactivation with `is_active boolean` for menu, staff, suppliers, customers, ingredients.
- Append-only tables are protected by triggers (section 13).
- Every business table has `business_id` if multi-business support is later added. MVP has one business row; the column is included now to avoid rewrites.

---

## 1. Identity, roles, permissions, audit

```sql
CREATE TABLE businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  legal_name text,
  gstin text,
  address text,
  phone text,
  email text,
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  currency text NOT NULL DEFAULT 'INR',
  invoice_prefix text NOT NULL DEFAULT 'AR',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY,                       -- equals Supabase auth.users.id
  business_id uuid NOT NULL REFERENCES businesses(id),
  full_name text NOT NULL,
  email text UNIQUE,
  phone text,
  role_id uuid NOT NULL REFERENCES roles(id),
  is_active boolean NOT NULL DEFAULT true,
  on_shift boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deactivated_at timestamptz
);

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  key text NOT NULL,                         -- owner, manager, cashier, kitchen, dispatch
  name text NOT NULL,
  is_system boolean NOT NULL DEFAULT false,  -- system roles cannot be deleted
  UNIQUE (business_id, key)
);

CREATE TABLE permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text UNIQUE NOT NULL,                  -- e.g. 'refund.issue' (see PRD 4.2)
  description text NOT NULL
);

CREATE TABLE role_permissions (
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  actor_user_id uuid REFERENCES users(id),
  action text NOT NULL,                      -- e.g. 'refund.issued', 'order.cancelled'
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  before_json jsonb,
  after_json jsonb,
  reason text,
  ip inet,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id);
CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_user_id, created_at);

CREATE TABLE idempotency_keys (
  key text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  route text NOT NULL,
  request_hash text NOT NULL,
  response_status int,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key, user_id, route)
);
-- Purge rows older than 24 hours via pg_cron.
```

---

## 2. Settings, tax, invoicing

```sql
CREATE TABLE business_settings (
  business_id uuid PRIMARY KEY REFERENCES businesses(id),
  default_source text NOT NULL DEFAULT 'WALK_IN',
  kds_sound_enabled boolean NOT NULL DEFAULT false,
  stock_deduction_point text NOT NULL DEFAULT 'ACCEPTED'
    CHECK (stock_deduction_point IN ('ACCEPTED','PREPARING')),
  negative_stock_policy text NOT NULL DEFAULT 'WARN_OVERRIDE'
    CHECK (negative_stock_policy IN ('WARN_OVERRIDE','BLOCK')),
  manager_refund_limit_paise bigint NOT NULL DEFAULT 50000 CHECK (manager_refund_limit_paise >= 0),
  max_discount_percent numeric(5,2) NOT NULL DEFAULT 10.00,
  customer_notice_text text,
  customer_retention_months int NOT NULL DEFAULT 24,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE operating_hours (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  opens_at time NOT NULL,
  closes_at time NOT NULL,
  UNIQUE (business_id, weekday, opens_at)
);

CREATE TABLE order_targets (                 -- preparation targets per category (KDS-03)
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  category_id uuid REFERENCES categories(id),
  target_minutes int NOT NULL CHECK (target_minutes > 0),
  UNIQUE (business_id, category_id)
);

CREATE TABLE tax_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  code text NOT NULL,                        -- e.g. 'FOOD_STD'
  name text NOT NULL,
  UNIQUE (business_id, code)
);

CREATE TABLE tax_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tax_category_id uuid NOT NULL REFERENCES tax_categories(id),
  component text NOT NULL,                   -- 'CGST', 'SGST', 'IGST', 'CESS' or a single component
  rate_bps int NOT NULL CHECK (rate_bps >= 0),  -- basis points: 500 = 5.00%
  effective_from date NOT NULL,
  effective_to date,
  CHECK (effective_to IS NULL OR effective_to > effective_from)
);
-- Overlap prevention: exclusion constraint on (tax_category_id, component, daterange(effective_from, effective_to, '[)')).
-- Requires btree_gist extension.
ALTER TABLE tax_rates ADD CONSTRAINT tax_rates_no_overlap
  EXCLUDE USING gist (tax_category_id WITH =, component WITH =,
    daterange(effective_from, COALESCE(effective_to, 'infinity'::date), '[)') WITH &&);

CREATE TABLE invoice_sequences (
  business_id uuid NOT NULL REFERENCES businesses(id),
  financial_year text NOT NULL,              -- e.g. '2026-27'
  last_number bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, financial_year)
);

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  invoice_number text NOT NULL UNIQUE,       -- e.g. 'AR/2026-27/000001'
  financial_year text NOT NULL,
  sequence_no bigint NOT NULL,
  status text NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('ISSUED','VOID')),
  issued_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  void_reason text,
  snapshot_json jsonb NOT NULL,              -- full invoice content at issue time
  UNIQUE (business_id, financial_year, sequence_no)
);
```

---

## 3. Menu and recipes

```sql
CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  name text NOT NULL,
  sort_order int NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  category_id uuid NOT NULL REFERENCES categories(id),
  sku text NOT NULL,
  name text NOT NULL,
  description text,
  base_price_paise bigint NOT NULL CHECK (base_price_paise >= 0),
  tax_category_id uuid NOT NULL REFERENCES tax_categories(id),
  hsn_code text,
  is_available boolean NOT NULL DEFAULT true,   -- temporary unavailability (MEN-02)
  is_active boolean NOT NULL DEFAULT true,      -- deactivation, never delete
  image_url text,
  station text,                                 -- e.g. 'GRILL', 'FRY', 'BAR'
  requires_item_completion boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, sku)
);

CREATE TABLE product_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES products(id),
  name text NOT NULL,                           -- 'Regular', 'Large'
  price_delta_paise bigint NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  sort_order int NOT NULL DEFAULT 0
);

CREATE TABLE modifier_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  name text NOT NULL,
  min_select int NOT NULL DEFAULT 0,
  max_select int NOT NULL DEFAULT 1,
  CHECK (max_select >= min_select)
);

CREATE TABLE modifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  modifier_group_id uuid NOT NULL REFERENCES modifier_groups(id),
  name text NOT NULL,                           -- 'Extra cheese', 'No onion'
  kind text NOT NULL CHECK (kind IN ('ADD_ON','REMOVE','PREP_NOTE')),
  price_delta_paise bigint NOT NULL DEFAULT 0,  -- explicit price change (MEN-03)
  ingredient_id uuid REFERENCES ingredients(id),-- for ADD_ON/REMOVE affecting stock
  qty_delta numeric(12,3),                      -- stock effect quantity when linked
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE product_modifier_groups (
  product_id uuid NOT NULL REFERENCES products(id),
  modifier_group_id uuid NOT NULL REFERENCES modifier_groups(id),
  sort_order int NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, modifier_group_id)
);

CREATE TABLE ingredients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  sku text NOT NULL,
  name text NOT NULL,
  base_unit text NOT NULL CHECK (base_unit IN ('g','ml','pcs')),
  reorder_level_base numeric(14,3) NOT NULL DEFAULT 0,   -- in base unit
  preferred_supplier_id uuid REFERENCES suppliers(id),
  is_perishable boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, sku)
);
-- Stock on hand is derived: SUM(quantity_delta_base) from stock_movements for the ingredient.
-- A materialized cache table ingredient_stock (ingredient_id PK, on_hand_base) is updated in the same
-- transaction as each movement, and verified by a nightly reconciliation job.

CREATE TABLE unit_conversions (
  unit_from text NOT NULL,
  unit_to text NOT NULL,
  factor numeric(14,6) NOT NULL CHECK (factor > 0),  -- multiply unit_from by factor to get unit_to
  PRIMARY KEY (unit_from, unit_to)
);
-- Seed: kg->g 1000; g->kg 0.001; litre->ml 1000; ml->litre 0.001; dozen->pcs 12. No cross-dimension rows.

CREATE TABLE recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES products(id),
  version int NOT NULL,
  effective_from timestamptz NOT NULL,
  effective_to timestamptz,
  yield_quantity numeric(12,3) NOT NULL DEFAULT 1 CHECK (yield_quantity > 0),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, version)
);
-- Only one recipe active per product at a time: partial unique index on product_id WHERE effective_to IS NULL.

CREATE TABLE recipe_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipe_id uuid NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  ingredient_id uuid NOT NULL REFERENCES ingredients(id),
  quantity numeric(12,3) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL,                          -- entered unit, converted to base at save
  waste_factor_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (waste_factor_pct >= 0)
);
```

---

## 4. Customers

```sql
CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  name text,
  phone_e164 text,                              -- '+919876543210'
  notes text,
  is_anonymized boolean NOT NULL DEFAULT false, -- retention (D7)
  last_order_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, phone_e164)
);

CREATE TABLE delivery_areas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  name text NOT NULL,
  delivery_fee_paise bigint NOT NULL DEFAULT 0 CHECK (delivery_fee_paise >= 0),
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE customer_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  line1 text NOT NULL,
  line2 text,
  landmark text,
  delivery_area_id uuid REFERENCES delivery_areas(id),
  is_default boolean NOT NULL DEFAULT false
);
```

---

## 5. Orders

```sql
CREATE TYPE order_status AS ENUM
  ('NEW','ACCEPTED','PREPARING','READY','DISPATCHED','COMPLETED','CANCELLED');
CREATE TYPE order_channel AS ENUM
  ('PHONE','WHATSAPP','WALK_IN','ZOMATO','SWIGGY','OTHER');
CREATE TYPE fulfilment_type AS ENUM ('PICKUP','DELIVERY');
CREATE TYPE payment_state AS ENUM ('UNPAID','PARTIAL','PAID');

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  order_number text NOT NULL,                  -- 'AR-1052', from order_number_seq
  channel order_channel NOT NULL,
  external_reference text,                     -- aggregator order ID; unique per channel
  customer_id uuid REFERENCES customers(id),
  customer_name_snapshot text,                 -- name as entered on the order
  customer_phone_snapshot text,                -- phone as entered; visibility rules apply
  fulfilment fulfilment_type NOT NULL,
  delivery_address_snapshot text,
  delivery_area_id uuid REFERENCES delivery_areas(id),
  status order_status NOT NULL DEFAULT 'NEW',
  payment_state payment_state NOT NULL DEFAULT 'UNPAID',
  subtotal_paise bigint NOT NULL DEFAULT 0 CHECK (subtotal_paise >= 0),
  discount_paise bigint NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  delivery_fee_paise bigint NOT NULL DEFAULT 0 CHECK (delivery_fee_paise >= 0),
  tax_paise bigint NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  total_paise bigint NOT NULL DEFAULT 0 CHECK (total_paise >= 0),
  amount_paid_paise bigint NOT NULL DEFAULT 0 CHECK (amount_paid_paise >= 0),
  notes text,
  promised_at timestamptz,
  received_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  prep_started_at timestamptz,
  ready_at timestamptz,
  dispatched_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,              -- optimistic locking
  UNIQUE (business_id, order_number),
  UNIQUE (channel, external_reference),
  CHECK (total_paise = subtotal_paise - discount_paise + delivery_fee_paise + tax_paise),
  CHECK (fulfilment <> 'DELIVERY' OR delivery_address_snapshot IS NOT NULL OR delivery_area_id IS NOT NULL)
);
CREATE INDEX orders_status_idx ON orders (business_id, status, received_at);
CREATE INDEX orders_channel_idx ON orders (business_id, channel, received_at);
CREATE INDEX orders_phone_idx ON orders (business_id, customer_phone_snapshot);

CREATE SEQUENCE order_number_seq START 1000;   -- first order AR-1001

CREATE TABLE order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id),
  product_id uuid REFERENCES products(id),     -- nullable only if product later hard-removed (should not happen)
  product_name_snapshot text NOT NULL,
  sku_snapshot text,
  variant_id uuid REFERENCES product_variants(id),
  variant_name_snapshot text,
  quantity int NOT NULL CHECK (quantity > 0),
  unit_price_snapshot_paise bigint NOT NULL CHECK (unit_price_snapshot_paise >= 0),
  line_discount_paise bigint NOT NULL DEFAULT 0 CHECK (line_discount_paise >= 0),
  tax_category_snapshot text NOT NULL,
  tax_rate_snapshot_bps int NOT NULL,
  line_subtotal_paise bigint NOT NULL CHECK (line_subtotal_paise >= 0),
  station_snapshot text,
  requires_item_completion boolean NOT NULL DEFAULT false,
  item_status text NOT NULL DEFAULT 'PENDING' CHECK (item_status IN ('PENDING','PREPARED')),
  prepared_at timestamptz,
  notes text,
  recipe_id uuid REFERENCES recipes(id),       -- recipe version used at acceptance
  cost_snapshot_paise bigint,                  -- computed at acceptance from recipe + ingredient cost
  CHECK (line_subtotal_paise = unit_price_snapshot_paise * quantity - line_discount_paise)
);
CREATE INDEX order_items_order_idx ON order_items (order_id);

CREATE TABLE order_item_modifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_item_id uuid NOT NULL REFERENCES order_items(id),
  modifier_id uuid REFERENCES modifiers(id),
  name_snapshot text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('ADD_ON','REMOVE','PREP_NOTE')),
  quantity int NOT NULL DEFAULT 1 CHECK (quantity > 0),
  price_delta_snapshot_paise bigint NOT NULL DEFAULT 0
);

CREATE TABLE order_status_events (                -- append-only (trigger)
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  from_status order_status,
  to_status order_status NOT NULL,
  changed_by uuid NOT NULL REFERENCES users(id),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_status_events_order_idx ON order_status_events (order_id, created_at);

CREATE TABLE order_targets_snapshot (             -- not needed in MVP; kept for later
  order_id uuid PRIMARY KEY REFERENCES orders(id)
);
```

Note: `order_targets_snapshot` is a placeholder. The DB agent may drop it. Do not build features on it in MVP.

---

## 6. Aggregators

```sql
CREATE TABLE aggregator_orders (
  order_id uuid PRIMARY KEY REFERENCES orders(id),
  channel order_channel NOT NULL CHECK (channel IN ('ZOMATO','SWIGGY')),
  aggregator_order_ref text NOT NULL,
  aggregator_reported_total_paise bigint CHECK (aggregator_reported_total_paise >= 0),
  commission_paise bigint CHECK (commission_paise >= 0),
  commission_bps int CHECK (commission_bps >= 0),
  settlement_status text NOT NULL DEFAULT 'PENDING'
    CHECK (settlement_status IN ('PENDING','SETTLED','DISPUTED')),
  settlement_id uuid,
  created_by_manual boolean NOT NULL DEFAULT true,   -- manual fallback in MVP
  UNIQUE (channel, aggregator_order_ref)
);

CREATE TABLE aggregator_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  channel order_channel NOT NULL CHECK (channel IN ('ZOMATO','SWIGGY')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  gross_paise bigint NOT NULL,
  commission_paise bigint NOT NULL,
  net_paise bigint NOT NULL,
  received_at timestamptz,
  reference text,
  CHECK (period_end >= period_start)
);
ALTER TABLE aggregator_orders ADD CONSTRAINT aggregator_orders_settlement_fk
  FOREIGN KEY (settlement_id) REFERENCES aggregator_settlements(id);
```

---

## 7. Payments, refunds, cash

```sql
CREATE TYPE payment_method AS ENUM ('CASH','UPI','CARD','ONLINE_AGGREGATOR','OTHER');

CREATE TABLE payments (                          -- append-only (trigger)
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  method payment_method NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  reference text,                              -- UPI txn ID, card last 4, aggregator ref
  idempotency_key text,
  cash_session_id uuid,                        -- set for CASH
  recorded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, idempotency_key)
);

CREATE TABLE refunds (                           -- append-only (trigger)
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  original_payment_id uuid REFERENCES payments(id),   -- null only for documented cash refund events
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  method payment_method NOT NULL,
  reason text NOT NULL,
  approved_by uuid REFERENCES users(id),       -- set when above manager limit
  cash_session_id uuid,
  issued_by uuid NOT NULL REFERENCES users(id),
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, idempotency_key),
  CHECK (original_payment_id IS NOT NULL OR method = 'CASH')
);

CREATE TABLE cash_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  till_name text NOT NULL DEFAULT 'Main',
  opened_by uuid NOT NULL REFERENCES users(id),
  opened_at timestamptz NOT NULL DEFAULT now(),
  opening_cash_paise bigint NOT NULL CHECK (opening_cash_paise >= 0),
  closed_by uuid REFERENCES users(id),
  closed_at timestamptz,
  counted_closing_paise bigint CHECK (counted_closing_paise >= 0),
  expected_closing_paise bigint,
  variance_paise bigint,
  variance_reason text
);
-- One open session per till: partial unique index on (business_id, till_name) WHERE closed_at IS NULL.

CREATE TABLE cash_movements (                    -- append-only (trigger)
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cash_session_id uuid NOT NULL REFERENCES cash_sessions(id),
  kind text NOT NULL CHECK (kind IN ('SALE','REFUND','PAID_OUT','OPENING')),
  amount_paise bigint NOT NULL,                -- signed: inflow positive, outflow negative
  reference_id uuid,
  reason text,
  recorded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  category text NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  payment_method payment_method NOT NULL,
  vendor text,
  notes text,
  expense_date date NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
```

---

## 8. Inventory ledger

```sql
CREATE TYPE movement_type AS ENUM (
  'OPENING','RECEIPT','RECIPE_CONSUMPTION','RECIPE_RESTORE',
  'WASTAGE','SPOILAGE','EXPIRY_WRITE_OFF','RETURN','ADJUSTMENT','MODIFIER_CONSUMPTION','MODIFIER_RESTORE'
);

CREATE TABLE ingredient_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ingredient_id uuid NOT NULL REFERENCES ingredients(id),
  batch_code text,
  received_qty_base numeric(14,3) NOT NULL CHECK (received_qty_base > 0),
  remaining_qty_base numeric(14,3) NOT NULL CHECK (remaining_qty_base >= 0),
  unit_cost_paise bigint CHECK (unit_cost_paise >= 0),
  expiry_date date,
  goods_receipt_item_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- A batch's remaining quantity is changed only together with a stock_movements row referencing it.

CREATE TABLE stock_movements (                   -- append-only (trigger)
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  ingredient_id uuid NOT NULL REFERENCES ingredients(id),
  batch_id uuid REFERENCES ingredient_batches(id),
  movement_type movement_type NOT NULL,
  quantity_delta_base numeric(14,3) NOT NULL CHECK (quantity_delta_base <> 0),
  unit_cost_paise bigint CHECK (unit_cost_paise >= 0),
  reference_type text,                          -- 'order_item', 'goods_receipt', 'manual', 'wastage'
  reference_id text,
  reason text,
  created_by uuid NOT NULL REFERENCES users(id),
  override_by uuid REFERENCES users(id),        -- set when negative stock override used
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_ingredient_idx ON stock_movements (ingredient_id, created_at);
CREATE INDEX stock_movements_ref_idx ON stock_movements (reference_type, reference_id);

-- Reference-based idempotency: one consumption per order item per ingredient.
CREATE UNIQUE INDEX stock_movements_consumption_once
  ON stock_movements (reference_type, reference_id, ingredient_id, movement_type)
  WHERE movement_type = 'RECIPE_CONSUMPTION';

CREATE TABLE ingredient_stock (                  -- cached balance, updated with each movement
  ingredient_id uuid PRIMARY KEY REFERENCES ingredients(id),
  on_hand_base numeric(14,3) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
```

Stock status (D13) is computed, not stored:
- `OUT` when on_hand_base ≤ 0
- `LOW` when on_hand_base ≤ reorder_level_base
- `EXPIRING` when a batch with remaining > 0 has expiry_date ≤ today + 3 days
- `HEALTHY` otherwise. Precedence: OUT, LOW, EXPIRING, HEALTHY.

---

## 9. Purchasing

```sql
CREATE TABLE suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  name text NOT NULL,
  contact_name text,
  phone text,
  email text,
  gstin text,
  address text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  supplier_id uuid NOT NULL REFERENCES suppliers(id),
  po_number text NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT','SENT','PARTIALLY_RECEIVED','RECEIVED','CANCELLED')),
  ordered_at timestamptz,
  expected_at date,
  notes text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, po_number)
);

CREATE TABLE purchase_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id uuid NOT NULL REFERENCES purchase_orders(id),
  ingredient_id uuid NOT NULL REFERENCES ingredients(id),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL,
  unit_cost_paise bigint NOT NULL CHECK (unit_cost_paise >= 0)
);

CREATE TABLE goods_receipts (                    -- append-only after posting
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  purchase_order_id uuid REFERENCES purchase_orders(id),
  supplier_id uuid NOT NULL REFERENCES suppliers(id),
  supplier_invoice_ref text,
  received_at timestamptz NOT NULL DEFAULT now(),
  received_by uuid NOT NULL REFERENCES users(id),
  notes text
);

CREATE TABLE goods_receipt_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  goods_receipt_id uuid NOT NULL REFERENCES goods_receipts(id),
  ingredient_id uuid NOT NULL REFERENCES ingredients(id),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL,
  quantity_base numeric(14,3) NOT NULL CHECK (quantity_base > 0),
  unit_cost_paise bigint NOT NULL CHECK (unit_cost_paise >= 0),
  batch_code text,
  expiry_date date
);
-- Posting a goods receipt creates ingredient_batches (if perishable) and RECEIPT stock_movements in one transaction.
```

---

## 10. Views the application relies on

These are read models. They may be SQL views or query functions.

- `v_order_list`: order, channel, customer display name (masked by role), item count (sum of quantity), status, payment state, age in minutes.
- `v_kds_tickets`: orders in NEW, ACCEPTED, PREPARING, READY with item lines, modifiers, station, target minutes, overdue flag.
- `v_daily_sales_ist`: sales, orders, cancellations, refunds grouped by IST date, channel, and tax component. Uses `(received_at AT TIME ZONE 'Asia/Kolkata')::date` for the day boundary.
- `v_stock_status`: ingredient, on-hand, reorder level, computed status per D13.
- `v_cash_session_summary`: opening, sales (cash), refunds (cash), paid-outs, expected closing, counted, variance.

---

## 11. Seed data

Seed file `seed/demo-orders.json` drives:
- Roles and permission mapping.
- 30 products across 5 categories with variants and modifiers.
- 25 ingredients with units and reorder levels, including 3 perishables.
- Recipes for the top 10 products.
- 60 orders across the day with channels and statuses consistent with the mock rules in PRD 7.3.

No hand-typed demo data outside this file.

---

## 12. Index guidance

- Foreign keys are indexed on the child side where queried (for example `order_items.order_id`).
- The order list is served by `orders_status_idx` and `orders_channel_idx`.
- Ledger queries use `(ingredient_id, created_at)` and `(reference_type, reference_id)`.

---

## 13. Triggers and constraints (binding)

1. **Append-only guard.** Before UPDATE or DELETE on `stock_movements`, `payments`, `refunds`, `cash_movements`, `order_status_events`, `audit_logs`, `goods_receipt_items`: raise exception. Exception: `audit_logs` allows no updates or deletes at all.
2. **Status transition guard.** Trigger on `orders` UPDATE of `status` validates the transition against the allowed set in PRD 5.1 and inserts into `order_status_events` in the same statement context. Invalid transitions raise.
3. **Totals guard.** `orders.total_paise` equals subtotal − discount + delivery fee + tax (CHECK constraint).
4. **Stock cache guard.** `ingredient_stock.on_hand_base` must equal sum of `stock_movements.quantity_delta_base` for that ingredient. Nightly reconciliation job reports any drift; a drift is an incident, not an auto-fix.
5. **Payment state.** `orders.amount_paid_paise` equals sum of payments minus refunds. Updated in the same transaction as the payment or refund.
6. **Order creation transaction.** Insert `orders`, `order_items`, `order_item_modifiers`, and the initial `order_status_events` row in one transaction.
7. **Acceptance transaction.** Status NEW → ACCEPTED, `recipe_id` and `cost_snapshot_paise` on each item, RECIPE_CONSUMPTION movements per ingredient, and `ingredient_stock` updates, all in one transaction. The unique index in section 8 prevents double consumption.
8. **Invoice numbering.** Allocate from `invoice_sequences` with `UPDATE ... RETURNING` under row lock. Never reuse a number. Voids keep the row.
9. **Cash session.** Partial unique index: one open session per business and till.
10. **Recipe version.** Partial unique index: one active recipe per product (`WHERE effective_to IS NULL`).
