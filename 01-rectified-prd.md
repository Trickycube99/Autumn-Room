# Autumn Room: Cloud Kitchen POS & Operations Platform
## Product Requirements Document, v1.1 (rectified)

Revised from v1.0 (22 Dec 2026). Changes are referenced by log IDs (for example [L-07]) that point to 02-rectification-log.md.

---

## 1. Summary

Autumn Room is a web-based operations system for a single cloud kitchen. It coordinates order capture from all channels, kitchen preparation, dispatch, billing, ingredient stock, purchasing, staff permissions, and daily reporting.

Target: 50–100 orders per day, 3–5 staff, one location.

Primary devices:
- Windows desktop or laptop for the owner, manager, and cashier.
- Android phone for order entry and dispatch.
- Large monitor or tablet for the kitchen display (KDS), used in landscape.

Product principle: one order queue, one kitchen workflow, one source of operational truth. Every order keeps its original channel for reporting and reconciliation.

---

## 2. Goals and success measures

| Goal | Measure / target |
|---|---|
| Order capture | At least 95% of orders are recorded in the POS. A manual phone order is entered in under 60 seconds by a trained user. |
| Kitchen visibility | An accepted order appears on the KDS within 5 seconds under normal connectivity. |
| Order accuracy | Modifiers and notes are captured as structured data, not free text only. Missing-item errors trend down (baseline set in pilot week 1). |
| Stock control | Recipe-based deduction for all menu items that have a recipe. Every stock change is auditable. |
| Owner visibility | Daily sales, order count, channel mix, cancellations, and low-stock list visible on the dashboard. |
| Usability | Core order actions work on a 390 px wide Android screen and a 1366 px wide laptop without horizontal scrolling. |
| Data safety | Daily automated backup. Restore tested before launch. Recovery point objective 24 hours (MVP); 1 hour target after launch. |

---

## 3. Scope

### 3.1 In scope (MVP and later phases)

- Unified order management across channels: PHONE, WHATSAPP, WALK_IN, ZOMATO, SWIGGY, OTHER.
- Manual order entry for all direct and aggregator orders where official integration is unavailable.
- Kitchen display system with live status and timers.
- Menu: categories, products, variants (size/portion), modifiers (add-ons, removals, preparation preferences), availability.
- Recipes (bill of materials) mapping menu items to ingredients.
- Ingredient inventory: stock on hand, movement ledger, wastage, expiry batches, reorder levels, adjustments.
- Suppliers, purchase orders, goods receipt.
- Billing: subtotal, discount, delivery fee, tax components, total, payments, split payments, refunds.
- Cash drawer: opening cash, cash sales, refunds, paid-outs, counted closing cash.
- Customer profiles for direct orders where contact details are captured.
- Staff accounts, roles, permissions, shift status, audit log.
- Dashboard, operational reports, CSV exports, printable receipts.
- Expenses (simple record, not accounting).

### 3.2 Out of scope

- AI assistant, predictive AI, automated forecasting, AI-generated recommendations.
- QR ordering, QR menus, customer self-service flows.
- Native iOS or Android apps. Use responsive web plus installable PWA.
- Full accounting or ERP, payroll, statutory filing (GST return filing is done by the accountant outside the system).
- In-house delivery fleet routing.
- Multi-branch, franchise controls, automated aggregator order sync (until access is approved and a separate package is scheduled).
- Telephony integration. Phone orders are punched in manually.
- Scraping or automating aggregator or messaging websites.

### 3.3 MVP (pilot launch scope)

MVP = Phases P1 to P4 (section 11), with the following exact contents:

