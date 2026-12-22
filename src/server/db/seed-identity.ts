import { eq } from "drizzle-orm";
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_DEFINITIONS,
  SYSTEM_ROLE_DEFINITIONS,
  type SystemRoleKey,
} from "@/lib/permissions";
import type { Database } from "./index";
import { businesses, businessSettings, permissions, rolePermissions, roles } from "./schema";

export const DEFAULT_BUSINESS_ID = "00000000-0000-4000-8000-000000000001";

export interface SeedIdentityResult {
  businessId: string;
  roleIds: Record<SystemRoleKey, string>;
  permissionCount: number;
  rolePermissionCount: number;
}

/**
 * Idempotently seeds the default business, all PRD 4.2 permission keys,
 * the 5 system roles, and PRD 4.3 default role-to-permission mappings.
 */
export async function seedIdentity(db: Database): Promise<SeedIdentityResult> {
  return db.transaction(async (tx) => {
    await tx
      .insert(businesses)
      .values({
        id: DEFAULT_BUSINESS_ID,
        name: "Autumn Room",
        timezone: "Asia/Kolkata",
        currency: "INR",
        invoicePrefix: "AR",
      })
      .onConflictDoNothing({ target: businesses.id });

    const [business] = await tx
      .select({ id: businesses.id })
      .from(businesses)
      .where(eq(businesses.id, DEFAULT_BUSINESS_ID))
      .limit(1);

    if (!business) {
      throw new Error("Failed to ensure default business row exists");
    }

    await tx
      .insert(businessSettings)
      .values({
        businessId: business.id,
        defaultSource: "WALK_IN",
        kdsSoundEnabled: false,
        stockDeductionPoint: "ACCEPTED",
        negativeStockPolicy: "WARN_OVERRIDE",
        managerRefundLimitPaise: 50000n,
        maxDiscountPercent: "10.00",
        customerRetentionMonths: 24,
      })
      .onConflictDoNothing({ target: businessSettings.businessId });

    for (const def of PERMISSION_DEFINITIONS) {
      await tx
        .insert(permissions)
        .values({ key: def.key, description: def.description })
        .onConflictDoUpdate({
          target: permissions.key,
          set: { description: def.description },
        });
    }

    const permissionRows = await tx
      .select({ id: permissions.id, key: permissions.key })
      .from(permissions);
    const permissionIdByKey = new Map(permissionRows.map((row) => [row.key, row.id]));

    const roleIds = {} as Record<SystemRoleKey, string>;

    for (const roleDef of SYSTEM_ROLE_DEFINITIONS) {
      await tx
        .insert(roles)
        .values({
          businessId: business.id,
          key: roleDef.key,
          name: roleDef.name,
          isSystem: roleDef.isSystem,
        })
        .onConflictDoUpdate({
          target: [roles.businessId, roles.key],
          set: { name: roleDef.name, isSystem: roleDef.isSystem },
        });
    }

    const roleRows = await tx
      .select({ id: roles.id, key: roles.key })
      .from(roles)
      .where(eq(roles.businessId, business.id));

    for (const row of roleRows) {
      if (row.key in DEFAULT_ROLE_PERMISSIONS) {
        roleIds[row.key as SystemRoleKey] = row.id;
      }
    }

    let rolePermissionCount = 0;

    for (const [roleKey, permKeys] of Object.entries(DEFAULT_ROLE_PERMISSIONS) as [
      SystemRoleKey,
      readonly string[],
    ][]) {
      const roleId = roleIds[roleKey];
      if (!roleId) {
        throw new Error(`Missing role ID for ${roleKey}`);
      }

      for (const permKey of permKeys) {
        const permissionId = permissionIdByKey.get(permKey);
        if (!permissionId) {
          throw new Error(`Missing permission ID for ${permKey}`);
        }

        await tx.insert(rolePermissions).values({ roleId, permissionId }).onConflictDoNothing();

        rolePermissionCount += 1;
      }
    }

    return {
      businessId: business.id,
      roleIds,
      permissionCount: PERMISSION_DEFINITIONS.length,
      rolePermissionCount,
    };
  });
}
