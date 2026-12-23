# Changelog — Autumn Room POS

All notable milestones are recorded per work package leading up to the local pilot candidate tag `v0.1.0-pilot-candidate`, plus subsequent local security maintenance.

## Unreleased (local security maintenance) — 2026-12-24

- Added `"pnpm": { "overrides": { "postcss": ">=8.5.18" } }` (resolving `postcss@8.5.35` across all paths and eliminating both high and both moderate PostCSS advisories; 2 moderate findings remain) and saved the baseline audit report (`docs/audit/2026-12-24-baseline.txt`, `DEC-50`).

## v0.1.0-pilot-candidate (WP-20) — 2026-12-24

- Added deterministic `seed/demo-orders.json` and idempotent loader, 10-scenario PRD acceptance E2E suite (`DEC-47`), Node.js local load test (`DEC-48`), parallel-run CSV reconciliation script, pilot checklist, 5 role-scoped training guides with permission tests, and `purchasing.spec.ts` stability fixes (`DEC-49`).

## WP-19 — 2026-12-24

- Added security headers, RLS on 10 tables (20 policies), shared Postgres `rate_limits` (`DEC-04`/`DEC-06`/`DEC-21`), D7 retention anonymization & 24h idempotency purge (`pg_cron` + standalone SQL, `DEC-44`/`DEC-45`), logger redaction, CI high-severity audit, re-auth prompts, restore runbook, and local restore drill (`DEC-46`, 363 ms RTO).

## WP-18 — 2026-12-23 to 2026-12-24

- Added web app manifest, icons, Serwist service worker with strict API/business-data cache exclusions (`reloadOnOnline: false`), `/offline`, `/install`, shared IndexedDB drafts with explicit Restore/Discard, global `ConnectionProvider`, and offline write-blocking (`DEC-43`).

## WP-17 — 2026-12-23

- Added `till_printer_settings` (replacing temporary print width query/localStorage, `DEC-27`/`DEC-41`), DB override for `AGGREGATOR_API_ENABLED` (`DEC-42`), and `/settings/printers`, `/settings/statuses`, `/settings/integrations`, and `/settings/feature-flags` UI.

## WP-16 — 2026-12-23

- Added staff/roles/shift-status/audit services, APIs, and `/staff` + `/audit` UI with DEC-03 role boundaries, live session rejection on deactivation, Owner-only system role permission editing (`DEC-40`), and self-service shift toggle.

## WP-15 — 2026-12-23

- Added `cash_sessions`, append-only `cash_movements`, `expenses`, `v_cash_session_summary`, automatic CASH session linking (`DEC-26` resolved), paid-out limit guard (`DEC-37`), variance-reason close enforcement (`DEC-38`/`DEC-39`), and `/cash`, `/reports/cash`, `/print/cash-close` UI.

## WP-14 — 2026-12-23

- Added `v_daily_sales_ist` (strict `Asia/Kolkata` boundary, `DEC-36`), performance indexes, reporting service, audited CSV exports, inline SVG hourly chart (`DEC-35`), printable `/print/report` (`DEC-34`), and `/dashboard` + `/reports` UI.

## WP-13 — 2026-12-23

- Added `suppliers`, `purchase_orders`, `purchase_order_items`, `goods_receipts`, append-only `goods_receipt_items` (`DEC-33`), PO sequence, `DEC-29` supplier FK, cost columns (`DEC-32`), low-stock PO pre-fill, perishable expiry checks, and `/purchasing` UI.

## WP-12 — 2026-12-23

- Added `ingredients`, `unit_conversions`, versioned `recipes`/`recipe_items`, `ingredient_batches`, append-only `stock_movements`, `ingredient_stock`, `v_stock_status`, `DEC-07`/`DEC-13` FKs, `onOrderAccepted` deduction (`DEC-30`), D2 cancel restore, negative-stock override (`DEC-31`), and `/inventory` + `/recipes` UI.

## WP-11 — 2026-12-23