1. Authentication, roles, permissions, audit log.
2. Business settings, operating hours, tax categories.
3. Menu setup with variants, modifiers, availability.
4. Manual order entry for Phone, WhatsApp, Walk-in, and Other sources, including aggregator manual fallback with the aggregator reference.
5. Unified order queue with filters, order detail, status changes, timeline.
6. KDS with live updates, timers, item completion, overdue highlighting.
7. Dispatch and pickup completion.
8. Billing, payment recording (cash, UPI, card, online/aggregator, split), discounts, refunds with limits.
9. Receipt printing via browser.
10. Ingredients, units, recipes, recipe-based deduction, wastage, expiry batches, adjustments, stock ledger.
11. Low-stock alerts on dashboard and purchasing list.
12. Suppliers, purchase orders, goods receipt (basic).
13. Cash drawer open, close, reconciliation.
14. Daily dashboard and core reports (sales, order count, channel mix, cancellations, low stock).
15. CSV exports for orders, sales, inventory, purchases.

Post-MVP (later packages): official Zomato/Swiggy API sync, QZ Tray silent printing, advanced profitability, supplier payments, advanced customer CRM, offline order entry.

---

## 4. Users, roles, and permissions

### 4.1 Roles

| Role | Responsibilities | Boundaries |
|---|---|---|
| Owner | Configuration, menu, prices, reports, users, financial review, refund approvals above limit | Full access. All sensitive actions logged. |
| Manager | Daily operations, orders, stock, purchases, reports, refunds up to the limit (D4), reopening or editing orders after preparation with reason | Cannot change ownership, security settings, or role of Owner. |
| Cashier / Order taker | Create and edit orders before preparation, take payments, print receipts, look up customers | No cost price, no supplier payments, no staff permissions, no inventory valuation. |
| Kitchen staff | View KDS, accept, start, mark items and orders prepared, see item notes | No sales totals, no price edits, no customer contact or financial data. |
| Dispatch staff | View ready orders, confirm handoff, mark delivered or picked up | No menu edits, no inventory valuation, no refunds. Sees customer phone and address only for delivery orders. |

### 4.2 Permission keys

These keys are the authorization vocabulary for all packages. Role-to-permission mapping is data, editable by Owner.

| Key | Meaning |
|---|---|
| `order.create` | Create orders from any source |
| `order.edit_pre_prep` | Edit an order before PREPARING |
| `order.edit_post_prep` | Edit an order from PREPARING onward (requires reason) |
| `order.cancel_pre_prep` | Cancel before PREPARING (reason required) |
| `order.cancel_post_prep` | Cancel from PREPARING onward (reason required, audited) |
| `order.reopen` | Move READY back to PREPARING |
| `order.view_financial` | See totals, payments, margins |
| `payment.record` | Record a payment |
| `refund.issue` | Issue refund up to the role's limit |
| `refund.issue_unlimited` | Issue refunds above the limit |
| `discount.apply` | Apply discount |
| `discount.override_max` | Apply discount above configured maximum |
| `price.override` | Change a line price at order time (audited) |
| `menu.view` / `menu.manage` | View / edit categories, products, variants, modifiers, prices |
| `recipe.manage` | Edit recipes and BOMs |
| `inventory.view` / `inventory.view_cost` | View stock / view unit cost and valuation |
| `inventory.adjust` | Record wastage, spoilage, corrections |
| `inventory.negative_override` | Allow stock to go negative (D3) |
| `purchase.manage` | Suppliers, purchase orders |
| `purchase.receive` | Record goods receipt |
| `kds.operate` | Use KDS status actions |
| `dispatch.operate` | Dispatch and completion actions |
| `customer.view_contact` | See phone and address |
| `customer.edit` | Edit customer profile |
| `cash.session` | Open, count, and close cash drawer |
| `cash.paid_out` | Record paid-out |
| `expense.manage` | Record expenses |
| `report.view` / `report.view_financial` | Operational reports / financial reports |
| `staff.manage` | Create users, assign roles, deactivate users |
| `settings.manage` | Business profile, tax, statuses, integrations, printers |
| `audit.view` | View audit log |
| `export.run` | Export CSV or PDF |

### 4.3 Default role-to-permission mapping

