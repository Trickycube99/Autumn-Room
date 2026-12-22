# Agent Work Packages

Twenty-one packages, WP-00 to WP-20. Each package is self-contained. Give one package at a time to an implementation agent, with the prompt template from 00-START-HERE.md. Packages list their dependencies. Do not start a package until its dependencies are merged.

Source of truth: 01-rectified-prd.md (requirements), 04-data-model.md (schema), 03-tech-stack.md (stack and patterns).

Dependency graph (summary):

```
WP-00 ─► WP-01 ─► WP-02 ─► WP-03 ─► WP-05 ─► WP-06 ─► WP-07 ─► WP-08
                  │        └► WP-04 ─┘        │
                  │                           ├► WP-09 ─► WP-10 ─► WP-11
                  │                           │
                  └──────────────► WP-12 ─► WP-13 ─► WP-14 ─► WP-15
                                                         │
WP-16 (staff admin) after WP-01; WP-17 (settings) after WP-02
WP-18 (PWA and reconnect) after WP-09
WP-19 (hardening) after WP-15
WP-20 (seed, E2E, pilot tooling) last
```

---

## WP-00: Repository, tooling, CI

**Goal:** a working skeleton that every later package builds on.

**Depends on:** none.

**Scope:**
- Create the Next.js 15 app (TypeScript strict, App Router, Tailwind v4, shadcn/ui initialized).
- Set up pnpm, ESLint, Prettier, Vitest, Playwright (desktop 1366×768 and Android 390×844 projects).
- Set up Drizzle with a connection to a local Supabase Postgres; a migration command; a seed command stub.
- Set up Sentry (no DSN in repo; reads from env).
- GitHub Actions: install, lint, typecheck, unit tests, build, migration apply on empty DB.
- `.env.example` with all variables listed (no secret values).
- A `/health` route returning JSON with version and DB ping.
- Folder layout per 03-tech-stack.md section 8.

**Acceptance:**
- [ ] `pnpm dev` runs; home page renders.
- [ ] CI passes on an empty PR.
- [ ] `/health` returns 200 with DB status.
- [ ] Playwright runs both viewport projects on a smoke page.
- [ ] No secrets in repo.

**Do not:** add business features.

---

## WP-01: Authentication, users, roles, permissions, audit

**Goal:** people can sign in, have exactly the rights of their role, and every sensitive action is recorded.

**Depends on:** WP-00.

**Scope:**
- Supabase Auth email and password sign-in and sign-out. Sign-in rate limit.
- Tables: `businesses`, `users`, `roles`, `permissions`, `role_permissions`, `audit_logs`, `idempotency_keys` (04 §1).
- Seed the permission keys from PRD 4.2 and the default role mapping from PRD 4.3.
- `requirePermission(user, key)` helper and a server-side guard for route handlers and server actions.
- Audit writer `writeAudit({action, entityType, entityId, before, after, reason})` that runs inside the caller's transaction.
- Session timeout: 12 hours inactivity on desktop; re-auth prompt for sensitive actions (PRD 9.5).
- Sign-in page, sign-out, "not authorized" page.
- Idempotency helper: reads `Idempotency-Key`, stores result, replays on duplicate.

**Acceptance:**
- [ ] A cashier receives 403 when calling a route that needs `refund.issue_unlimited`.
- [ ] Sign-in attempts are rate limited (test with 10 attempts).
- [ ] Audit row is written inside the same transaction; if the business change rolls back, the audit row rolls back too (test).
- [ ] `audit_logs` cannot be updated or deleted (trigger test).
- [ ] Idempotency replay returns the same response and does not duplicate the write (test).
- [ ] Shared logins are not possible: an email may be linked to one user only (test).

---

## WP-02: Business settings, operating hours, tax configuration

**Goal:** the owner can set up the business identity and tax rules without code changes.

**Depends on:** WP-01.

**Scope:**
- Tables: `business_settings`, `operating_hours`, `order_targets`, `tax_categories`, `tax_rates`, `invoice_sequences` (04 §2).
- Settings UI for: business profile (name, address, GSTIN optional, phone), invoice prefix, operating hours, KDS target minutes per category, manager refund limit (D4), maximum discount percent, customer notice text.
- Tax UI: create tax category; add effective-dated rates per component; the overlap constraint must be surfaced as a user-readable error.
- Tax calculation helper `calculateTax(lineSubtotalPaise, taxCategory, date)` returning per-component paise, with rounding documented and unit tested.
- Settings changes audited (before and after).

