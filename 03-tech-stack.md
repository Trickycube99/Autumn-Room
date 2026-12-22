# Technology Stack Decision

## 1. Recommendation at a glance

| Layer | Choice |
|---|---|
| Language | TypeScript (strict) end to end |
| Runtime | Node.js 22 LTS |
| Web framework | Next.js 15 (App Router), React 19 |
| Styling and UI | Tailwind CSS v4, shadcn/ui (Radix primitives) |
| Client data | TanStack Query v5 |
| Forms | React Hook Form with Zod resolvers |
| Validation | Zod (shared between client and server) |
| Database | PostgreSQL 16 or later, managed via Supabase (Mumbai region if available) |
| ORM and migrations | Drizzle ORM with SQL migrations committed to the repo |
| Auth | Supabase Auth (email and password for staff; MFA optional for owner) |
| Authorization | Application-level RBAC via permission keys, checked on the server. Row Level Security on customer and financial tables as a second layer. |
| Realtime | Supabase Realtime (Postgres changes) for orders and KDS, with 5-second polling fallback |
| PWA | Serwist (service worker for app shell and static assets) |
| Local draft storage | IndexedDB via idb-keyval |
| Charts | Recharts |
| Receipts and printing | Print-optimized HTML and CSS (58 mm and 80 mm), browser print. QZ Tray later, if validated. |
| PDF and exports | CSV server-side. PDF via Playwright print-to-PDF of a print route, or @react-pdf/renderer if no browser is available on the host. |
| Background jobs | Supabase pg_cron for scheduled jobs (daily backup export, retention cleanup, low-stock digest). No separate queue at this scale. |
| Hosting (app) | Vercel, Mumbai region (bom1) |
| Hosting (DB) | Supabase Postgres, Mumbai region (ap-south-1) if available at project creation; otherwise nearest available with latency checked from the kitchen |
| Error monitoring | Sentry (browser and server) |
| Logs | Platform logs plus structured JSON logs from route handlers |
| Testing | Vitest (unit and integration), Playwright (end to end at 390 px and 1366 px), pgTAP or Vitest against a test Postgres for DB constraints |
| CI | GitHub Actions: lint, typecheck, test, build, migration check on every PR |
| Package manager | pnpm |
| Repo layout | Single repository, one Next.js app, with `packages/` only if a second deployable appears |

Versions: use the current stable release of each at project start and pin them in the lockfile. The names above are the choices; the exact patch versions are not specified here.

## 2. Why this stack

**Requirement fit.** The product is a responsive web app, desktop-first, installable on Android, with a near-real-time kitchen display. Next.js on React gives one codebase for manager screens, the KDS, and the Android screens. A PWA meets the "installable web app" requirement without native apps.

**Scale fit.** At 50–100 orders per day and 3–5 concurrent users, the system is tiny by web standards. Managed Postgres, a single app deployment, and Supabase Realtime are more than enough. There is no need for microservices, Kafka, or Kubernetes. Choosing them would add cost and failure modes with no benefit.

**Correctness fit.** The hardest requirements are money arithmetic, append-only ledgers, transactional stock movements, and idempotent writes. PostgreSQL handles these natively: transactions, constraints, check constraints on paise, exclusion of overlapping effective-dated rows, and triggers for append-only tables. Drizzle keeps SQL visible, so transaction boundaries and constraints are explicit rather than hidden behind an ORM abstraction.

**Realtime fit.** The 5-second KDS requirement is met by Postgres change events from Supabase Realtime, with a polling fallback that makes the KDS resilient to a dropped socket. The KDS reconnect state (KDS-06) is built on the connection status of this channel.

**Team and agent fit.** TypeScript end to end, a single framework, shadcn/ui components, and Drizzle schema files give AI implementation agents strong, verifiable conventions. Type errors and failing tests catch most agent mistakes before they reach the kitchen.

**Cost fit.** Free or low-cost tiers cover development. A paid tier for production is in the tens of dollars per month at this volume. No per-seat licensing.