- **Owner:** all keys.
- **Manager:** all except `refund.issue_unlimited`, `staff.manage` (cannot change Owner), `settings.manage` (security and ownership settings only excluded; operational settings allowed), `audit.view` allowed.
- **Cashier:** `order.create`, `order.edit_pre_prep`, `order.cancel_pre_prep`, `payment.record`, `refund.issue` (within limit), `discount.apply`, `customer.view_contact`, `customer.edit`, `cash.session`, `report.view` (orders only).
- **Kitchen:** `kds.operate`.
- **Dispatch:** `dispatch.operate`, `customer.view_contact` (delivery orders only, enforced in query).

---

## 5. Core workflows

### 5.1 Order state machine

Canonical statuses (replaces v1.0 inconsistencies [L-06]):

```
NEW ──► ACCEPTED ──► PREPARING ──► READY ──► DISPATCHED ──► COMPLETED
 │          │            │  ▲        │
 │          │            │  └─reopen─┘ (order.reopen)
 ▼          ▼            ▼
CANCELLED  CANCELLED    CANCELLED (order.cancel_post_prep, reason required)
```

- **NEW:** order created, not yet accepted by kitchen.
- **ACCEPTED:** kitchen accepted. Stock deduction happens here (D1).
- **PREPARING:** preparation started. Timer runs from this moment.
- **READY:** all required items marked prepared.
- **DISPATCHED:** handed to rider, or picked up by customer. Label shown as "Dispatched / Picked up".
- **COMPLETED:** delivered or picked up and confirmed. Payment must be `PAID` for auto-completion; otherwise manager confirmation is required.
- **CANCELLED:** terminal. Stock restored per D2. Reason stored.

Every transition writes a row in `order_status_events` with actor, from, to, timestamp, and reason where required.

### 5.2 Manual phone order (and WhatsApp, Walk-in, Other)

1. Staff taps New order. Source defaults to the quick action used (Phone, WhatsApp, Walk-in). Other sources are selectable.
2. Staff enters customer name and phone. Phone is validated as an Indian mobile number when country code is +91; other formats accepted with country code.
3. Staff selects Delivery or Pickup. Delivery requires an address or a delivery-area selection.
4. Staff searches the menu, adds items, quantities, variants, modifiers, and item notes.
5. System shows subtotal, discount, delivery fee, tax components, and total.
6. Staff records payment state: UNPAID, PARTIAL, or PAID, with method(s) if collected.
7. Staff taps Create order. System assigns an order number, timestamps it, and writes the order in one transaction.
8. Order appears in the queue and on KDS as NEW.
9. Confirmation message sending is not assumed in MVP. The system offers browser print or copy-to-clipboard of the order summary.

Target: under 60 seconds for a trained user with a 10-item menu.

### 5.3 Aggregator order (Zomato, Swiggy)

- **Launch path (manual fallback):** staff uses the aggregator manual-entry form. Required: aggregator order reference, customer name, items, aggregator-reported total, aggregator commission percent or amount if known, and settlement status.
- **Post-MVP path:** official partner API delivers the order payload into the same queue. Requires written access approval.
- Channel, commission, settlement, and refund details are stored separately from direct sales and are reported separately.
- The system never scrapes or automates aggregator websites.

### 5.4 Kitchen execution and dispatch

- New orders appear in the NEW column.
- Kitchen accepts. Timer starts at PREPARING (kitchen presses Start) by default. Target time per order is configurable per category.
- Items can be marked individually prepared when the item has a station flag. Order becomes READY only when all required items are prepared.
- Dispatch marks DISPATCHED (picked up or handed to rider), then COMPLETED on confirmation.
- Edits after PREPARING require `order.edit_post_prep` and a reason, and are audited.
- Cancellation after PREPARING requires `order.cancel_post_prep` and a reason, and is audited.

### 5.5 Inventory and purchasing