**Acceptance:**
- [ ] Overlapping effective-dated tax rates are rejected with a clear message.
- [ ] Changing a tax rate does not change tax on existing orders (test with a snapshot).
- [ ] Tax helper unit tests cover CGST/SGST split, IGST, zero rate, and rounding of odd paise.
- [ ] Only Owner can change the tax configuration and the invoice prefix (permission test).
- [ ] Operating hours UI rejects closes-before-opens.

---

## WP-03: Menu, categories, products, variants, modifiers, availability

**Goal:** the complete menu can be maintained, and unavailable items cannot be sold.

**Depends on:** WP-02 (tax categories).

**Scope:**
- Tables: `categories`, `products`, `product_variants`, `modifier_groups`, `modifiers`, `product_modifier_groups` (04 §3).
- Screens: category list and sort; product list with search; product editor (name, SKU, category, description, price, tax category, HSN, station, requires-item-completion flag, image optional, active flag, availability toggle); variants editor; modifier group and modifier editor.
- Price changes are explicit and audited (`menu.manage`, before and after price). Modifier price changes require an effective date (MEN-03), implemented as new modifier rows with effective periods or versioning; choose and document.
- Deactivate, never delete. Deactivated products are hidden from order entry but visible in history.
- Availability toggle takes effect immediately for order entry (MEN-02).
- Image upload optional; if used, stored in Supabase Storage with size limit 2 MB and type check.

**Acceptance:**
- [ ] A product with a duplicate SKU in the same business is rejected.
- [ ] An unavailable product cannot be added to an order (test on the server, not only the UI).
- [ ] A price change does not alter existing order lines (snapshot test; depends on WP-05 but can be tested with a fixture).
- [ ] Deleting a product is not possible in the UI or the API; deactivation works.
- [ ] Modifiers with explicit price deltas are shown and stored in paise.
- [ ] Cashier cannot edit prices (`menu.manage` required); Manager can.

---

## WP-04: Customers

**Goal:** direct-order customers can be found by phone and have a visible order history, with contact data protected by role.

**Depends on:** WP-01, WP-02 (customer notice text).

**Scope:**
- Tables: `customers`, `customer_addresses`, `delivery_areas` (04 §4).
- Customer lookup by phone (normalized to E.164, default +91). Partial match on name.
- Customer profile: name, phone, addresses, notes, order history (direct channels only in the list, but aggregator orders shown with a label).
- Phone and address masked for roles without `customer.view_contact` (for example `+91 98XXX XX210`).
- Retention job stub: anonymization per D7 (job itself scheduled in WP-19).
- Delivery areas CRUD for Owner and Manager.

**Acceptance:**
- [ ] Phone numbers normalize: `98765 43210`, `+91 98765 43210`, and `09876543210` map to the same customer.
- [ ] Kitchen role cannot view phone or address (403 or masked, test both paths).
- [ ] Dispatch role sees phone and address only on delivery orders (test).
- [ ] Customer edits are audited.

---

## WP-05: Order domain core

**Goal:** the order model, number sequence, status state machine, and transactional creation, independent of any screen.

**Depends on:** WP-03, WP-04.

**Scope:**
- Tables: `orders`, `order_items`, `order_item_modifiers`, `order_status_events`, `order_number_seq`, and the `aggregator_orders` table (04 §5, §6).
- Service `createOrder(input, actor, idempotencyKey)`:
  - validates at least one available item (business rule 1),
  - validates source, fulfilment, delivery address or area,
  - snapshots product name, variant, unit price, tax category and rate, modifiers, station, requires-item-completion,
  - computes subtotal, discount (within max percent or with `discount.override_max`), delivery fee, tax, total in paise,
  - allocates the order number from `order_number_seq`,
  - writes orders, items, modifiers, and status event (NEW) in one transaction.
- Service `transitionOrder(orderId, to, actor, reason)` implementing PRD 5.1 exactly:
  - allowed transitions only,
  - cancellation rules by state (`order.cancel_pre_prep`, `order.cancel_post_prep`),
  - reopen READY → PREPARING requires `order.reopen`,
  - reason required for post-preparation cancellation and reopen,
  - optimistic lock on `version`.
