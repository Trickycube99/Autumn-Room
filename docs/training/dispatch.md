# Training Guide — Dispatch Staff

Role key: `dispatch` (handing over ready orders and delivery completion).

## Allowed Permissions

- `dispatch.operate`
- `customer.view_contact`

## Core Screens & Daily Tasks

- **Dispatch Screen (`/dispatch`):** Designed for mobile (`390 px` width) and desktop. Lists orders in `READY` (and `DISPATCHED` awaiting completion).
- **Handover Steps:**
  1. Verify order number, channel badge (`PHONE`, `WHATSAPP`, `WALK-IN`, `ZOMATO`, `SWIGGY`, `OTHER`), and bag contents.
  2. For **DELIVERY** orders only, view the customer phone and delivery address shown on the card.
  3. Tap **Mark dispatched** (or picked up) when leaving the kitchen counter.
  4. Tap **Mark completed** after handover. If payment state is not `PAID`, call a Manager or Owner to confirm with a reason.
- **Shift Toggle:** Mark yourself on-shift or off-shift from your phone.

## Important Boundaries

- Customer phone and address are **hidden** on pickup orders and only shown for delivery orders.
- You **do not** see order totals, payment amounts, financial reports, menu settings, or inventory screens.
- Only use your own login — never share accounts.