- Menu items map to recipes. A recipe lists ingredient, quantity, unit, optional yield or wastage factor.
- On acceptance (D1), recipe quantities are deducted for each order line, one movement per ingredient per order, in the same transaction as the status change.
- Duplicate acceptance attempts do not deduct twice (status transition guard plus idempotency).
- Cancellation before PREPARING restores stock with a compensating movement (D2).
- Goods receipt increases stock with a movement linked to the goods receipt and its unit cost.
- Wastage, spoilage, expiry write-off, and manual correction are separate movement types with reason and user.
- Low stock: on-hand at or below reorder level → appears on dashboard and purchasing list.

---

## 6. Functional requirements

Requirement IDs from v1.0 are kept. New IDs are added where v1.0 had gaps.

### 6.1 Orders

| ID | Requirement | Priority |
|---|---|---|
| ORD-01 | Create an order manually with source, customer, fulfilment type, items, quantities, variants, modifiers, notes. | Must |
| ORD-02 | Generate a unique, human-readable order number (D11) and timestamp in UTC. | Must |
| ORD-03 | Support statuses NEW, ACCEPTED, PREPARING, READY, DISPATCHED, COMPLETED, CANCELLED (section 5.1). | Must |
| ORD-04 | Search and filter by order number, customer name, phone, channel, status, date range. | Must |
| ORD-05 | Store aggregator reference separately from internal order number. Unique per channel. | Must |
| ORD-06 | Record edits, cancellations, reopenings, and refunds with user, timestamp, and reason. | Must |
| ORD-07 | Order list shows an age indicator (minutes since received) and highlights orders past their target. | Must |
| ORD-08 | Idempotency key on order creation to prevent duplicates on slow connections. | Must |
| ORD-09 | Order list shows counts per status that match the filter results exactly. | Must |
| ORD-10 | Fulfilment type is PICKUP or DELIVERY. Delivery requires address or delivery area. | Must |
| ORD-11 | Order can be created with zero payment (UNPAID) and paid later. | Must |

### 6.2 Kitchen display

| ID | Requirement | Priority |
|---|---|---|
| KDS-01 | Show live tickets grouped by NEW, PREPARING, READY. | Must |
| KDS-02 | Show item quantity, variants, modifiers (highlighted), notes, channel, and elapsed time. | Must |
| KDS-03 | Configurable preparation target per category; overdue tickets highlighted by color and by an icon or text label, not color alone. | Should |
| KDS-04 | Item-level completion where the item is flagged for it. Order READY only when required items are complete. | Should |
| KDS-05 | Configurable sound alert for new orders, default off. Sound is never the only notification. | Must |
| KDS-06 | Connection state visible. If disconnected, show last successful sync time and a reconnect action. | Must |
| KDS-07 | Action buttons are at least 48 px tall with clear labels. | Must |

### 6.3 Menu and recipes

| ID | Requirement | Priority |
|---|---|---|
| MEN-01 | Manage categories, products, variants, add-ons, prices, tax category, availability. | Must |
| MEN-02 | Temporarily mark a product unavailable without deleting it. Unavailable items cannot be added to orders. | Must |
| MEN-03 | Modifier price changes are explicit, with an effective date. | Must |
| MEN-04 | Product has a SKU/code, optional image, and an active flag. | Must |
| REC-01 | Map products to ingredient recipes with quantity, unit, optional yield/waste factor, effective date. | Must |
| REC-02 | Recipe changes create a new recipe version. Past orders keep the cost snapshot. | Must |
| REC-03 | Show recipe cost estimate from current ingredient costs (requires `inventory.view_cost`). | Should |

### 6.4 Inventory

| ID | Requirement | Priority |
|---|---|---|
| INV-01 | Track stock on hand per ingredient and a full movement ledger. | Must |
| INV-02 | Deduct recipe ingredients on acceptance (D1). | Must |
| INV-03 | Support wastage, spoilage, expiry write-off, adjustment, and receipt entries with reason and user. | Must |
| INV-04 | Low-stock alerts using reorder levels. Status labels per D13. | Must |
| INV-05 | Expiry batches for perishable ingredients. Expiry optional for non-perishables. | Must |
| INV-06 | Unit conversion for common measures (kg↔g, litre↔ml, piece). Incompatible conversions rejected. | Must |
| INV-07 | Negative stock per D3. | Must |
| INV-08 | Ingredient detail shows movement ledger, supplier, batches, adjustments. | Must |