- Service `editOrder` for pre-preparation edits (`order.edit_pre_prep`) and post-preparation edits (`order.edit_post_prep` plus reason) per PRD 9.1.
- Order number format `AR-{seq}` (D11).
- Money computed only via the money helper and tax helper from WP-02.

**Acceptance:**
- [ ] Creating an order with a sold-out item fails with no rows written (transaction test).
- [ ] Creating an order twice with the same idempotency key creates one order.
- [ ] Every allowed transition from PRD 5.1 succeeds; every disallowed transition fails at the DB layer (trigger test).
- [ ] Post-preparation cancel without reason is rejected.
- [ ] Changing a product price after order creation leaves the order total unchanged.
- [ ] Concurrent transitions on the same order: one succeeds, one gets a version conflict.
- [ ] Order numbers are unique under concurrent creation (test with 50 parallel creates).

---

## WP-06: Manual order entry (Phone, WhatsApp, Walk-in, Other)

**Goal:** a cashier can punch in any direct order in under 60 seconds on a phone or laptop.

**Depends on:** WP-05, WP-04.

**Scope:**
- New order screen per PRD 5.2 and 7.3: source selector (remembers source from quick action), customer block with phone lookup, delivery or pickup toggle, menu picker with search and categories, variant and modifier pickers, item notes, order summary panel (subtotal, discount, delivery fee, tax components, total), payment state and method(s), order notes, Create order button.
- Duplicate submission guard: button disabled after press; idempotency key generated per form session.
- Draft preservation: form state saved to IndexedDB every 3 seconds; restored after reload with a notice.
- Responsive: usable at 390 px width with no horizontal scroll.
- Confirmation: order number shown in large text; buttons to "Print receipt" (WP-11) and "New order".

**Acceptance:**
- [ ] Playwright (Android 390 px): create a phone order with customer, delivery, two items with a modifier, paid by UPI, in under 60 seconds of scripted interaction (time the scripted path, not a human benchmark).
- [ ] Reload mid-form restores the draft.
- [ ] Double-tap on Create order produces one order.
- [ ] Source is changeable before save and recorded as selected.
- [ ] Unavailable product does not appear in the picker.

---

## WP-07: Unified order queue and order detail

**Goal:** one list for all channels with filters, search, age, and a detail view with full history.

**Depends on:** WP-05.

**Scope:**
- Orders list: status tabs with counts that match filter results (ORD-09), channel filter, date range (IST), search by order number, customer name, phone (role-masked), aggregator reference.
- Age indicator (minutes since received); highlight past target.
- Channel badges with explicit labels: PHONE, WHATSAPP, WALK-IN, ZOMATO, SWIGGY, OTHER.
- Order detail (drawer on desktop, page on phone): items, modifiers, notes, customer contact (role-gated), address, payment ledger, status timeline from `order_status_events`, audit history for the order.
- Status action buttons appropriate to the current state and the user's permissions.
- Live updates via Supabase Realtime subscription for the list, with polling fallback every 10 seconds.

**Acceptance:**
- [ ] Filter counts equal the result counts for each tab (test with fixture data).
- [ ] Searching by phone works with any phone format from WP-04.
- [ ] Detail page shows the full timeline in order.
- [ ] A new order appears in the list without reload within 5 seconds (realtime test).
- [ ] Kitchen role does not see totals or payment ledger (test).

---

## WP-08: Aggregator manual-entry flow

**Goal:** Zomato and Swiggy orders enter the same queue via a manual fallback that keeps the aggregator reference and settlement fields.

**Depends on:** WP-06, WP-07.

**Scope:**
- Source-specific form for ZOMATO and SWIGGY (PRD 5.3): aggregator order reference (unique per channel), customer name, items, aggregator-reported total, commission (amount or percent), settlement status.
- Duplicate aggregator reference rejected with a link to the existing order.
- Reports later (WP-14) use these fields separately.
- The form is an entry flow only. No code may scrape or automate the aggregator websites.
- Feature flag `AGGREGATOR_API_ENABLED` defaults false. When true in a later package, the API path is added behind this flag. This package does not implement the API.

**Acceptance:**
- [ ] Duplicate `(channel, aggregator reference)` is rejected.
- [ ] Order list shows the aggregator reference alongside the internal number.
- [ ] Commission stored in paise or basis points; percent entry converted correctly (test 18% of ₹420).
- [ ] No network calls to aggregator domains exist in the codebase (grep check in CI).

---

## WP-09: Kitchen Display System and dispatch

