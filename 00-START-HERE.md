# Autumn Room POS & Operations Platform: Agent Build Pack

Version 1.1 (revised from PRD v1.0 dated 22 Dec 2026). Prepared 22 Dec 2026.

## What is in this pack

| File | Purpose | Read by |
|---|---|---|
| 00-START-HERE.md | This index, build rules, agent prompt template, open-decision defaults | Everyone, first |
| 01-rectified-prd.md | The corrected, complete product requirements (v1.1) | Product owner, all agents |
| 02-rectification-log.md | Every error, gap, and contradiction found in v1.0 and how it was resolved | Product owner, reviewers |
| 03-tech-stack.md | Chosen stack, rationale, rejected alternatives, versions, hosting | Tech lead, all agents |
| 04-data-model.md | Complete relational schema (PostgreSQL) with constraints and indexes | Backend and DB agents |
| 05-agent-work-packages.md | 21 self-contained work packages (WP-00 to WP-20) with acceptance tests | Implementation agents |

## Reading order

1. 01-rectified-prd.md (what the product must do)
2. 03-tech-stack.md (how it is built)
3. 04-data-model.md (where the data lives)
4. 05-agent-work-packages.md (what to build, in what order)
5. 02-rectification-log.md (why the requirements differ from v1.0)

## Non-negotiable build rules (apply to every work package)

1. **Money is integer paise.** Store and compute all currency as `bigint` paise (1 INR = 100 paise). Never use floating-point. Format for display only.
2. **Time is UTC in storage, IST in display.** All timestamps are `timestamptz`. Display in Asia/Kolkata.
3. **No silent stock edits.** Every change to stock quantity writes a row to `stock_movements`. Stock totals are derived from the ledger or updated only in the same transaction as a movement row.
4. **No hard deletes of business records.** Menu items, staff, suppliers, and customers are deactivated. Orders, payments, and movements are append-only.
5. **Payments and refunds are ledger events.** Never overwrite a payment to represent a refund.
6. **Historical snapshots.** Order lines copy product name, price, tax, and modifier values at order time. Recipe changes never rewrite past cost snapshots.
7. **Server-side authorization.** Every mutation checks the permission key on the server. Hiding a button is not authorization.
8. **Audit sensitive actions.** Refunds, cancellations after preparation, price overrides, stock adjustments, role changes, and permission changes write to `audit_logs` with actor, timestamp, before/after JSON, and reason.
9. **Idempotent writes.** Order creation, payment recording, and refunds accept an `Idempotency-Key` header and return the original result on replay.
10. **No out-of-scope features.** No AI features, no QR ordering, no customer self-service, no native mobile apps, no scraping of aggregator websites, no payroll, no accounting/ERP.
11. **Respect the mock screens as design direction only.** The screenshots in v1.0 are mockups. Use the rules in 01-rectified-prd.md section 7 for data consistency.

## Definition of done (every work package)

- Code is in the repo, passes `pnpm lint`, `pnpm typecheck`, and `pnpm test`.
- New server logic has unit tests. New user flows have at least one Playwright test at 390 px (Android) and 1366 px (Windows laptop) widths.
- Migrations are committed and apply cleanly to an empty database and to the seed database.
- Permissions are enforced on the server, with a test that a disallowed role receives 403.
- Audit entries are written for every sensitive action listed in the package.
- The package's acceptance checklist is ticked in the PR description.
- No TODOs remain that contradict 01-rectified-prd.md. Open questions go to the decision log, not into code guesses.

## Agent prompt template

Paste this at the start of each agent session, then append the package text.

```
You are implementing one work package of the Autumn Room POS platform.

Authoritative sources, in priority order:
1. 01-rectified-prd.md (requirements)
2. 04-data-model.md (schema)
3. 03-tech-stack.md (stack and conventions)
4. 00-START-HERE.md (build rules)
5. The work package below

Rules:
- Do only the scope of this package. Do not build features from other packages.
- If a requirement is ambiguous, apply the default in 00-START-HERE.md section "Open decision defaults". If no default exists, stop and write the question in DECISIONS.md. Do not guess silently.
- Money is integer paise. Never use floats for money.
- Every stock change creates a stock_movements row in the same transaction.
- Every sensitive action writes an audit_logs row.
- Run lint, typecheck, and tests before reporting done.
- Report: files changed, migrations added, tests run and results, acceptance checklist status, open questions.

Work package:
<paste WP-XX text from 05-agent-work-packages.md>
```

## Open decision defaults

These were open in v1.0. The defaults below are what agents implement now. The business owner can override them by changing 01-rectified-prd.md section 12 and noting the change in the log.

| # | Decision | Default used |
|---|---|---|
| D1 | When stock is deducted | On order acceptance (status ACCEPTED) |
| D2 | Stock restore after cancellation | Full restore if cancelled before PREPARING. After PREPARING, no automatic restore. Manager records a return or waste with reason. |
| D3 | Negative stock | Warn and allow only with manager override, logged in audit |
| D4 | Manager refund limit | ₹500 per refund. Above that needs Owner approval. Configurable. |
| D5 | Tax rates | Stored per tax category with effective dates. Rates entered by owner after accountant review. Nothing is hard-coded. |
| D6 | Offline mode | Not in MVP. Unsaved drafts preserved in browser storage. Connection state shown. |
| D7 | Customer data retention | Inactive customer contact data anonymized after 24 months without orders. Order records keep only the minimum needed for tax. |
| D8 | Printing | Browser print (A4 and 80 mm CSS) at launch. QZ Tray silent ESC/POS printing added in P4 only if the pilot printer is validated. |
| D9 | Aggregator integration | Manual-entry fallback is the launch path. Official API integration is a later package, gated on access approval. |
| D10 | Delivery model | Pickup and own-delivery supported. Aggregator delivery is recorded as channel, not dispatched by the system. |
| D11 | Order number format | `AR-` followed by a sequential integer that never resets and is never reused. |
| D12 | Invoice number | Separate, gap-free sequence per financial year, for example `AR/2026-27/000001`. Only issued on payment completion or on request. |
| D13 | Stock status labels | Healthy, Low (on hand at or below reorder level), Out (zero or below), Expiring (batch expiry within 3 days). Replaces the mixed labels in v1.0 mockups. |