### 6.5 Purchasing

| ID | Requirement | Priority |
|---|---|---|
| PUR-01 | Maintain suppliers (active flag, never hard-deleted). | Must |
| PUR-02 | Create purchase orders from low-stock list or manually. | Must |
| PUR-03 | Record goods receipt: received quantity, unit, cost, supplier invoice reference, batch and expiry if perishable. | Must |
| PUR-04 | Goods receipt creates stock movements linked to the receipt. | Must |
| PUR-05 | Purchase history and supplier price history viewable. | Should |

### 6.6 Billing and payments

| ID | Requirement | Priority |
|---|---|---|
| BIL-01 | Calculate subtotal, discount (amount or percent), delivery fee, taxes (by component), total, in paise. | Must |
| BIL-02 | Record cash, UPI, card, online/aggregator, and split payments. | Must |
| BIL-03 | Payment state UNPAID, PARTIAL, PAID. Refunds tracked as separate ledger rows. | Must |
| BIL-04 | Refunds reference the original payment or a documented cash refund event. | Must |
| BIL-05 | Refund over the role limit (D4) requires owner approval, recorded in audit. | Must |
| BIL-06 | Issue invoice numbers per D12 when an order is PAID or on explicit request. | Must |
| BIL-07 | Tax configuration stored as components per tax category with effective dates (D5). | Must |

### 6.7 Reports and dashboard

| ID | Requirement | Priority |
|---|---|---|
| RPT-01 | Daily, weekly, monthly sales, order count, channel mix. | Must |
| RPT-02 | Item performance, cancellations with reasons, refunds. | Must |
| RPT-03 | Stock usage, wastage, low-stock report. | Must |
| RPT-04 | Cash reconciliation report per session. | Must |
| RPT-05 | CSV exports for orders, sales, inventory, purchases. | Must |
| RPT-06 | Dashboard KPI cards clickable to filtered views. | Should |

### 6.8 Staff and security

| ID | Requirement | Priority |
|---|---|---|
| SEC-01 | Role-based permissions enforced on server. | Must |
| SEC-02 | Audit log for sensitive actions (section 9.4). | Must |
| SEC-03 | No shared logins. Each person has their own account. | Must |
| SEC-04 | Deactivate users; deactivated users cannot sign in and their history remains. | Must |
| SEC-05 | Shift status: staff can mark on/off shift. Shown to Owner and Manager. | Should |

### 6.9 Customers

| ID | Requirement | Priority |
|---|---|---|
| CUS-01 | Create a customer from a direct order (name, phone, addresses). | Must |
| CUS-02 | Look up customers by phone during order entry. | Must |
| CUS-03 | Order history per customer for direct orders. | Must |
| CUS-04 | Customer notes. Privacy rules in section 9.3. | Should |

---

## 7. Screens and design direction

### 7.1 Visual direction

Warm neutral background, charcoal navigation, restrained autumn-rust accent (for primary actions), and clear status colors. High-contrast typography. Status is always shown with text and color together.

Status colors:

| Status | Color role |
|---|---|
| NEW | Rust accent |
| ACCEPTED / PREPARING | Amber |
| READY | Green |
| DISPATCHED / COMPLETED | Neutral grey |
| CANCELLED | Red, with strike-through on order number |
| Overdue | Red text + icon |

### 7.2 Screen list