**Indian deployment.** Mumbai regions for both app and database keep round-trip latency low for the kitchen. Confirm availability at project creation.

## 3. Alternatives considered

| Option | Strengths | Why not chosen |
|---|---|---|
| Laravel + Inertia (or Livewire) + MySQL | Mature, cheap hosting, strong admin tooling | Money and ledger constraints are better in Postgres. Realtime KDS needs more custom work. Fewer AI-agent-friendly conventions for a React-style UI. |
| Django + HTMX + PostgreSQL | Excellent for CRUD and admin; good data integrity | Android PWA and realtime KDS need more custom JavaScript anyway. Two languages in the front end would be avoided. |
| NestJS API + separate React SPA | Clear separation, strong structure | Two deployables and two type-sharing setups for a small team. Overhead not justified at this scale. |
| Firebase (Firestore + Auth + Hosting) | Realtime built in, simple setup | Weak relational integrity for ledgers and transactions. Stock movements and reconciliation are awkward. Cost grows with reads on live KDS. Vendor lock-in for financial data. |
| Odoo or ERPNext (self-hosted) | Full ERP with inventory, purchasing, POS modules | Explicitly out of scope (full ERP). Heavy customization for a cloud-kitchen POS. Operational overhead too high for a 3–5 person team. |
| Flutter or React Native native apps | Better device integration | Native apps are out of scope for release one. A PWA covers Android and Windows. |
| Electron desktop app | Silent printing, no browser | Adds a second packaging pipeline. Kept as an option only if QZ Tray is insufficient after printer validation. |

## 4. Architecture overview

```
Browsers (Windows desktop, Android Chrome/PWA, KDS monitor)
        │ HTTPS
        ▼
Next.js app (Vercel, bom1)
  ├─ Pages / React Server Components (manager, cashier, dispatch)
  ├─ Route handlers and Server Actions (mutations, validated with Zod)
  ├─ Service layer (business rules: order state machine, stock, billing)
  ├─ Authorization guard (permission keys)
  └─ Audit writer (same transaction as the change)
        │ SQL (pooled connection)
        ▼
Supabase
  ├─ Postgres 16+ (ledger tables, append-only triggers, constraints)
  ├─ Auth (staff sign-in, JWT)
  ├─ Realtime (orders, order_status_events, kds tickets)
  └─ pg_cron (daily backup export, retention, digests)
```

Key patterns:

- **Service layer owns rules.** Route handlers and server actions are thin. They validate input, call a service function, and return the result. Services run inside one database transaction where the rules require it.
- **State machine in code and in the database.** Allowed transitions are a single table in code, mirrored by a check in the database (trigger or constraint on `order_status_events`).
- **Ledger tables are append-only.** A trigger rejects UPDATE and DELETE on `stock_movements`, `payments`, `refunds`, `audit_logs`, `order_status_events`, and `cash_movements`. Corrections are new rows with a reference to the original.
- **Money.** Stored as `bigint` paise. Arithmetic in integer code. A shared `money` helper module handles tax calculation with explicit rounding (round half up per line, documented in code and tests).
- **Idempotency.** `Idempotency-Key` header on create-order, record-payment, and refund endpoints. Key stored with response hash in `idempotency_keys` for 24 hours.
- **Realtime.** Clients subscribe to changes on `orders` and `order_items` filtered by business. KDS also polls every 5 seconds as a fallback. A missed event is corrected by the next poll.

## 5. Security approach

- Supabase Auth issues JWTs. Route handlers verify the session and load the user's role and permissions from the database on each request (cached per request, not cached across requests beyond the JWT lifetime).
- Permission checks are explicit function calls at the start of each service function, for example `requirePermission(user, 'refund.issue')`.
- RLS policies on `customers`, `customer_addresses`, `payments`, and `refunds` restrict reads by role as defense in depth. Primary enforcement stays in the service layer.
- Secrets live in Vercel environment variables. Database credentials use a service role only on the server.
- Rate limits on sign-in and on the idempotent write endpoints (for example 30 writes per minute per user).
- Dependency scanning in CI (npm audit or equivalent). Lockfile committed.
- Content Security Policy set in Next.js config. No inline scripts beyond framework defaults.