**Goal:** the kitchen works from a large screen; dispatch hands off orders; both see live state.

**Depends on:** WP-05, WP-07.

**Scope:**
- KDS route, full screen, landscape, auto full screen button. Three columns: NEW, PREPARING, READY (KDS-01). Show ACCEPTED tickets in PREPARING column or as a sub-state of NEW; decide and document in the PR (recommended: ACCEPTED shows in NEW with an "Accepted" badge).
- Ticket: internal order number, source badge, age, promised time if captured, items with quantities, variants, modifiers highlighted, notes (KDS-02).
- Actions: Accept, Start preparing, Mark item prepared (for items with `requires_item_completion`), Mark ready. Large touch targets (KDS-07).
- Overdue: highlighted by color and by text label (KDS-03), using `order_targets`.
- New-order sound: off by default, toggle per device; never the only notification (KDS-05).
- Connection state and last sync time (KDS-06); polling fallback every 5 seconds.
- Dispatch screen (Android-first): list of READY orders, Dispatched/Picked up action, Completed action with payment check (PAID or manager confirmation).
- Timers from PREPARING start (default).

**Acceptance:**
- [ ] An accepted order appears on the KDS within 5 seconds (realtime test).
- [ ] Turning off network shows the disconnected state with last sync time; reconnect resumes updates.
- [ ] Order becomes READY only when all item-completion items are prepared (test).
- [ ] Kitchen role cannot reach price or payment data via the KDS API (test).
- [ ] Dispatch screen usable at 390 px.
- [ ] Overdue ticket has a text label, not only color (accessibility test).

---

## WP-10: Billing, payments, refunds, discounts

**Goal:** every rupee is recorded as a ledger event; refunds respect limits; payment state is always correct.

**Depends on:** WP-05, WP-02.

**Scope:**
- Payment recording: cash, UPI, card, online/aggregator, split payments (BIL-02). Each payment is one row. Requires `payment.record`.
- Payment state recalculated per order: UNPAID, PARTIAL, PAID (BIL-03).
- Refund service: references original payment or cash session (BIL-04); limit check against `manager_refund_limit_paise`; above limit requires owner approval (`refund.issue_unlimited` or approver flow); audited with reason.
- Discount apply and override with `discount.apply` and `discount.override_max`.
- Idempotency on record-payment and refund (PRD 00 rule 9).
- Invoice issuance per D12 when PAID or on request; uses `invoice_sequences` with row lock; `invoices` snapshot JSON.
- Void invoice flow: status VOID with reason; number not reused.
- UI on order detail: payment panel, refund button (role-gated), discount panel.

**Acceptance:**
- [ ] Split payment across cash and UPI sums correctly; order becomes PAID only at full amount.
- [ ] Refund above limit by manager is blocked until owner approves (test both paths).
- [ ] Refund never overwrites a payment; ledger shows two rows (trigger test).
- [ ] 100 concurrent invoice issues produce 100 unique gap-free numbers (test).
- [ ] Replaying the same payment idempotency key creates one payment.
- [ ] Audit contains actor, timestamp, amount, reason for each refund.

---

## WP-11: Receipts and printing

**Goal:** receipts print correctly on the pilot receipt printer via the browser.

**Depends on:** WP-10 (invoice numbers), WP-02 (identity).

**Scope:**
- Print route `/print/receipt/[orderId]` with CSS for 58 mm and 80 mm (paper width configurable per till).
- Content per PRD 9.5: business name, address, GSTIN (if set), order ID, date and time (IST), items with quantity and price, modifiers, discount, delivery fee, tax breakdown, total, payment status and method, contact details as configured, invoice number if issued, customer notice text (if configured).
- "Print" button opens the browser print dialog for the receipt route.
- Kitchen ticket print option (optional setting) on a separate route with large text.
- Printer test page route for the validation step in P0 and P4.
- Print settings stored per till in local storage with server sync optional.
- QZ Tray is not implemented in this package (D8).

**Acceptance:**
- [ ] Receipt renders correctly at 58 mm and 80 mm (screenshot tests at both widths).
- [ ] Tax breakdown matches the stored order tax (test with fixture).
- [ ] Receipt for an unpaid order shows "UNPAID" and no invoice number.
- [ ] Printer validation checklist exists as a document in `docs/printer-validation.md`.

---

## WP-12: Inventory core (ingredients, units, recipes, ledger, deduction)