| Screen | Key content |
|---|---|
| Overview | KPI cards (orders today, gross sales, orders in kitchen, low-stock count), order volume by hour, needs-attention list, recent orders |
| Orders | Status tabs with counts, channel and date filters, search, order cards, order detail drawer |
| New order | Source selector, customer block, fulfilment toggle, menu picker, order summary panel, payment state, notes, Create order |
| Kitchen display | Three columns (NEW, PREPARING, READY), ticket cards, timers, modifiers highlighted |
| Menu & recipes | Categories, products, variants, modifiers, availability toggle, recipe editor |
| Inventory | Ingredient table: name, on hand, unit, reorder level, status, action |
| Purchases | Suppliers, purchase orders, goods receipt form |
| Customers | Search, profile, order history |
| Reports | Report picker, date range, export |
| Cash | Session open, sales, refunds, paid-outs, count, close |
| Staff & roles | Users, roles, permissions, shift status, audit log |
| Settings | Business profile, invoice identity, tax categories, order statuses, targets, printers, integrations, operating hours |

### 7.3 Mock data consistency rule

The v1.0 mockups contain conflicting sample data [L-15]. For any demo, screenshot, or seed data:

- Each order number maps to exactly one channel, customer, amount, and status across all screens.
- Item counts match the sum of quantities in the order.
- Inventory status labels follow D13.
- Seed data is generated from one fixture file (`seed/demo-orders.json`), not typed by hand.

---

## 8. Business rules

1. An order must have at least one valid, available item before it can be created.
2. Order source is mandatory and must be one of the configured channels.
3. Every order has a `created_by` user. Orders entered on behalf of an aggregator still record who entered them.
4. Delivery orders require an address or delivery area. Pickup orders do not.
5. An order cannot be READY until all required items are prepared, if item-level KDS is enabled for that item.
6. COMPLETED and CANCELLED orders cannot be edited except through the authorized correction workflow (reason required, audited).
7. Refunds reference an original payment or a documented cash refund event.
8. Stock deduction and restoration follow D1 and D2 and are consistent: no order can deduct stock twice or restore it twice.
9. Historical prices, tax, and recipe cost snapshots never change after menu or recipe updates.
10. Discounts above the configured maximum require `discount.override_max`.
11. Cash sessions: one open session per till at a time. Closing requires a counted amount.
12. Invoice numbers are gap-free within a financial year. Voided invoices are kept with status VOID, never deleted.

---

## 9. Non-functional requirements

### 9.1 Performance
- Order list and dashboard load within 2 seconds on a typical broadband connection (measured at p75).
- KDS update latency within 5 seconds under normal connectivity.
- Order creation completes within 2 seconds at p95.

### 9.2 Availability and resilience
- 99.5% monthly availability after launch, excluding announced maintenance.
- Connection loss: unsaved drafts are preserved in browser storage and restored on reload. Connection status is always visible.
- Offline order entry is out of MVP (D6).

### 9.3 Privacy and data protection (India)
- Collect only the customer data needed for fulfilment, invoicing, and support.
- Phone and address visible only to roles that need them (section 4.1).
- Retention and anonymization per D7.
- The business must record the lawful basis and notice given to customers for storing contact details. The product provides a configurable notice text. Legal review by the business is required before launch. This is not legal advice.
- Access to customer data is audited when exported.

### 9.4 Auditability (mandatory audit events)
Write an audit record with actor, timestamp, entity, before/after values, and reason for: refunds, cancellations (any stage), edits after PREPARING, price overrides, discount overrides, stock adjustments, negative-stock overrides, role changes, permission changes, user creation and deactivation, settings changes to tax or invoice identity, cash session close with variance, data export.

### 9.5 Security
- HTTPS only. HSTS enabled.
- Managed authentication (Supabase Auth). Passwords never stored in application tables.
- Session timeout after 12 hours of inactivity on desktop; 30 days on a trusted Android device with re-auth for sensitive actions.
- Least-privilege defaults. No shared accounts.
- Rate limiting on sign-in.
- Secrets in environment variables only.