## 6. Printing approach

- **Launch (D8):** a print route renders receipts as HTML sized for 58 mm or 80 mm paper, with CSS `@page` rules. Operators use the browser print dialog with the receipt printer as default. Validated on the actual Windows device during P0 and P4.
- **Post-MVP option:** QZ Tray (an open-source desktop helper for silent printing of raw ESC/POS, USB or network). Adopt only if the pilot printer needs silent printing or a cash drawer kick. Requires a signed certificate for the browser connection and an installer on each till.
- **Not chosen:** a custom Electron app. Extra packaging and update pipeline for a feature that QZ Tray covers.

## 7. Offline and reconnect approach

- Offline order entry is out of MVP (D6).
- The app shell is cached by the service worker, so the page loads on a flaky connection.
- Unsaved form drafts are written to IndexedDB every few seconds and restored on reload.
- Connection state is shown in the header. Actions that need the server show a clear "not connected" message and do not silently queue.
- Revisit offline entry after the pilot if outages cause measurable lost orders.

## 8. Development conventions

- Folder layout: `app/` (routes), `src/server/services/`, `src/server/db/` (Drizzle schema and migrations), `src/server/auth/`, `src/lib/money.ts`, `src/lib/permissions.ts`, `src/components/`, `tests/unit`, `tests/integration`, `tests/e2e`, `seed/`.
- Migrations: Drizzle generates SQL. Each migration is reviewed. Never edit an applied migration; add a new one.
- Naming: database tables and columns in `snake_case`. TypeScript in `camelCase`. Enums as Postgres enums for statuses and channels.
- Dates: store `timestamptz`. Use a single date utility for IST day boundaries.
- Feature flags: a `settings` row or environment variable for post-MVP features (aggregator API, QZ Tray).
- Logging: no customer phone or address in logs. Redact at the logger.
- Error responses: JSON with a stable `code` and a user-safe `message`.

## 9. Environments

| Env | Purpose | Data |
|---|---|---|
| local | Developer machines with Supabase CLI (local Postgres and Auth) | Seed fixture |
| preview | Per pull request on Vercel, separate Supabase branch or project | Seed fixture |
| staging | Pilot rehearsal, backup restore drills | Anonymized copy of pilot data |
| production | Live kitchen | Real data, daily backups, restricted access |

## 10. Cost estimate (order of magnitude)

- Vercel Pro or equivalent for production: low tens of USD per month.
- Supabase Pro for production backups and daily snapshots: low tens of USD per month.
- Sentry free or team tier: free to low.
- Domain and email (transactional, optional): low.

Free tiers suffice for development and pilot. Confirm current pricing at purchase; prices change.

## 11. Risks specific to the stack

| Risk | Mitigation |
|---|---|
| Realtime connection drops during service | Polling fallback. Visible connection state. Test by disabling the network in Playwright. |
| Supabase region not available in Mumbai at signup | Choose the nearest region, measure round-trip from the kitchen network, and record in decisions. |
| Vercel cold starts on first request | Warm-up request from the KDS every few minutes; or move the KDS route to a server that is always running if observed. |
| Agent-written SQL triggers or constraints wrong | Migration tests run in CI against an empty database and against seed data. Ledger triggers have negative tests. |
| Browser print inconsistent across machines | Print test matrix in P4. Stored print settings per till. |
| Dependency churn (Next.js, Tailwind) | Pin versions. Upgrade in dedicated packages only. |

## 12. What this stack does not include

- No native mobile app.
- No separate microservices.
- No message queue beyond pg_cron at this scale.
- No ERP or accounting integration.
- No AI services.