**Goal:** stock is correct because every change is a movement, and recipe deduction happens exactly once per order item.

**Depends on:** WP-03 (menu), WP-05 (orders), WP-02 (settings).

**Scope:**
- Tables: `ingredients`, `unit_conversions`, `recipes`, `recipe_items`, `ingredient_batches`, `stock_movements`, `ingredient_stock` (04 §3, §8). Seed `unit_conversions` (kg↔g, litre↔ml, dozen↔pcs).
- Ingredient CRUD with deactivation. Base unit fixed per ingredient (g, ml, or pcs).
- Recipe editor: lines with ingredient, quantity, unit (converted to base at save; incompatible conversions rejected), waste factor. Saving creates a new version; the previous version gets `effective_to` (REC-02). Cost estimate if `inventory.view_cost` (REC-03).
- Opening stock entry (movement type OPENING).
- Manual movements: WASTAGE, SPOILAGE, EXPIRY_WRITE_OFF, ADJUSTMENT, RETURN, each with reason and user (INV-03).
- Deduction on acceptance per D1: in the acceptance transaction (WP-05 transition), for each order item with a recipe: RECIPE_CONSUMPTION per ingredient, quantity = recipe quantity × order quantity × (1 + waste factor), converted to base unit. Stores `recipe_id` and `cost_snapshot_paise` on the item.
- Modifiers with `ingredient_id` and `qty_delta` generate MODIFIER_CONSUMPTION movements.
- Cancellation restore per D2 (RECIPE_RESTORE movements for items not yet PREPARING).
- Negative stock per D3: warn, require `inventory.negative_override`, record `override_by`.
- Batch allocation for perishables: FIFO by expiry date; batch `remaining_qty_base` updated in the same transaction.
- Low-stock and status computed per D13 (view `v_stock_status`).

**Acceptance:**
- [ ] Accepting one order with a recipe deducts each ingredient exactly once (test; repeat accept call changes nothing).
- [ ] Cancelling before PREPARING restores exactly what was deducted (test).
- [ ] Cancelling after PREPARING does not restore automatically (test).
- [ ] Unit conversion: 250 g recipe line in a kg ingredient stored correctly; litre to g rejected.
- [ ] Recipe edit creates version 2; order items from version 1 keep the cost snapshot (test).
- [ ] Negative stock without override is blocked or warned per setting; with override it is logged.
- [ ] `ingredient_stock` equals the sum of movements after 100 random test orders (property test).
- [ ] Kitchen role cannot access inventory cost (test).

---

## WP-13: Purchasing: suppliers, purchase orders, goods receipt

**Goal:** low stock becomes a purchase, and received goods increase stock with traceable batches and costs.

**Depends on:** WP-12.

**Scope:**
- Tables: `suppliers`, `purchase_orders`, `purchase_order_items`, `goods_receipts`, `goods_receipt_items` (04 §9).
- Supplier CRUD with deactivation (PUR-01).
- Purchase order: create from low-stock list (pre-fills quantity to reach 2× reorder level, editable) or manually; statuses DRAFT, SENT, PARTIALLY_RECEIVED, RECEIVED, CANCELLED.
- Goods receipt against a PO or standalone (PUR-03): quantity, unit, unit cost, supplier invoice reference, batch code and expiry for perishables.
- Posting a receipt creates RECEIPT movements and batches in one transaction (PUR-04).
- Receipt edits after posting are not allowed; corrections via ADJUSTMENT movements.
- Purchase history and supplier price history list (PUR-05).

**Acceptance:**
- [ ] Posting a receipt increases stock by quantity converted to base unit (test).
- [ ] Receipt link to PO updates PO status to PARTIALLY_RECEIVED or RECEIVED.
- [ ] A perishable receipt without expiry is rejected; a non-perishable without expiry is accepted.
- [ ] Low-stock list on the purchasing screen matches `v_stock_status` (test).
- [ ] Cost stored in paise per base unit and per receipt line.

---

## WP-14: Dashboard, reports, exports

**Goal:** the owner sees the day in one place and can export records for the accountant.

**Depends on:** WP-10, WP-12, WP-13.

