# Training Guide — Cashier

Role key: `cashier` (front-desk order entry, payments, receipts, customers, and cash drawer).

## Allowed Permissions

- `order.create`
- `order.edit_pre_prep`
- `order.cancel_pre_prep`
- `order.view_financial`
- `payment.record`
- `refund.issue`
- `discount.apply`
- `customer.view_contact`
- `customer.edit`
- `cash.session`
- `report.view`

## Core Screens & Daily Tasks

- **New Order (`/orders/new`):** Take Phone, WhatsApp, Walk-in, Other, Zomato, and Swiggy (manual fallback) orders. Look up customers by phone in any Indian format (`98765 43210`, `+91...`, `0...`), choose Pickup or Delivery, pick items/variants/modifiers, and submit once.
- **Order Queue & Detail (`/orders`):** Track statuses, view order totals and payment states, edit or cancel **before** `PREPARING` (reason required for cancellation).
- **Payments, Discounts & Refunds (Order detail):** Record `CASH`, `UPI`, `CARD`, `ONLINE_AGGREGATOR`, or split payments. Apply discounts up to the configured maximum. Issue refunds up to your configured limit (with re-auth and reason).
- **Receipts (`/print/receipt/[orderId]`):** Print browser receipts at your till's configured paper width (58 mm or 80 mm). Unpaid orders print marked **UNPAID** without an invoice number.
- **Customers (`/customers`):** Create and update customer profiles, phone numbers, addresses, and notes.
- **Cash Drawer (`/cash`):** Open a till session before taking cash payments, count closing cash at shift end, and enter a reason if variance is non-zero.
- **Operational Reports (`/reports`):** View operational summaries (no financial exports or cost prices).
- **Shift Toggle:** Mark yourself on-shift or off-shift from your account menu.

## Important Boundaries

- You **cannot** edit menu prices, recipes, inventory, purchasing, staff roles, settings, or view supplier/ingredient cost prices.
- You **cannot** edit/cancel orders once `PREPARING` has started or issue refunds/discounts above configured limits — ask a Manager or Owner.
