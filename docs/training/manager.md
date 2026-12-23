# Training Guide — Manager

Role key: `manager` (daily operations, inventory, purchasing, cash close, reporting, and audit visibility).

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
- `audit.view`
- `export.run`

## Core Screens & Daily Tasks

- **Orders (`/orders`, `/orders/new`), KDS (`/kds`), Dispatch (`/dispatch`):** Take orders from any source (including Zomato/Swiggy manual fallback), edit orders, reopen `READY` orders to `PREPARING` with a reason, cancel with a reason, and confirm unpaid completions if needed.
- **Payments & Refunds (Order detail):** Record payments, apply discounts (including override when necessary), and issue refunds up to the configured manager limit (re-auth required). Higher refunds need Owner approval.
- **Menu (`/menu`) & Recipes (`/recipes`):** Update product availability, pricing, modifiers, and recipes (every change creates a new version or audit row).
- **Inventory (`/inventory`) & Purchasing (`/purchasing`):** Review low-stock items, create POs, post goods receipts (with expiry dates for perishables), record wastage/adjustments, and approve negative-stock overrides when required.
- **Cash Drawer (`/cash`):** Open/close sessions, record paid-outs (including above the cashier limit) and expenses, and provide variance reasons when counted cash differs from expected.
- **Dashboard (`/dashboard`), Reports (`/reports`, `/reports/cash`), Audit (`/audit`):** Monitor operations, daily close, financial reports, and CSV exports.
- **Staff shift status:** Toggle your own on-shift status and view which staff are currently on shift.

## Important Boundaries

- You **cannot** issue unlimited refunds above the configured manager limit (requires Owner).
- Per `DEC-03`, you **cannot** create/modify Owner accounts, promote any account to Manager/Owner, change permission sets, or modify tax, invoice identity, security settings, or feature flags.
