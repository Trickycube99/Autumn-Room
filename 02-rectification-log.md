# Rectification Log: PRD v1.0 → v1.1

Each entry lists what was wrong or missing in v1.0, what v1.1 does about it, and where the fix lives.

## A. Internal contradictions

| ID | Issue in v1.0 | Resolution in v1.1 | Where |
|---|---|---|---|
| L-01 | Section 3 (in scope) and section 19 (MVP) disagree. Section 19 includes core inventory and low-stock alerts, but the phase plan puts inventory in Phase 3 after the Phase 2 kitchen work and the MVP has no defined phase boundary. | MVP is defined as P1 to P4 with explicit contents. Phase exit gates are aligned to it. | 01 §3.3, §13, §17 |
| L-02 | Stock deduction timing was an open risk ("acceptance or preparation start?") while section 13 states "recommended default is on order acceptance." | Decision D1 fixed: deduction on ACCEPTED. Recorded as a default in the open-decisions table. | 01 §5.5, §12; 00 D1 |
| L-03 | Refunds: "within limit" for Manager, with no limit defined. | Decision D4 sets ₹500 default with owner override. Requirement BIL-05 added. | 01 §4.2, §6.6, §12 |
| L-04 | Section 5.4 said "promised time if captured" and KDS showed a timer, but no field defines when the timer starts. | Timer starts at PREPARING by default, configurable per category. | 01 §5.4 |
| L-05 | Section 9.4 "Stock deduction timing is configurable but must be consistent" without stating what happens on cancellation after preparation. | D2 defines restore rules by status. | 01 §5.5, §8 rule 8; 00 D2 |
| L-06 | Status lists differ. ORD-03 has seven statuses. The Orders mock filters show New, Accepted, Preparing, Ready, Completed but no Dispatched. KDS shows only New, Preparing, Ready (which is correct for KDS, but not stated). | Canonical state machine with seven statuses. Filters must include all seven. KDS shows three columns by design, stated explicitly. | 01 §5.1, §7.2 |
| L-07 | "Order edit policy" (9.1) says edit freely before preparation, but section 13 says "a completed or cancelled order cannot be edited without an authorized correction workflow." Both are compatible, but the mid-state (PREPARING) rule is only in 5.4. | Single edit-permission table by state (order.edit_pre_prep, order.edit_post_prep). | 01 §4.2, §5.4, §8 rule 6 |
| L-08 | Section 4 says Cashier has "no cost price", but the Owner dashboard and recipe costing features imply cost visibility is not restricted to a named permission. | Named permission inventory.view_cost introduced. Recipe cost estimate requires it. | 01 §4.2, §6.3 |
| L-09 | Dispatch staff access: "No menu, inventory valuation, or refund permissions" but the screen list did not say whether dispatch sees customer phone and address. | Dispatch sees phone and address only for delivery orders, enforced in queries. | 01 §4.1, §4.3 |
| L-10 | Source list inconsistent: "Phone, WhatsApp, Zomato, Swiggy, walk-in" in text; mock uses "Other" as a source option. Section 8 requires one of the configured channels. | Channel enum: PHONE, WHATSAPP, WALK_IN, ZOMATO, SWIGGY, OTHER. Configurable only by owner. | 01 §3.1, §5.2; 04 orders |
| L-11 | Phone order section says "address is required for delivery and optional for pickup", while business rule 13 says delivery orders require address "or a configured delivery-area selection." Not mentioned in workflow. | Delivery requires address or delivery area. Workflow step 3 updated. | 01 §5.2, §8 rule 4 |
| L-12 | Availability target 99.5% and backup target have no defined RPO or RTO. | RPO 24 h and RTO 4 h for MVP, with a path to 1 h. | 01 §2, §9.8 |
| L-13 | Non-functional "Performance" says views load within 2 seconds on broadband, with no measurement point. | Specified as p75 for views and p95 for order creation. | 01 §9.1 |
| L-14 | Phase exit gates are partially truncated in the source. | Rewritten as complete, testable gates. | 01 §13 |
| L-15 | Mock data conflicts. Order #AR-1051 is "Phone, Aarav Mehta, ₹640, Preparing" on the dashboard but "Swiggy, ₹420, Preparing" on the Orders screen. #AR-1049 is Zomato (dashboard) or Walk-in (Orders). #AR-1050 is Swiggy (dashboard) or Zomato (Orders). KDS #AR-1050 shows 3 units against an "4 items" label on Orders. Inventory status labels mix "Low stock", "Reorder", and "Healthy". | Section 7.3 requires one fixture file. D13 fixes labels. Dashboard "low stock" count shows 04 but the inventory mock lists only 3 items under low or reorder. | 01 §7.3; 00 D13 |

## B. Missing data model elements