**Scope:**
- Overview dashboard: KPI cards (orders today, gross sales, orders in kitchen, low-stock count), each clickable to a filtered view (RPT-06); order volume by hour (IST); needs-attention list (low stock, delayed orders past target, purchase orders pending, refunds awaiting approval); recent orders.
- Reports per RPT-01 to RPT-04: daily, weekly, monthly sales; order count; channel mix (separating direct and aggregator, showing commission for aggregator); item performance; cancellations with reasons; refunds; stock usage; wastage; low stock; cash session reconciliation.
- Exports (RPT-05): CSV for orders, sales, inventory, purchases. Each export writes an audit entry (PRD 9.9 and 9.4). Exports respect role (financial exports need `report.view_financial`).
- Date ranges in IST. Views from 04 §10.
- Print-friendly report route (HTML) for PDF export.

**Acceptance:**
- [ ] Daily gross sales for fixture data equals hand-calculated total to the paisa (golden test).
- [ ] Channel mix separates PHONE, WHATSAPP, WALK_IN, ZOMATO, SWIGGY, OTHER; aggregator commission shown separately.
- [ ] Cancelled and refunded orders are excluded from gross sales and shown in their own lines.
- [ ] A day boundary test: an order at 23:59 IST and one at 00:01 IST fall on different days.
- [ ] CSV exports open correctly in a spreadsheet; amounts shown in rupees with two decimals; export audited.
- [ ] Manager sees financial reports; kitchen and dispatch do not (test).
- [ ] Dashboard loads within 2 seconds p75 on the fixture set of 1000 orders (performance test).

---

## WP-15: Cash drawer and daily close

**Goal:** the cash in the drawer can be reconciled every day, with variance recorded.

**Depends on:** WP-10, WP-14.

**Scope:**
- Tables: `cash_sessions`, `cash_movements`, `expenses` (04 §7).
- Open session with opening cash (`cash.session`). One open session per till (business rule 11, partial unique index).
- Cash sales and cash refunds posted automatically as cash_movements when cash payments or cash refunds occur.
- Paid-out (`cash.paid_out`) with reason and amount, appended as a negative movement.
- Expenses screen: record expense with category, amount, method, vendor, notes (`expense.manage`).
- Close session: count closing cash; expected = opening + cash sales − cash refunds − paid-outs; variance = counted − expected; variance reason required if non-zero. Audited.
- Daily close report (RPT-04).

**Acceptance:**
- [ ] Opening a second session on the same till is rejected.
- [ ] Expected closing equals opening + sales − refunds − paid-outs (test).
- [ ] Nonzero variance without reason cannot close the session.
- [ ] Closing writes an audit row with variance.
- [ ] Cashier can open and close; only Manager and Owner can record paid-outs above a configured limit (decide default in PR and record in decisions).

---

## WP-16: Staff administration and shift status

**Goal:** the owner manages accounts without shared logins, and knows who is on shift.

**Depends on:** WP-01.

**Scope:**
- Staff list, create user (invite by email), assign role, deactivate, reactivate.
- Permission-protected: `staff.manage`. Manager cannot change Owner or grant `refund.issue_unlimited` (PRD 4.1).
- Role editor for non-system roles: edit permission sets. System roles (owner, manager, cashier, kitchen, dispatch) cannot be deleted.
- Shift status toggle (on_shift) by the user on their device; visible to Owner and Manager (SEC-05).
- Audit: role changes, permission changes, user creation, deactivation, with before and after.
- Deactivated user cannot sign in; history remains (SEC-04).

**Acceptance:**
- [ ] Manager attempting to make a user Owner receives 403 (test).
- [ ] Deactivated user's session is rejected on next request (test).
- [ ] Permission change audit includes before and after permission sets.
- [ ] Shift status is visible to Owner and Manager only (test).

---

## WP-17: Settings: printers, order statuses, integrations status

**Goal:** the owner can configure devices and see the integration status in one place.

**Depends on:** WP-02, WP-11.

**Scope:**
- Printer settings per till: paper width, default printer name (label only, browser handles actual selection), kitchen ticket option, test print page link.
- Order targets per category already in WP-02; this package adds the UI link.
- Integration status page: Zomato status (manual fallback active / API pending), Swiggy status, WhatsApp (manual capture), printing approach (browser), cash drawer (optional). Read-only except for feature flags of the owner.
- Feature flags table or env-driven list with owner-visible values.
- Business profile links to WP-02 settings.

**Acceptance:**
- [ ] Integration status page shows manual fallback as active for Zomato and Swiggy.
- [ ] Printer settings persist per till.
- [ ] Only Owner can change feature flags (test).

---

