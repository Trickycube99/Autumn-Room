# Training Guide — Owner

Role key: `owner` (full system access; holds all 35 PRD 4.2 permissions).

## Allowed Permissions

- `order.create`
- `order.edit_pre_prep`
- `order.edit_post_prep`
- `order.cancel_pre_prep`
- `order.cancel_post_prep`
- `order.reopen`
- `order.view_financial`
- `payment.record`
- `refund.issue`
- `refund.issue_unlimited`
- `discount.apply`
- `discount.override_max`
- `price.override`
- `menu.view`
- `menu.manage`
- `recipe.manage`
- `inventory.view`
- `inventory.view_cost`
- `inventory.adjust`
- `inventory.negative_override`
- `purchase.manage`
- `purchase.receive`
- `kds.operate`
- `dispatch.operate`
- `customer.view_contact`
- `customer.edit`
- `cash.session`
- `cash.paid_out`
- `expense.manage`
- `report.view`
- `report.view_financial`
- `staff.manage`
- `settings.manage`
- `audit.view`
- `export.run`

## Core Screens & Daily Tasks

- **Dashboard (`/dashboard`) & Reports (`/reports`, `/reports/cash`):** Monitor IST daily gross sales, net sales after refunds, channel mix (direct vs aggregator commission), wastage, stock usage, and export audited CSV files.
- **Orders (`/orders`, `/orders/new`), KDS (`/kds`), Dispatch (`/dispatch`):** Full order creation, editing (with reasons post-preparation), reopening, cancellation, and fulfilment monitoring.
- **Payments, Refunds & Discounts (Order detail):** Record split payments, override max discount limits, and approve/issue refunds above the manager limit (re-auth required).
- **Menu (`/menu`) & Recipes (`/recipes`):** Manage categories, products, SKUs, prices, versioned modifiers, availability, and versioned BOM recipes with cost estimates.
- **Inventory (`/inventory`) & Purchasing (`/purchasing`):** Track ledger movements, batches, low stock, wastage, negative-stock overrides, suppliers, POs, and goods receipts.
- **Cash Drawer (`/cash`):** Open/close till sessions, record paid-outs and expenses, and review variance reasons.
- **Customers (`/customers`):** Create/edit profiles, view contact details and order history.
- **Staff (`/staff`) & Audit Log (`/audit`):** Invite/deactivate users (never share logins), manage roles and permission sets (re-auth required), view who is on shift, and review immutable audit logs.
- **Settings (`/settings`):** Business identity, GST tax rates, operating hours, KDS targets, printer paper width per till, integrations status, and owner-only feature flags (`AGGREGATOR_API_ENABLED`).

## Key Rules

- Every sensitive action (refunds, post-prep cancels, permission edits) requires re-authentication and is audited.
- Never delete business records; deactivate products, suppliers, and staff accounts instead.
- If offline, the header badge shows **Offline** — writes are blocked and stay in your draft until reconnected.
