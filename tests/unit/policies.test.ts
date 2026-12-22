import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import {
  DESKTOP_INACTIVITY_TIMEOUT_MS,
  REAUTH_WINDOW_MS,
  TRUSTED_INACTIVITY_TIMEOUT_MS,
  getSessionTimeoutMs,
  signDeviceTrust,
  verifyDeviceTrust,
} from "@/server/auth/cookies";
import { AuthError } from "@/server/auth/errors";
import { assertCanManageSetting, assertCanManageStaff } from "@/server/auth/policies";
import type { AuthenticatedUser } from "@/server/auth/session";

const ORIGINAL_SECRET = process.env.SESSION_SIGNING_SECRET;

function makeUser(roleKey: keyof typeof DEFAULT_ROLE_PERMISSIONS): AuthenticatedUser {
  return {
    id: `user-${roleKey}`,
    businessId: "00000000-0000-4000-8000-000000000001",
    fullName: `Test ${roleKey}`,
    email: `${roleKey}@autumnroom.local`,
    roleId: `role-${roleKey}`,
    roleKey,
    roleName: roleKey,
    permissions: new Set(DEFAULT_ROLE_PERMISSIONS[roleKey]),
    isActive: true,
    onShift: true,
    lastSeenAt: null,
  };
}

beforeEach(() => {
  process.env.SESSION_SIGNING_SECRET = "0123456789abcdef0123456789abcdef";
});

afterEach(() => {
  if (ORIGINAL_SECRET === undefined) {
    delete process.env.SESSION_SIGNING_SECRET;
  } else {
    process.env.SESSION_SIGNING_SECRET = ORIGINAL_SECRET;
  }
});

describe("DEC-03 staff management policy boundaries", () => {
  const owner = makeUser("owner");
  const manager = makeUser("manager");
  const cashier = makeUser("cashier");

  it("allows owner full staff and permission-set control", () => {
    expect(() =>
      assertCanManageStaff(owner, { action: "create", targetRoleKey: "owner" }),
    ).not.toThrow();
    expect(() =>
      assertCanManageStaff(owner, {
        action: "assign_role",
        currentRoleKey: "manager",
        targetRoleKey: "owner",
      }),
    ).not.toThrow();
    expect(() => assertCanManageStaff(owner, { action: "change_permissions" })).not.toThrow();
  });

  it("allows manager to create, edit, and deactivate cashier, kitchen, and dispatch", () => {
    for (const targetRole of ["cashier", "kitchen", "dispatch"]) {
      expect(() =>
        assertCanManageStaff(manager, { action: "create", targetRoleKey: targetRole }),
      ).not.toThrow();
      expect(() =>
        assertCanManageStaff(manager, { action: "edit", currentRoleKey: targetRole }),
      ).not.toThrow();
      expect(() =>
        assertCanManageStaff(manager, { action: "deactivate", currentRoleKey: targetRole }),
      ).not.toThrow();
      expect(() =>
        assertCanManageStaff(manager, {
          action: "assign_role",
          currentRoleKey: "cashier",
          targetRoleKey: targetRole,
        }),
      ).not.toThrow();
    }
  });

  it("blocks manager from owner/manager accounts, role elevation, and permission edits", () => {
    expect(() =>
      assertCanManageStaff(manager, { action: "create", targetRoleKey: "owner" }),
    ).toThrow(AuthError);
    expect(() =>
      assertCanManageStaff(manager, { action: "edit", currentRoleKey: "owner" }),
    ).toThrow(expect.objectContaining({ status: 403 }));
    expect(() =>
      assertCanManageStaff(manager, { action: "deactivate", currentRoleKey: "manager" }),
    ).toThrow(expect.objectContaining({ status: 403 }));
    expect(() =>
      assertCanManageStaff(manager, {
        action: "assign_role",
        currentRoleKey: "cashier",
        targetRoleKey: "manager",
      }),
    ).toThrow(expect.objectContaining({ status: 403 }));
    expect(() =>
      assertCanManageStaff(manager, {
        action: "assign_role",
        currentRoleKey: "cashier",
        targetRoleKey: "owner",
      }),
    ).toThrow(expect.objectContaining({ status: 403 }));
    expect(() => assertCanManageStaff(manager, { action: "change_permissions" })).toThrow(
      expect.objectContaining({ status: 403 }),
    );
  });

  it("blocks cashier from all staff management actions", () => {
    expect(() =>
      assertCanManageStaff(cashier, { action: "create", targetRoleKey: "kitchen" }),
    ).toThrow(expect.objectContaining({ status: 403 }));
  });
});

describe("DEC-03 settings policy boundaries", () => {
  const owner = makeUser("owner");
  const manager = makeUser("manager");
  const cashier = makeUser("cashier");

  it("allows owner to edit every settings scope", () => {
    const scopes = [
      "business_profile",
      "invoice_identity",
      "tax_config",
      "security",
      "refund_limit_edit",
      "operating_hours",
      "order_targets",
      "kds",
      "printers",
      "discount_max",
      "operational",
    ] as const;
    for (const scope of scopes) {
      expect(() => assertCanManageSetting(owner, scope)).not.toThrow();
    }
  });

  it("allows manager operational scopes only and blocks owner-only scopes", () => {
    for (const scope of [
      "operating_hours",
      "order_targets",
      "kds",
      "printers",
      "discount_max",
      "operational",
    ] as const) {
      expect(() => assertCanManageSetting(manager, scope)).not.toThrow();
    }

    for (const scope of [
      "business_profile",
      "invoice_identity",
      "tax_config",
      "security",
      "refund_limit_edit",
      "refund_limit_display",
    ] as const) {
      expect(() => assertCanManageSetting(manager, scope)).toThrow(
        expect.objectContaining({ status: 403 }),
      );
    }
  });

  it("blocks cashier from modifying any setting", () => {
    expect(() => assertCanManageSetting(cashier, "operating_hours")).toThrow(
      expect.objectContaining({ status: 403 }),
    );
    expect(() => assertCanManageSetting(cashier, "tax_config")).toThrow(
      expect.objectContaining({ status: 403 }),
    );
  });
});

describe("DEC-05 trusted Android 30-day session flag", () => {
  it("uses 30-day timeout when flag is enabled and device is trusted", () => {
    expect(getSessionTimeoutMs(true, true)).toBe(TRUSTED_INACTIVITY_TIMEOUT_MS);
    expect(TRUSTED_INACTIVITY_TIMEOUT_MS).toBe(30 * 24 * 60 * 60 * 1000);
    // Re-auth window remains 5 minutes even for trusted devices.
    expect(REAUTH_WINDOW_MS).toBe(5 * 60 * 1000);
  });

  it("falls back to 12-hour desktop timeout when flag is disabled or device is untrusted", () => {
    expect(getSessionTimeoutMs(true, false)).toBe(DESKTOP_INACTIVITY_TIMEOUT_MS);
    expect(getSessionTimeoutMs(false, true)).toBe(DESKTOP_INACTIVITY_TIMEOUT_MS);
    expect(getSessionTimeoutMs(false, false)).toBe(DESKTOP_INACTIVITY_TIMEOUT_MS);
  });

  it("signs and verifies device trust cookies scoped to the user id", () => {
    const token = signDeviceTrust("user-123");
    expect(verifyDeviceTrust(token, "user-123")).toBe(true);
    expect(verifyDeviceTrust(token, "user-999")).toBe(false);
    expect(verifyDeviceTrust(`${token}0`, "user-123")).toBe(false);
  });
});