| ID | Issue in v1.0 | Resolution in v1.1 | Where |
|---|---|---|---|
| L-16 | Section 10 `order_items` line is truncated. Snapshot fields not fully listed. | Complete table definition with snapshot fields. | 04 |
| L-17 | Section 9.4 requires "expiry batches" and section 7.5 shows "expiry batches" as a screen element, but no batch table exists. | `ingredient_batches` added. Movements reference batches. | 04 |
| L-18 | Cash drawer reconciliation (9.5) requires opening cash, paid-outs, and counted closing, but there are no cash session or cash movement tables. | `cash_sessions` and `cash_movements` added. | 04 |
| L-19 | Aggregator commission, settlement, and reference are required (5.2, ORD-05), but no table or fields exist. | `aggregator_orders` and `aggregator_settlements` added. | 04 |
| L-20 | Idempotency (9.1) requires a key store. None defined. | `idempotency_keys` added. | 04 |
| L-21 | Tax "components stored explicitly" (9.5) but no tax tables. Invoice numbering not defined. | `tax_categories`, `tax_rates` (effective-dated), `invoice_sequences`, and `invoices` added. | 04 |
| L-22 | Permission model references roles and permissions but the role_permissions data is not defined beyond the join. | Permission keys defined in 01 §4.2. Seeded as data. | 01 §4; 04 |
| L-23 | Business settings (profile, operating hours, invoice identity, order status config, targets) have no entity. | `business_settings`, `operating_hours`, `order_targets` added. | 04 |
| L-24 | Recipe versioning required (9.3, REC-02) but `recipes` has version and active only; no effective_to. | `effective_to` added. Unique active version per product enforced. | 04 |
| L-25 | Customer addresses: v1.0 had one `default_address` on customers. Delivery areas referenced but not modeled. | `customer_addresses` and `delivery_areas` added. | 04 |

## C. Missing requirements

| ID | Gap in v1.0 | Resolution in v1.1 | Where |
|---|---|---|---|
| L-26 | No India data protection requirement for customer phone and address. | Section 9.3 added with retention (D7) and notice requirement. Legal review flagged. | 01 §9.3 |
| L-27 | No gap-free invoice numbering rule. GST invoicing requirements (sequence, HSN, tax split) are only implied by "tax configuration." | D12 and section 10 added. | 01 §10; 00 D12 |
| L-28 | No idempotency requirement for payments and refunds, only for order creation. | Idempotency rule applies to order creation, payment, and refund. | 00 rule 9; 01 §8 |
| L-29 | No audit list. Section 9.4 said "other sensitive actions" without enumerating them. | Full mandatory audit event list. | 01 §9.4 |
| L-30 | No user deactivation rule. | SEC-04 added. | 01 §6.8 |
| L-31 | No KDS reconnect or disconnected state beyond one line. | KDS-06 added, with last sync time. | 01 §6.2 |
| L-32 | No requirement for customer lookup during order entry. | CUS-02 added. | 01 §6.9 |
| L-33 | No requirement for timestamps, ages, or overdue thresholds on the order list. | ORD-07 added. | 01 §6.1 |
| L-34 | No discount controls. Discount is listed but without limit or permission. | `discount.apply` and `discount.override_max` added. Business rule 10. | 01 §4.2, §8 |
| L-35 | No cash session rules (one open session per till, variance). | Business rule 11 and audit on close with variance. | 01 §8, §9.4 |
| L-36 | Recipe cost snapshot rule stated but no version behaviour defined. | REC-02 added. | 01 §6.3 |

## D. Technical corrections

| ID | Issue in v1.0 | Resolution in v1.1 | Where |
|---|---|---|---|
| L-37 | "Store monetary values as fixed-precision decimal" is correct in principle but ambiguous for application code, where floats are a common error. | Money is stored as `bigint` paise in the database and handled as integers in code. Display formatting only at the edge. | 00 rule 1; 04; 03 |
| L-38 | "Browser print to standard receipt printer" is weak for thermal printers. Silent printing, paper width, and cutter control are not reliable from a browser alone. | Browser print at launch (D8) with a validated test. QZ Tray as a post-MVP option gated on printer validation. | 01 §11; 00 D8; 03 |
| L-39 | No mention of the time zone for reports and cut-off. | Reports use IST day boundaries. Stored as UTC. | 01 §9.9; 04 |
| L-40 | Realtime requirement (5 s KDS update) has no named mechanism. | Supabase Realtime on the orders table with polling fallback every 5 seconds. | 03 |
| L-41 | No testing standard. | Definition of done in 00-START-HERE.md. Playwright at two viewport sizes. | 00; 05 |
| L-42 | No accessibility level. | WCAG 2.1 AA stated. | 01 §9.7 |
| L-43 | Native apps excluded, but no statement on installability. | PWA installable; service worker for app shell only (no offline order entry). | 01 §3.2; 03 |
| L-44 | No statement that the mock screens are not final designs in the scope section (it was only in assumptions). | Kept in assumptions. Also added to 00 rule 11. | 01 §16; 00 |

## E. Items deliberately not changed

- Aggregator sync stays out of MVP. The v1.0 text already said not to scrape, and this is kept.
- No AI features, QR ordering, or customer self-service, as v1.0 required.
- Single location.
- Headline KPIs and targets (95% capture, 60 s phone order, 5 s KDS).

## F. Items the business must still confirm

These are not resolvable by the product team. They are listed as decisions D5, D7, D12, D10, and the printer test in section 12 of the PRD.

1. GST treatment and rates (accountant).
2. Invoice fields and retention period (accountant).
3. Customer data notice and retention period (owner with legal advice).
4. Aggregator API access and terms (owner with Zomato and Swiggy).
5. Receipt printer model and paper width (ops, hands-on test).
6. Refund limit value (owner).
7. Delivery model (owner).
