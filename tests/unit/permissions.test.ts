import { describe, expect, it } from "vitest";
import {
  ALL_PERMISSION_KEYS,
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_DEFINITIONS,
  SYSTEM_ROLE_DEFINITIONS,
} from "@/lib/permissions";

describe("permissions vocabulary (PRD 4.2 & 4.3)", () => {
  it("defines 35 unique permission keys", () => {
    expect(PERMISSION_DEFINITIONS).toHaveLength(35);
    expect(new Set(ALL_PERMISSION_KEYS).size).toBe(35);
  });

  it("defines the 5 system roles", () => {
    expect(SYSTEM_ROLE_DEFINITIONS.map((r) => r.key)).toEqual([
      "owner",
      "manager",
      "cashier",
      "kitchen",
      "dispatch",
    ]);
  });

  it("grants owner all keys and excludes restricted keys from manager", () => {
    expect(DEFAULT_ROLE_PERMISSIONS.owner).toHaveLength(35);
    expect(DEFAULT_ROLE_PERMISSIONS.manager).toHaveLength(32);
    expect(DEFAULT_ROLE_PERMISSIONS.manager).not.toContain("refund.issue_unlimited");
    expect(DEFAULT_ROLE_PERMISSIONS.manager).not.toContain("staff.manage");
    expect(DEFAULT_ROLE_PERMISSIONS.manager).not.toContain("settings.manage");
    expect(DEFAULT_ROLE_PERMISSIONS.manager).toContain("audit.view");
  });

  it("matches cashier, kitchen, and dispatch least-privilege defaults", () => {
    expect(DEFAULT_ROLE_PERMISSIONS.cashier).not.toContain("refund.issue_unlimited");
    expect(DEFAULT_ROLE_PERMISSIONS.cashier).toContain("refund.issue");
    expect(DEFAULT_ROLE_PERMISSIONS.cashier).toContain("order.create");
    // DEC-22: Cashier takes payments and must see sales totals / amount owed.
    expect(DEFAULT_ROLE_PERMISSIONS.cashier).toContain("order.view_financial");
    expect(DEFAULT_ROLE_PERMISSIONS.kitchen).toEqual(["kds.operate"]);
    expect(DEFAULT_ROLE_PERMISSIONS.dispatch).toEqual([
      "dispatch.operate",
      "customer.view_contact",
    ]);
  });
});