## WP-18: PWA, drafts, reconnect handling

**Goal:** the app installs on Android and Windows, loads the shell on a flaky connection, and never silently loses a draft.

**Depends on:** WP-06, WP-09.

**Scope:**
- Web app manifest (name "Autumn Room", icons, theme color from palette, display standalone).
- Serwist service worker: caches app shell and static assets only. No caching of order or payment API responses.
- Draft persistence for all forms with unsaved input (IndexedDB, idb-keyval). Drafts expire after 24 hours with an explicit "discard" action.
- Global connection indicator (online, reconnecting, offline) and an action queue that refuses to submit writes while offline and says so.
- Reconnect handling for realtime and polling; visible last sync time on KDS and order list.
- Install prompt guidance page.

**Acceptance:**
- [ ] Lighthouse PWA installability passes on the production build.
- [ ] Offline (airplane mode in Playwright): app shell loads; order creation shows "not connected" and does not queue.
- [ ] Draft survives a browser crash simulation (reload) (test).
- [ ] No order or payment response is cached by the service worker (test by inspecting cache keys).

---

## WP-19: Security hardening, privacy, backups

**Goal:** production-ready security, customer data handling per D7, and tested recovery.

**Depends on:** WP-15, WP-16.

**Scope:**
- Security headers (CSP, HSTS, frame-ancestors none, Referrer-Policy, Permissions-Policy).
- RLS policies on `customers`, `customer_addresses`, `payments`, `refunds`, `cash_sessions`, `audit_logs` as defense in depth (verified by tests that use a non-service role).
- Dependency audit in CI with a failing threshold for high severity.
- Log redaction for phone, address, and tokens (test with a sample log line).
- Retention job (pg_cron): anonymize customers inactive beyond `customer_retention_months` (D7), preserving order totals and tax. Writes audit entries.
- Idempotency key purge job (24-hour retention).
- Backup verification: a documented restore runbook (`docs/runbook-restore.md`) and a staging restore drill script that restores the latest backup into staging and runs smoke tests.
- Rate limits on write endpoints.
- Session timeout and re-auth prompt for sensitive actions (refund, cancellation after preparation, role change).

**Acceptance:**
- [ ] Security headers present in production build (automated check).
- [ ] RLS test: a non-service user cannot read another business's rows (if multi-business is later enabled, the test already exists) and cannot read customer phones without the permission.
- [ ] Retention job dry run lists candidates and anonymizes only inactive customers (test).
- [ ] Restore drill completes in staging and the smoke suite passes.
- [ ] Log redaction test passes.

---

## WP-20: Seed data, end-to-end suite, pilot tooling

**Goal:** a shippable pilot: reproducible data, full end-to-end coverage of the acceptance criteria, and tools to run the parallel pilot safely.

**Depends on:** all previous packages.

**Scope:**
- `seed/demo-orders.json` fixture (04 §11) and seed command. Idempotent.
- End-to-end suite (Playwright) covering PRD section 14 acceptance criteria one by one. Each scenario named after the PRD row.
- Load test script for 100 orders per hour plus KDS polling (k6 or equivalent) confirming latency targets.
- Pilot checklist (PRD section 15) as an interactive page or markdown checklist with sign-off fields.
- Parallel-run reconciliation script comparing POS totals with the owner's paper or existing log for each day (CSV in, diff out).
- Staff training guide (short, per role) in `docs/training/`.
- Release tagging and changelog.

**Acceptance:**
- [ ] Every PRD section 14 row has at least one passing E2E test with the scenario name matching the row.
- [ ] Load test: order creation p95 under 2 seconds and KDS update under 5 seconds at 100 orders per hour.
- [ ] Seed command run twice produces the same database state.
- [ ] Pilot checklist fully ticked before go-live.

---

## Cross-cutting checklist (apply to every package)

- [ ] Money in paise; no floats.
- [ ] Timestamps UTC; display IST.
- [ ] Every stock change through `stock_movements`.
- [ ] Every sensitive action audited in the same transaction.
- [ ] Permissions checked on the server with a 403 test.
- [ ] Idempotency on create and money endpoints.
- [ ] No hard deletes of business records.
- [ ] Mobile (390 px) and desktop (1366 px) tests for user flows.
- [ ] No out-of-scope features (AI, QR ordering, aggregator scraping, native apps).
- [ ] Open questions logged in DECISIONS.md, not guessed.
