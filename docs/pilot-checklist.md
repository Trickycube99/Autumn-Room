# Autumn Room POS — Pilot Launch Checklist (PRD §15)

Status: **Pilot candidate (`v0.1.0-pilot-candidate`) — NOT READY FOR LIVE TRAFFIC** until every open owner/ops item below is signed off.

> **Important:** Automated software items checked below were verified locally during `WP-00`–`WP-20`. Every business, legal, tax, and physical-hardware decision remains **OPEN (`[ ]`)** and **blocks go-live**.

## 1. Open Owner, Accountant & Hardware Decisions (BLOCKING GO-LIVE)

- [ ] **D4 — Manager refund limit (default ₹500 / 50,000 paise):** Owner confirms limit and paid-out limit (`business_settings.manager_refund_limit_paise`, `cash_paid_out_limit_paise`).
  - Checked item: Manager refund limit & approval workflow
  - Sign-off name: ______________________  Date: __________
- [ ] **D5 — Tax rates, GST components & HSN/SAC codes:** Accountant confirms CGST/SGST/IGST rates, effective dates, place-of-supply treatment, and HSN codes.
  - Checked item: Tax configuration & aggregator GST treatment
  - Sign-off name: ______________________  Date: __________
- [ ] **D7 — Customer data retention & notice text:** Owner/legal reviews retention period (default 24 months) and `business_settings.customer_notice_text` (not legal advice).
  - Checked item: Retention months & customer privacy notice wording
  - Sign-off name: ______________________  Date: __________
- [ ] **D12 — Invoice numbering & business identity:** Accountant confirms legal name, address, GSTIN (if registered), invoice prefix, and FY gap-free sequence start.
  - Checked item: Invoice identity & financial-year sequence
  - Sign-off name: ______________________  Date: __________
- [ ] **Physical receipt printer test (`docs/printer-validation.md`):** Validate actual Windows machine, printer model, driver, 58 mm / 80 mm paper width, margins, and auto-cut.
  - Checked item: Printed 58 mm / 80 mm test receipt & kitchen ticket
  - Sign-off name: ______________________  Date: __________

## 2. Launch Checklist (PRD §15)

- [ ] Business profile, operating hours, invoice identity, and tax configuration reviewed by accountant.
  - Sign-off name: ______________________  Date: __________
- [ ] Production menu, prices, categories, variants, and modifiers loaded and verified (demo data cleared before launch).
  - Sign-off name: ______________________  Date: __________
- [ ] Recipes and units checked by kitchen lead for the top-selling dishes.
  - Sign-off name: ______________________  Date: __________
- [ ] Staff accounts created with least-privilege roles. No shared logins (`SEC-03`).
  - Sign-off name: ______________________  Date: __________
- [ ] Windows browser and Android devices tested on the actual kitchen network.
  - Sign-off name: ______________________  Date: __________
- [ ] Receipt printer and paper width tested on live hardware (`docs/printer-validation.md`).
  - Sign-off name: ______________________  Date: __________
- [ ] KDS placement, audio level, full-screen auto-start, and power/sleep settings tested.
  - Sign-off name: ______________________  Date: __________
- [ ] Zomato and Swiggy integration status confirmed (`AGGREGATOR_API_ENABLED = false`; manual fallback trained).
  - Sign-off name: ______________________  Date: __________
- [ ] Opening stock counted; supplier list and reorder levels loaded.
  - Sign-off name: ______________________  Date: __________
- [ ] Daily close, cash reconciliation, refund, and cancellation procedures written down and walked through with staff.
  - Sign-off name: ______________________  Date: __________
- [ ] Managed production daily backup & restore tested (local drill completed in WP-19 at 363 ms RTO; production cloud drill pending).
  - Sign-off name: ______________________  Date: __________
- [ ] Customer notice text reviewed by business/legal.
  - Sign-off name: ______________________  Date: __________
- [ ] Parallel run completed for at least **5 operating days** using `scripts/reconcile-parallel-run.ts` with zero unexplained variance.
  - Sign-off name: ______________________  Date: __________

## 3. Software Readiness Verified Locally (Automated / Pre-Pilot)

- [x] Role-based permissions, audit logging, and idempotency keys verified (`WP-01`, `WP-16`, `WP-19`, `WP-20`).
  - Verified by: Automated Vitest + Playwright suite  Date: 2026-12-24
- [x] Integer paise math, effective-dated tax overlap guard, and `v_daily_sales_ist` IST boundaries verified (`WP-02`, `WP-14`).
  - Verified by: Automated Vitest suite  Date: 2026-12-24
- [x] Append-only ledger triggers enforced on `payments`, `refunds`, `cash_movements`, `stock_movements`, `order_status_events`, `audit_logs`, and `goods_receipt_items` (`WP-01`–`WP-15`).
  - Verified by: Automated Postgres integration tests  Date: 2026-12-24
- [x] RLS enabled on 10 sensitive tables and cross-business/contact isolation tested (`WP-19`).
  - Verified by: `tests/integration/security-rls-and-maintenance.test.ts`  Date: 2026-12-24
- [x] Local backup/restore drill completed (`scripts/restore-drill.ps1`, `docs/runbook-restore.md`, `DEC-46`).
  - Verified by: Local drill (363 ms RTO, 127.7 KiB dump)  Date: 2026-12-24
- [x] No aggregator domain scraping/calls (`scripts/check-no-aggregator-calls.mjs`, `AGGREGATOR_API_ENABLED = false`).
  - Verified by: Automated CI script  Date: 2026-12-24
- [x] PWA installability (`Lighthouse PWA = 100/100`), offline shell, draft recovery, and API cache exclusions verified (`WP-18`).
  - Verified by: Automated Lighthouse + Playwright suite  Date: 2026-12-24
