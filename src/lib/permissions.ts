/**
 * Authorization vocabulary from 01-rectified-prd.md sections 4.2 and 4.3.
 */

export const PERMISSION_DEFINITIONS = [
  { key: "order.create", description: "Create orders from any source" },
  { key: "order.edit_pre_prep", description: "Edit an order before PREPARING" },
  {
    key: "order.edit_post_prep",
    description: "Edit an order from PREPARING onward (requires reason)",
  },
  { key: "order.cancel_pre_prep", description: "Cancel before PREPARING (reason required)" },
  {
    key: "order.cancel_post_prep",
    description: "Cancel from PREPARING onward (reason required, audited)",
  },
  { key: "order.reopen", description: "Move READY back to PREPARING" },
  { key: "order.view_financial", description: "See totals, payments, margins" },
  { key: "payment.record", description: "Record a payment" },
  { key: "refund.issue", description: "Issue refund up to the role's limit" },
  { key: "refund.issue_unlimited", description: "Issue refunds above the limit" },
  { key: "discount.apply", description: "Apply discount" },
  { key: "discount.override_max", description: "Apply discount above configured maximum" },
  { key: "price.override", description: "Change a line price at order time (audited)" },
  {
    key: "menu.view",
    description: "View categories, products, variants, modifiers, prices",
  },
  {
    key: "menu.manage",
    description: "Edit categories, products, variants, modifiers, prices",
  },
  { key: "recipe.manage", description: "Edit recipes and BOMs" },
  { key: "inventory.view", description: "View stock" },
  { key: "inventory.view_cost", description: "View unit cost and valuation" },
  { key: "inventory.adjust", description: "Record wastage, spoilage, corrections" },
  { key: "inventory.negative_override", description: "Allow stock to go negative (D3)" },
  { key: "purchase.manage", description: "Suppliers, purchase orders" },
  { key: "purchase.receive", description: "Record goods receipt" },
  { key: "kds.operate", description: "Use KDS status actions" },
  { key: "dispatch.operate", description: "Dispatch and completion actions" },
  { key: "customer.view_contact", description: "See phone and address" },
  { key: "customer.edit", description: "Edit customer profile" },
  { key: "cash.session", description: "Open, count, and close cash drawer" },
  { key: "cash.paid_out", description: "Record paid-out" },
  { key: "expense.manage", description: "Record expenses" },
  { key: "report.view", description: "Operational reports" },
  { key: "report.view_financial", description: "Financial reports" },
  { key: "staff.manage", description: "Create users, assign roles, deactivate users" },
  {
    key: "settings.manage",
    description: "Business profile, tax, statuses, integrations, printers",
  },
  { key: "audit.view", description: "View audit log" },
  { key: "export.run", description: "Export CSV or PDF" },
] as const;

export type PermissionKey = (typeof PERMISSION_DEFINITIONS)[number]["key"];

export const ALL_PERMISSION_KEYS: readonly PermissionKey[] = PERMISSION_DEFINITIONS.map(
  (p) => p.key,
);

const PERMISSION_KEY_SET = new Set<string>(ALL_PERMISSION_KEYS);

export function isPermissionKey(value: string): value is PermissionKey {
  return PERMISSION_KEY_SET.has(value);
}

export const SYSTEM_ROLE_DEFINITIONS = [
  { key: "owner", name: "Owner", isSystem: true },
  { key: "manager", name: "Manager", isSystem: true },
  { key: "cashier", name: "Cashier", isSystem: true },
  { key: "kitchen", name: "Kitchen staff", isSystem: true },
  { key: "dispatch", name: "Dispatch staff", isSystem: true },
] as const;

export type SystemRoleKey = (typeof SYSTEM_ROLE_DEFINITIONS)[number]["key"];

/**
 * Default role-to-permission mapping per PRD 4.3.
 *
 * Note (DEC-03): PRD 4.3 excludes `refund.issue_unlimited`, `staff.manage`, and
 * `settings.manage` from Manager's default keys (least privilege). Owner holds all keys.
 */
const MANAGER_EXCLUDED_KEYS = new Set<PermissionKey>([
  "refund.issue_unlimited",
  "staff.manage",
  "settings.manage",
]);

export const DEFAULT_ROLE_PERMISSIONS: Record<SystemRoleKey, readonly PermissionKey[]> = {
  owner: ALL_PERMISSION_KEYS,
  manager: ALL_PERMISSION_KEYS.filter((k) => !MANAGER_EXCLUDED_KEYS.has(k)),
  cashier: [
    "order.create",
    "order.edit_pre_prep",
    "order.cancel_pre_prep",
    "order.view_financial",
    "payment.record",
    "refund.issue",
    "discount.apply",
    "customer.view_contact",
    "customer.edit",
    "cash.session",
    "report.view",
  ],
  kitchen: ["kds.operate"],
  dispatch: ["dispatch.operate", "customer.view_contact"],
};