- Added browser-print `/print/receipt/[orderId]` (58 mm/80 mm CSS), `/print/kitchen/[orderId]` (no prices or contacts), `/print/test`, print API authorization (`DEC-28`), temporary width helper (later replaced in WP-17, `DEC-27`), and `docs/printer-validation.md`.

## WP-10 — 2026-12-22 to 2026-12-23

- Added append-only `payments` and `refunds`, gap-free FY `invoices` (`DEC-15`/`DEC-18` resolved), split payments, idempotent money writes, refund limits/owner approval, discount caps/overrides, and billing panels on order detail (`cash_session_id` deferred to WP-15, `DEC-26`).

## WP-09 — 2026-12-22

- Added `v_kds_tickets`, KDS/dispatch services, item-completion and unpaid-completion override guards (`DEC-24`/`DEC-25`), landscape 3-column `/kds` board (48 px+ buttons, optional sound toggle, 5s polling fallback), and mobile `/dispatch` screen.

## WP-08 — 2026-12-22

- Granted `order.view_financial` to Cashier (`DEC-22`), added `AGGREGATOR_API_ENABLED` flag (default `false`, `DEC-23`), Zomato/Swiggy manual-entry flow with basis-point commissions and DB duplicate lookup, and `scripts/check-no-aggregator-calls.mjs`.

## WP-07 — 2026-12-22

- Added `v_order_list` view and Realtime publication (`DEC-21`), unified `/orders` queue with exact status tab counts, IST/channel/phone filters, overdue text highlights, desktop drawer & mobile detail page, role-based financial/contact redaction (`DEC-20`), and 10s polling fallback.

## WP-06 — 2026-12-22

- Added shared order pricing preview/server engine, `/orders/new` responsive two-column UI for Phone/WhatsApp/Walk-in/Other, IndexedDB 3s draft preservation, session idempotency key, confirmation screen (`DEC-18`), and E2E sign-in wait follow-up (`DEC-19`).

## WP-05 — 2026-12-22

- Added `orders`, `order_items`, `order_item_modifiers`, append-only `order_status_events`, `order_number_seq`, `aggregator_orders`, status transition trigger (`DEC-16`), `createOrder`/`transitionOrder`/`editOrder`/`onOrderAccepted` hook, stubbed correction workflow (`DEC-17`), and replaced WP-04 history stub (`DEC-12`).

## WP-04 — 2026-12-22

- Added `customers`, `customer_addresses`, `delivery_areas`, E.164 phone normalizer (`+91`), server-side contact masking (`DEC-11`), logger phone/address redaction, retention dry-run query (`DEC-12`), and customer/delivery-area UI.

## WP-03 — 2026-12-22

- Added `products`, `product_variants`, `modifier_groups`, effective-dated versioned `modifiers` (`DEC-08`), `product_modifier_groups`, duplicate SKU guard, availability check, deactivate-only menu UI (`DEC-10`), and skipped image upload (`DEC-09`).

## WP-02 — 2026-12-22

- Added `business_settings`, `operating_hours`, `order_targets`, `tax_categories`, `tax_rates` (`btree_gist` overlap exclusion), `invoice_sequences`, integer paise & round-half-up `calculateTax()`, DEC-03 Manager scope, DEC-05 trusted Android 30-day session flag, and audited Settings/Tax UI.

## WP-01 — 2026-12-22

- Added `businesses`, `users`, `roles`, `permissions`, `role_permissions`, append-only `audit_logs`, `idempotency_keys`, idempotent PRD 4.2/4.3 seeding, Supabase Auth sign-in/out, `requirePermission()`, transactional `writeAudit()`, idempotency helper, rate limiting (`DEC-04`), re-auth dialog, and sign-in/not-authorized pages.

## WP-00 — 2026-12-22

- Initialized Next.js 15 App Router, TypeScript strict, Tailwind v4, pnpm, ESLint, Prettier, Vitest, Playwright (desktop & Android), Drizzle baseline migration (`DEC-01`), local Supabase stack (`ENV-01`–`ENV-03`), disabled Sentry wiring (`DEC-02`), GitHub Actions CI, and `/health` endpoint.
