import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import { auditLogs, businesses, rolePermissions, roles, users } from "@/server/db/schema";
import { seedIdentity } from "@/server/db/seed-identity";
import {
  createCustomRole,
  createStaffUser,
  deleteCustomRole,
  listOnShiftStaff,
  queryAuditLogs,
  setOwnShiftStatus,
  updateRole,
  updateStaffUser,
} from "@/server/services/staff";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

describe("WP-16 staff administration, roles, shift status, audit viewer, and privilege escalation", () => {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const businessId = randomUUID();
  let owner: AuthenticatedUser;
  let manager: AuthenticatedUser;
  let cashier: AuthenticatedUser;
  let kitchen: AuthenticatedUser;
  let dispatch: AuthenticatedUser;
  let ownerRoleId = "";
  let managerRoleId = "";
  let cashierRoleId = "";

  beforeAll(async () => {
    const db = getDb();
    await seedIdentity(db);

    await db.insert(businesses).values({
      id: businessId,
      name: `WP16 Staff Kitchen ${tag}`,
      invoicePrefix: `S${tag.slice(0, 3)}`,
    });

    // Seed system roles for this isolated business
    const createdRoles = await db
      .insert(roles)
      .values([
        { businessId, key: "owner", name: "Owner", isSystem: true },
        { businessId, key: "manager", name: "Manager", isSystem: true },
        { businessId, key: "cashier", name: "Cashier", isSystem: true },
        { businessId, key: "kitchen", name: "Kitchen staff", isSystem: true },
        { businessId, key: "dispatch", name: "Dispatch staff", isSystem: true },
      ])
      .returning();

    const roleIdByKey = new Map(createdRoles.map((r) => [r.key, r.id]));
    ownerRoleId = roleIdByKey.get("owner")!;
    managerRoleId = roleIdByKey.get("manager")!;
    cashierRoleId = roleIdByKey.get("cashier")!;

    async function makeActor(
      label: string,
      roleKey: "owner" | "manager" | "cashier" | "kitchen" | "dispatch",
    ): Promise<AuthenticatedUser> {
      const id = randomUUID();
      const email = `wp16-${label}-${tag.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId,
        fullName: `WP16 ${label} ${tag}`,
        email,
        roleId: roleIdByKey.get(roleKey)!,
      });
      return {
        id,
        businessId,
        fullName: `WP16 ${label} ${tag}`,
        email,
        roleId: roleIdByKey.get(roleKey)!,
        roleKey,
        roleName: roleKey,
        permissions: new Set(DEFAULT_ROLE_PERMISSIONS[roleKey]),
        isActive: true,
        onShift: false,
        lastSeenAt: null,
      };
    }

    owner = await makeActor("owner", "owner");
    manager = await makeActor("manager", "manager");
    cashier = await makeActor("cashier", "cashier");
    kitchen = await makeActor("kitchen", "kitchen");
    dispatch = await makeActor("dispatch", "dispatch");
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it("enforces DEC-03 staff boundaries, audits user changes, guards system/active roles, shift visibility, and audit.view", async () => {
    const db = getDb();

    // 1. Manager creates a Cashier -> succeeds and is audited
    const createdCashier = await createStaffUser(
      db,
      manager,
      {
        email: `newcashier-${tag.toLowerCase()}@autumnroom.local`,
        fullName: `New Cashier ${tag}`,
        roleId: cashierRoleId,
      },
      { inviteUser: async () => randomUUID() },
    );
    expect(createdCashier.roleKey).toBe("cashier");

    const createAudit = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.businessId, businessId),
          eq(auditLogs.action, "staff.created"),
          eq(auditLogs.entityId, createdCashier.id),
        ),
      );
    expect(createAudit.length).toBe(1);

    // 2. Manager trying to make a user Owner -> 403
    await expect(
      updateStaffUser(db, manager, createdCashier.id, { roleId: ownerRoleId }),
    ).rejects.toMatchObject({ status: 403 });

    // 3. Manager trying to assign Manager role -> 403 (DEC-03)
    await expect(
      updateStaffUser(db, manager, createdCashier.id, { roleId: managerRoleId }),
    ).rejects.toMatchObject({ status: 403 });

    // 4. Manager creating an Owner directly -> 403
    await expect(
      createStaffUser(
        db,
        manager,
        {
          email: `badowner-${tag.toLowerCase()}@autumnroom.local`,
          fullName: "Bad Owner",
          roleId: ownerRoleId,
        },
        { inviteUser: async () => randomUUID() },
      ),
    ).rejects.toMatchObject({ status: 403 });

    // 5. Manager trying to edit a permission set -> 403
    await expect(
      updateRole(db, manager, cashierRoleId, { permissionKeys: ["order.create"] }),
    ).rejects.toMatchObject({ status: 403 });

    // 6. PRIVILEGE ESCALATION: Manager cannot grant refund.issue_unlimited to ANY role (incl. custom)
    const customRole = await createCustomRole(db, owner, {
      key: `shift_lead_${tag.toLowerCase()}`,
      name: `Shift Lead ${tag}`,
      permissionKeys: ["order.create"],
    });
    await expect(
      updateRole(db, manager, customRole.id, {
        permissionKeys: ["order.create", "refund.issue_unlimited"],
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      createCustomRole(db, manager, {
        key: `mgr_role_${tag.toLowerCase()}`,
        name: "Sneaky Role",
        permissionKeys: ["refund.issue_unlimited"],
      }),
    ).rejects.toMatchObject({ status: 403 });

    // 7. PRIVILEGE ESCALATION: Cashier cannot grant themselves a role or permission
    await expect(
      updateStaffUser(db, cashier, cashier.id, { roleId: ownerRoleId }),
    ).rejects.toMatchObject({ status: 403, code: "SELF_ROLE_CHANGE_FORBIDDEN" });
    await expect(
      updateRole(db, cashier, cashierRoleId, { permissionKeys: ["staff.manage"] }),
    ).rejects.toMatchObject({ status: 403 });

    // 8. PRIVILEGE ESCALATION: Even Owner cannot change their own role
    await expect(
      updateStaffUser(db, owner, owner.id, { roleId: cashierRoleId }),
    ).rejects.toMatchObject({ status: 403, code: "SELF_ROLE_CHANGE_FORBIDDEN" });

    // 9. Owner editing a permission set succeeds and is audited with before and after
    const updatedRole = await updateRole(db, owner, customRole.id, {
      permissionKeys: ["order.create", "report.view"],
    });
    expect(updatedRole.permissionKeys).toEqual(["order.create", "report.view"]);

    const roleAudits = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.businessId, businessId),
          eq(auditLogs.action, "role.permissions_updated"),
          eq(auditLogs.entityId, customRole.id),
        ),
      );
    expect(roleAudits.length).toBe(1);
    expect(roleAudits[0]?.beforeJson).toMatchObject({ permissionKeys: ["order.create"] });
    expect(roleAudits[0]?.afterJson).toMatchObject({
      permissionKeys: ["order.create", "report.view"],
    });

    // 10. System role cannot be deleted and its key cannot be changed
    await expect(deleteCustomRole(db, owner, cashierRoleId)).rejects.toMatchObject({
      status: 409,
      code: "SYSTEM_ROLE_PROTECTED",
    });
    await expect(updateRole(db, owner, cashierRoleId, { key: "hacked" })).rejects.toMatchObject({
      status: 400,
      code: "SYSTEM_ROLE_KEY_IMMUTABLE",
    });

    // 11. Role with active user cannot be deleted; after reassignment & no refs it can be deleted
    const assigned = await updateStaffUser(db, owner, createdCashier.id, {
      roleId: customRole.id,
    });
    expect(assigned.roleId).toBe(customRole.id);
    await expect(deleteCustomRole(db, owner, customRole.id)).rejects.toMatchObject({
      status: 409,
      code: "ROLE_HAS_ACTIVE_USERS",
    });
    await updateStaffUser(db, owner, createdCashier.id, { roleId: cashierRoleId });
    const deleted = await deleteCustomRole(db, owner, customRole.id);
    expect(deleted.deleted).toBe(true);

    // 12. Deactivate & verify history keeps user linked
    const deact = await updateStaffUser(db, manager, createdCashier.id, {
      isActive: false,
      reason: "Left company",
    });
    expect(deact.isActive).toBe(false);
    const [keptUser] = await db.select().from(users).where(eq(users.id, createdCashier.id));
    expect(keptUser?.fullName).toBe(`New Cashier ${tag}`);
    expect(keptUser?.isActive).toBe(false);

    // 13. Shift status visible to Owner & Manager, hidden (403) from Cashier, Kitchen, Dispatch
    await setOwnShiftStatus(db, cashier, true);
    expect((await listOnShiftStaff(db, owner)).some((s) => s.id === cashier.id && s.onShift)).toBe(
      true,
    );
    expect(
      (await listOnShiftStaff(db, manager)).some((s) => s.id === cashier.id && s.onShift),
    ).toBe(true);
    await expect(listOnShiftStaff(db, cashier)).rejects.toMatchObject({ status: 403 });
    await expect(listOnShiftStaff(db, kitchen)).rejects.toMatchObject({ status: 403 });
    await expect(listOnShiftStaff(db, dispatch)).rejects.toMatchObject({ status: 403 });

    // 14. Audit log viewer requires audit.view (Cashier gets 403)
    await expect(queryAuditLogs(db, cashier)).rejects.toMatchObject({ status: 403 });
    const ownerLogs = await queryAuditLogs(db, owner, { action: "staff." });
    expect(ownerLogs.length).toBeGreaterThanOrEqual(3);

    // Keep TS happy for unused import check
    expect(rolePermissions).toBeDefined();
  });
});