### 9.6 Responsive design
- Desktop-first manager pages.
- Android layouts at 360 px to 430 px width, no horizontal scroll on core flows.
- KDS optimized for landscape at 1280 px or larger, touch-friendly.

### 9.7 Accessibility
- WCAG 2.1 AA contrast.
- Visible focus states.
- Labels on all inputs.
- Core workflows operable by keyboard on desktop.

### 9.8 Backup and recovery
- Automated daily database backup (managed provider) with 7-day retention minimum.
- Restore procedure tested once in staging before launch and recorded in the runbook.
- RPO 24 hours (MVP), RTO 4 hours (MVP).

### 9.9 Localization and formats
- Currency: INR, displayed as ₹ with Indian digit grouping (1,23,456.00).
- Time: displayed in Asia/Kolkata (IST), 12-hour format for staff.
- Phone: +91 default country code.
- Language: English at launch. Strings in a resource file for later localization.

---

## 10. Tax and invoicing

- Tax categories are data. Each category has components (for example CGST, SGST, IGST, or a single combined component), rates, and effective-from dates. Rates are entered by the owner after accountant confirmation (D5).
- Each product has an HSN/SAC code field (optional until accountant confirms).
- Invoices show: business name, address, GSTIN if registered, invoice number (D12), date and time (IST), customer name if given, items with HSN, taxable value, tax components, total, payment status.
- Place-of-supply and GST treatment for cloud kitchens and aggregator sales are decided by the accountant. The system stores the decision as configuration and does not hard-code it.
- The system does not file returns.

---

## 11. Integrations and hardware

| Area | Requirement and decision |
|---|---|
| Zomato / Swiggy | Official partner API only where access is approved. MVP uses manual-entry fallback (section 5.3). Do not scrape. |
| WhatsApp | MVP captures orders entered by staff after receiving WhatsApp messages or calls. No automated WhatsApp messaging in MVP. |
| Phone | No telephony integration. Manual punch-in. |
| Receipt printer | Browser print in MVP (D8). Validate the actual model, paper width (58 mm or 80 mm), and driver on the target Windows machine before launch. |
| Cash drawer | Optional. Usually triggered by the receipt printer. Validate on pilot hardware. |
| KDS display | Browser on a landscape monitor or tablet. Auto-start full screen. Power and sleep settings documented. |
| Network | Stable internet recommended. Reconnect handling and draft preservation required. |
| Exports | CSV for sales, orders, inventory, purchases. PDF or printable HTML for receipts and reports. |

---

## 12. Open decisions

Defaults apply until the owner changes them. Changes must be recorded here and in the rectification log.

| # | Decision | Default (see 00-START-HERE.md) | Owner to confirm by |
|---|---|---|---|
| D1 | Stock deduction timing | On ACCEPTED | Phase 0 |
| D2 | Restore after cancellation | Full before PREPARING; none after | Phase 0 |
| D3 | Negative stock | Warn; manager override logged | Phase 0 |
| D4 | Manager refund limit | ₹500 | Phase 0 |
| D5 | Tax rates and components | Owner enters after accountant review | Before launch |
| D6 | Offline mode | Not in MVP; drafts preserved | Phase 0 |
| D7 | Customer data retention | Anonymize inactive contacts after 24 months | Before launch |
| D8 | Printing approach | Browser print at launch | Printer validation |
| D9 | Aggregator integration | Manual fallback; API later | Ongoing |
| D10 | Delivery model | Pickup and own-delivery; aggregator delivery recorded as channel | Phase 0 |
| D11 | Order number format | AR-{sequence} | Set |
| D12 | Invoice numbering | Gap-free per financial year | Before launch |
| D13 | Stock status labels | Healthy, Low, Out, Expiring | Set |

---

## 13. Delivery plan and exit gates

| Phase | Deliverables | Exit gate |
|---|---|---|
| P0 Discovery & validation | Confirm menu, recipes, taxes (with accountant), channels, hardware, printer, roles, aggregator access, opening stock. Decide D1–D10. | Signed-off workflows and data templates. Decisions recorded. |
| P1 POS foundation | Auth, roles, permissions, audit log, settings, menu, customers, manual order entry (all sources), unified order queue, order detail, basic billing and payment recording. | A phone order can be created in under 60 seconds and tracked end to end in test. |
| P2 Kitchen & dispatch | KDS, live updates, timers, item completion, READY, DISPATCHED, COMPLETED, Android dispatch screen, reconnect state. | A test shift of 50 simulated orders completes with no lost tickets; KDS latency under 5 seconds. |
| P3 Inventory core | Ingredients, units, recipes, deduction on acceptance, wastage, expiry batches, adjustments, ledger, low-stock alerts. | Test recipes reconcile: stock movements equal expected consumption for 100 test orders. |
| P4 Purchasing, reporting & cash | Suppliers, POs, goods receipt, dashboard, reports, CSV exports, cash sessions, refunds with limits, invoice numbering, printing. | Owner validates reports against a day of sample data to the rupee. Cash session reconciles. |
| P5 Pilot & launch | Seed data, staff training, parallel run for at least 5 operating days, bug fixes, backup restore test, go-live checklist. | Pilot sign-off and rollback plan approved. |

---

## 14. Risks and dependencies

| Risk | Mitigation | Owner |
|---|---|---|
| Aggregator API access | Confirm access before estimating integration. Manual fallback is the launch path. | Owner |
| Recipe accuracy | Kitchen lead validates quantities and units. Start with top 10 selling items. | Kitchen lead |
| Stock deduction policy | D1 and D2 decided in P0. | Owner |
| Tax and invoice rules | Accountant confirms GST treatment, invoice fields, record retention. | Accountant |
| Printer compatibility | Test on the actual Windows device, printer model, driver, and paper width. | Ops |
| Internet outage | Draft preservation; connection status; decision D6 revisited after pilot data. | Tech lead |
| Customer data handling | Access rules (section 9.3), retention (D7), legal notice review. | Owner |
| Delivery workflow | Confirm delivery model (D10) and statuses before P2. | Owner |
| Scope creep into AI or QR | Section 3.2 is binding. Requests go to the backlog, not into current packages. | Product owner |

---

## 15. Launch checklist

- Business profile, operating hours, invoice identity, tax configuration reviewed by accountant.
- Menu, prices, categories, variants, modifiers loaded and verified.
- Recipes and units checked by kitchen lead for the top-selling dishes.
- Staff accounts created with least-privilege roles. No shared logins.
- Windows browser and Android devices tested on the actual kitchen network.
- Receipt printer and paper width tested.
- KDS placement, audio level, and power settings tested.
- Zomato and Swiggy integration status confirmed. Manual fallback trained.
- Opening stock counted. Supplier list and reorder levels loaded.
- Daily close, cash reconciliation, refund, and cancellation procedures written down.
- Backup and restore tested. Support contact and incident process documented.
- Customer notice text reviewed.

---

## 16. Assumptions

- Single kitchen location.
- Owner has an operating GST or non-GST setup decided by the accountant.
- Internet is available at the kitchen; offline is not part of MVP.
- Aggregator and messaging APIs and receipt hardware are external dependencies, validated before the relevant package starts.
- Screens in v1.0 are mockups for discussion, not pixel-perfect specifications.

---

## 17. MVP definition (summary)

Pilot-ready MVP = P1 to P4, containing: authentication and roles; menu; manual order entry for phone, WhatsApp, walk-in, and aggregator fallback; unified queue; KDS with dispatch; payment recording and refunds within limits; browser receipt printing; core inventory with recipe deduction, wastage, and low-stock alerts; basic purchasing and goods receipt; cash sessions; daily dashboard, core reports, and CSV exports.

Not in MVP: official aggregator sync, silent printing, offline entry, advanced CRM, profitability analysis, supplier payments, multi-branch.

END OF DOCUMENT
