import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { isPermissionKey, type PermissionKey } from "@/lib/permissions";
import { istDateRangeToUtcBounds } from "@/lib/reporting";
import { AppError, AuthError } from "@/server/auth/errors";
import { assertCanManageStaff } from "@/server/auth/policies";
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import { createSupabaseAdminClient } from "@/server/auth/supabase";
import type { Database } from "@/server/db";
import { auditLogs, permissions, rolePermissions, roles, users } from "@/server/db/schema";
import { writeAudit } from "./audit";

function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === "string") return nested;
  }
  return undefined;
}

function canViewStaffList(actor: AuthenticatedUser): boolean {
  return actor.permissions.has("staff.manage") || actor.roleKey === "manager";
}

function assertCanViewStaffList(actor: AuthenticatedUser): void {
  if (!canViewStaffList(actor)) {
    throw new AuthError(403, "FORBIDDEN", "Only Owner and Manager can view staff or shift lists.");
  }
}

// ---------------------------------------------------------------------------
// Staff list, invite, edit, deactivate/reactivate (DEC-03, SEC-04)
// ---------------------------------------------------------------------------

export async function listStaff(
  db: Database,
  actor: AuthenticatedUser,
  options?: { search?: string },
) {
  assertCanViewStaffList(actor);

  const conditions = [eq(users.businessId, actor.businessId)];
  const trimmed = options?.search?.trim();
  if (trimmed) {
    const pattern = `%${trimmed}%`;
    conditions.push(or(ilike(users.fullName, pattern), ilike(users.email, pattern))!);
  }

  const rows = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      email: users.email,
      phone: users.phone,
      roleId: users.roleId,
      roleKey: roles.key,
      roleName: roles.name,
      isSystemRole: roles.isSystem,
      isActive: users.isActive,
      onShift: users.onShift,
      lastSeenAt: users.lastSeenAt,
      deactivatedAt: users.deactivatedAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .where(and(...conditions))
    .orderBy(desc(users.isActive), asc(users.fullName));

  return rows.map((r) => ({
    ...r,
    lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
    deactivatedAt: r.deactivatedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  }));
}

export interface CreateStaffInput {
  email: string;
  fullName: string;
  phone?: string | null;
  roleId: string;
}

export async function createStaffUser(
  db: Database,
  actor: AuthenticatedUser,
  input: CreateStaffInput,
  options?: { inviteUser?: (email: string, fullName: string) => Promise<string> },
) {
  const email = input.email.trim().toLowerCase();
  const fullName = input.fullName.trim();
  if (!email || !fullName) {
    throw new AppError(400, "VALIDATION_ERROR", "Email and display name are required.");
  }

  const [role] = await db
    .select()
    .from(roles)
    .where(and(eq(roles.id, input.roleId), eq(roles.businessId, actor.businessId)))
    .limit(1);

  if (!role) {
    throw new AppError(404, "ROLE_NOT_FOUND", "Selected role not found.");
  }

  // DEC-03 enforcement: Manager may only create Cashier, Kitchen, or Dispatch users.
  assertCanManageStaff(actor, {
    action: "create",
    targetRoleKey: role.key,
  });

  const [existingEmail] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  if (existingEmail) {
    throw new AppError(409, "EMAIL_EXISTS", "A user with this email already exists.");
  }

  let authUserId: string;
  if (options?.inviteUser) {
    authUserId = await options.inviteUser(email, fullName);
  } else {
    const admin = createSupabaseAdminClient();
    const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
      data: { full_name: fullName },
    });
    if (error || !data.user) {
      throw new AppError(
        400,
        "INVITE_FAILED",
        error?.message ?? "Could not invite user through Supabase Auth.",
      );
    }
    authUserId = data.user.id;
  }

  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(users)
      .values({
        id: authUserId,
        businessId: actor.businessId,
        fullName,
        email,
        phone: input.phone?.trim() || null,
        roleId: role.id,
        isActive: true,
        onShift: false,
      })
      .returning();

    if (!created) {
      throw new AppError(500, "USER_CREATE_FAILED", "Could not create staff record.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "staff.created",
      entityType: "user",
      entityId: created.id,
      before: null,
      after: {
        fullName: created.fullName,
        email: created.email,
        phone: created.phone,
        roleId: role.id,
        roleKey: role.key,
        isActive: true,
      },
    });

    return {
      id: created.id,
      fullName: created.fullName,
      email: created.email,
      phone: created.phone,
      roleId: created.roleId,
      roleKey: role.key,
      roleName: role.name,
      isActive: created.isActive,
      onShift: created.onShift,
      createdAt: created.createdAt.toISOString(),
    };
  });
}

export interface UpdateStaffInput {
  fullName?: string;
  phone?: string | null;
  roleId?: string;
  isActive?: boolean;
  reason?: string | null;
}

export async function updateStaffUser(
  db: Database,
  actor: AuthenticatedUser,
  targetUserId: string,
  input: UpdateStaffInput,
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: users.id,
        fullName: users.fullName,
        email: users.email,
        phone: users.phone,
        roleId: users.roleId,
        roleKey: roles.key,
        roleName: roles.name,
        isActive: users.isActive,
        deactivatedAt: users.deactivatedAt,
      })
      .from(users)
      .innerJoin(roles, eq(roles.id, users.roleId))
      .where(and(eq(users.id, targetUserId), eq(users.businessId, actor.businessId)))
      .limit(1);

    if (!existing) {
      throw new AppError(404, "USER_NOT_FOUND", "Staff user not found.");
    }

    // Privilege escalation guard: no user may ever change their own role.
    if (
      input.roleId !== undefined &&
      input.roleId !== existing.roleId &&
      targetUserId === actor.id
    ) {
      throw new AuthError(403, "SELF_ROLE_CHANGE_FORBIDDEN", "You cannot change your own role.");
    }

    let nextRole = { id: existing.roleId, key: existing.roleKey, name: existing.roleName };
    if (input.roleId !== undefined && input.roleId !== existing.roleId) {
      const [foundRole] = await tx
        .select()
        .from(roles)
        .where(and(eq(roles.id, input.roleId), eq(roles.businessId, actor.businessId)))
        .limit(1);
      if (!foundRole) {
        throw new AppError(404, "ROLE_NOT_FOUND", "Target role not found.");
      }
      nextRole = { id: foundRole.id, key: foundRole.key, name: foundRole.name };
    }

    const action =
      input.roleId !== undefined && input.roleId !== existing.roleId
        ? "assign_role"
        : input.isActive === false && existing.isActive
          ? "deactivate"
          : "edit";

    // DEC-03 enforcement
    assertCanManageStaff(actor, {
      action,
      currentRoleKey: existing.roleKey,
      targetRoleKey: nextRole.key,
    });

    const patch: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
    if (input.fullName !== undefined) {
      const trimmed = input.fullName.trim();
      if (!trimmed) throw new AppError(400, "VALIDATION_ERROR", "Display name cannot be empty.");
      patch.fullName = trimmed;
    }
    if (input.phone !== undefined) patch.phone = input.phone?.trim() || null;
    if (input.roleId !== undefined) patch.roleId = nextRole.id;
    if (input.isActive !== undefined) {
      patch.isActive = input.isActive;
      patch.deactivatedAt = input.isActive ? null : new Date();
      if (!input.isActive) patch.onShift = false;
    }

    const [updated] = await tx
      .update(users)
      .set(patch)
      .where(eq(users.id, targetUserId))
      .returning();

    if (!updated) {
      throw new AppError(500, "USER_UPDATE_FAILED", "Could not update staff user.");
    }

    const auditAction =
      input.isActive === false && existing.isActive
        ? "staff.deactivated"
        : input.isActive === true && !existing.isActive
          ? "staff.reactivated"
          : input.roleId !== undefined && input.roleId !== existing.roleId
            ? "staff.role_changed"
            : "staff.updated";

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: auditAction,
      entityType: "user",
      entityId: updated.id,
      before: {
        fullName: existing.fullName,
        phone: existing.phone,
        roleId: existing.roleId,
        roleKey: existing.roleKey,
        isActive: existing.isActive,
      },
      after: {
        fullName: updated.fullName,
        phone: updated.phone,
        roleId: nextRole.id,
        roleKey: nextRole.key,
        isActive: updated.isActive,
      },
      reason: input.reason?.trim() || null,
    });

    return {
      id: updated.id,
      fullName: updated.fullName,
      email: updated.email,
      phone: updated.phone,
      roleId: updated.roleId,
      roleKey: nextRole.key,
      roleName: nextRole.name,
      isActive: updated.isActive,
      onShift: updated.onShift,
      deactivatedAt: updated.deactivatedAt?.toISOString() ?? null,
    };
  });
}

// ---------------------------------------------------------------------------
// Role & permission management (DEC-03, DEC-40)
// ---------------------------------------------------------------------------

export async function listRolesAndPermissions(db: Database, actor: AuthenticatedUser) {
  assertCanViewStaffList(actor);

  const [roleRows, permRows, mappingRows, activeCounts] = await Promise.all([
    db
      .select()
      .from(roles)
      .where(eq(roles.businessId, actor.businessId))
      .orderBy(desc(roles.isSystem), asc(roles.name)),
    db.select().from(permissions).orderBy(asc(permissions.key)),
    db
      .select({
        roleId: rolePermissions.roleId,
        permissionKey: permissions.key,
      })
      .from(rolePermissions)
      .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
      .innerJoin(roles, eq(roles.id, rolePermissions.roleId))
      .where(eq(roles.businessId, actor.businessId)),
    db.execute<{ role_id: string; active_count: number }>(sql`
      SELECT role_id, COUNT(*) FILTER (WHERE is_active = true)::int AS active_count
      FROM public.users
      WHERE business_id = ${actor.businessId}::uuid
      GROUP BY role_id
    `),
  ]);

  const permsByRole = new Map<string, string[]>();
  for (const m of mappingRows) {
    const arr = permsByRole.get(m.roleId) ?? [];
    arr.push(m.permissionKey);
    permsByRole.set(m.roleId, arr);
  }
  const countMap = new Map(activeCounts.map((c) => [c.role_id, c.active_count]));

  return {
    roles: roleRows.map((r) => ({
      id: r.id,
      key: r.key,
      name: r.name,
      isSystem: r.isSystem,
      activeUserCount: countMap.get(r.id) ?? 0,
      permissionKeys: (permsByRole.get(r.id) ?? []).sort(),
    })),
    permissions: permRows.map((p) => ({ id: p.id, key: p.key, description: p.description })),
  };
}

export async function createCustomRole(
  db: Database,
  actor: AuthenticatedUser,
  input: { key: string; name: string; permissionKeys: string[] },
) {
  // DEC-03 / DEC-40: Owner only. Managers cannot create roles or grant permissions.
  assertCanManageStaff(actor, { action: "change_permissions" });

  const key = input.key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_");
  const name = input.name.trim();
  if (!key || !name) {
    throw new AppError(400, "VALIDATION_ERROR", "Role key and name are required.");
  }

  for (const p of input.permissionKeys) {
    if (!isPermissionKey(p)) {
      throw new AppError(400, "INVALID_PERMISSION_KEY", `Unknown permission key: ${p}`);
    }
  }
  const uniqueKeys = Array.from(new Set(input.permissionKeys)).sort();

  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(roles)
        .values({
          businessId: actor.businessId,
          key,
          name,
          isSystem: false,
        })
        .returning();

      if (!created) {
        throw new AppError(500, "ROLE_CREATE_FAILED", "Could not create role.");
      }

      if (uniqueKeys.length > 0) {
        const permRows = await tx
          .select({ id: permissions.id, key: permissions.key })
          .from(permissions)
          .where(inArray(permissions.key, uniqueKeys));
        await tx.insert(rolePermissions).values(
          permRows.map((p) => ({
            roleId: created.id,
            permissionId: p.id,
          })),
        );
      }

      await writeAudit(tx, {
        businessId: actor.businessId,
        actorUserId: actor.id,
        action: "role.created",
        entityType: "role",
        entityId: created.id,
        before: null,
        after: { key: created.key, name: created.name, permissionKeys: uniqueKeys },
      });

      return {
        id: created.id,
        key: created.key,
        name: created.name,
        isSystem: created.isSystem,
        activeUserCount: 0,
        permissionKeys: uniqueKeys,
      };
    });
  } catch (err) {
    if (getPgErrorCode(err) === "23505") {
      throw new AppError(409, "ROLE_KEY_EXISTS", `A role with key "${key}" already exists.`);
    }
    throw err;
  }
}

export async function updateRole(
  db: Database,
  actor: AuthenticatedUser,
  roleId: string,
  input: { key?: string; name?: string; permissionKeys?: string[] },
) {
  // DEC-03 / DEC-40: Owner only. Manager receives 403 even on custom roles.
  assertCanManageStaff(actor, { action: "change_permissions" });

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(roles)
      .where(and(eq(roles.id, roleId), eq(roles.businessId, actor.businessId)))
      .limit(1);

    if (!existing) {
      throw new AppError(404, "ROLE_NOT_FOUND", "Role not found.");
    }

    if (input.key !== undefined && input.key.trim().toLowerCase() !== existing.key) {
      if (existing.isSystem) {
        throw new AppError(400, "SYSTEM_ROLE_KEY_IMMUTABLE", "System role keys cannot be changed.");
      }
    }

    const currentPermRows = await tx
      .select({ key: permissions.key })
      .from(rolePermissions)
      .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
      .where(eq(rolePermissions.roleId, existing.id));
    const beforePerms = currentPermRows.map((p) => p.key).sort();

    let afterPerms = beforePerms;
    if (input.permissionKeys !== undefined) {
      for (const p of input.permissionKeys) {
        if (!isPermissionKey(p)) {
          throw new AppError(400, "INVALID_PERMISSION_KEY", `Unknown permission key: ${p}`);
        }
      }
      afterPerms = Array.from(new Set(input.permissionKeys)).sort();

      // Prevent Owner lockout (DEC-40).
      if (existing.key === "owner" && !afterPerms.includes("staff.manage")) {
        throw new AppError(
          400,
          "OWNER_LOCKOUT_PREVENTED",
          "Cannot remove staff.manage from the Owner role.",
        );
      }

      await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, existing.id));
      if (afterPerms.length > 0) {
        const permRows = await tx
          .select({ id: permissions.id })
          .from(permissions)
          .where(inArray(permissions.key, afterPerms));
        await tx.insert(rolePermissions).values(
          permRows.map((p) => ({
            roleId: existing.id,
            permissionId: p.id,
          })),
        );
      }
    }

    const nextName = input.name !== undefined ? input.name.trim() : existing.name;
    if (!nextName) {
      throw new AppError(400, "VALIDATION_ERROR", "Role name cannot be empty.");
    }

    const nextKey =
      !existing.isSystem && input.key !== undefined
        ? input.key
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_]/g, "_")
        : existing.key;

    const [updated] = await tx
      .update(roles)
      .set({ name: nextName, key: nextKey })
      .where(eq(roles.id, existing.id))
      .returning();

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: input.permissionKeys !== undefined ? "role.permissions_updated" : "role.updated",
      entityType: "role",
      entityId: existing.id,
      before: { key: existing.key, name: existing.name, permissionKeys: beforePerms },
      after: { key: updated!.key, name: updated!.name, permissionKeys: afterPerms },
    });

    return {
      id: updated!.id,
      key: updated!.key,
      name: updated!.name,
      isSystem: updated!.isSystem,
      permissionKeys: afterPerms as PermissionKey[],
    };
  });
}

export async function deleteCustomRole(db: Database, actor: AuthenticatedUser, roleId: string) {
  assertCanManageStaff(actor, { action: "change_permissions" });

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(roles)
      .where(and(eq(roles.id, roleId), eq(roles.businessId, actor.businessId)))
      .limit(1);

    if (!existing) {
      throw new AppError(404, "ROLE_NOT_FOUND", "Role not found.");
    }
    if (existing.isSystem) {
      throw new AppError(409, "SYSTEM_ROLE_PROTECTED", "System roles cannot be deleted.");
    }

    const [userCounts] = await tx.execute<{ active_count: number; total_count: number }>(sql`
      SELECT
        COUNT(*) FILTER (WHERE is_active = true)::int AS active_count,
        COUNT(*)::int AS total_count
      FROM public.users
      WHERE role_id = ${roleId}::uuid
    `);

    if ((userCounts?.active_count ?? 0) > 0) {
      throw new AppError(
        409,
        "ROLE_HAS_ACTIVE_USERS",
        "Cannot delete a role that still has active users assigned.",
      );
    }
    if ((userCounts?.total_count ?? 0) > 0) {
      throw new AppError(
        409,
        "ROLE_IN_USE",
        "Cannot delete a role referenced by historical deactivated user accounts.",
      );
    }

    await tx.delete(roles).where(eq(roles.id, roleId));

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "role.deleted",
      entityType: "role",
      entityId: roleId,
      before: { key: existing.key, name: existing.name },
      after: null,
    });

    return { deleted: true, id: roleId };
  });
}

// ---------------------------------------------------------------------------
// Shift status (SEC-05)
// ---------------------------------------------------------------------------

export async function setOwnShiftStatus(db: Database, actor: AuthenticatedUser, onShift: boolean) {
  return db.transaction(async (tx) => {
    const [beforeRow] = await tx
      .select({ onShift: users.onShift })
      .from(users)
      .where(eq(users.id, actor.id))
      .limit(1);

    const now = new Date();
    const [updated] = await tx
      .update(users)
      .set({ onShift, lastSeenAt: now, updatedAt: now })
      .where(eq(users.id, actor.id))
      .returning({
        id: users.id,
        onShift: users.onShift,
        lastSeenAt: users.lastSeenAt,
      });

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "staff.shift_changed",
      entityType: "user",
      entityId: actor.id,
      before: { onShift: beforeRow?.onShift ?? false },
      after: { onShift: updated!.onShift },
    });

    return {
      id: updated!.id,
      onShift: updated!.onShift,
      lastSeenAt: updated!.lastSeenAt?.toISOString() ?? null,
    };
  });
}

export async function listOnShiftStaff(db: Database, actor: AuthenticatedUser) {
  // PRD 4.1 / SEC-05: Only Owner and Manager see other users' shift status.
  assertCanViewStaffList(actor);

  const rows = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      roleKey: roles.key,
      roleName: roles.name,
      onShift: users.onShift,
      lastSeenAt: users.lastSeenAt,
    })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .where(and(eq(users.businessId, actor.businessId), eq(users.isActive, true)))
    .orderBy(desc(users.onShift), asc(users.fullName));

  return rows.map((r) => ({
    ...r,
    lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
  }));
}

// ---------------------------------------------------------------------------
// Read-only Audit Log Viewer (`audit.view`)
// ---------------------------------------------------------------------------

export async function queryAuditLogs(
  db: Database,
  actor: AuthenticatedUser,
  filters?: {
    actorUserId?: string;
    action?: string;
    entityType?: string;
    entityId?: string;
    fromIst?: string;
    toIst?: string;
    limit?: number;
  },
) {
  requirePermission(actor, "audit.view");

  const conditions = [sql`a.business_id = ${actor.businessId}::uuid`];
  if (filters?.actorUserId) {
    conditions.push(sql`a.actor_user_id = ${filters.actorUserId}::uuid`);
  }
  if (filters?.action?.trim()) {
    conditions.push(sql`a.action ILIKE ${`%${filters.action.trim()}%`}`);
  }
  if (filters?.entityType?.trim()) {
    conditions.push(sql`a.entity_type = ${filters.entityType.trim()}`);
  }
  if (filters?.entityId?.trim()) {
    conditions.push(sql`a.entity_id = ${filters.entityId.trim()}`);
  }
  if (filters?.fromIst || filters?.toIst) {
    const fromIst = filters.fromIst ?? filters.toIst!;
    const toIst = filters.toIst ?? fromIst;
    const { startUtc, endExclusiveUtc } = istDateRangeToUtcBounds(fromIst, toIst);
    conditions.push(
      sql`a.created_at >= ${startUtc.toISOString()}::timestamptz AND a.created_at < ${endExclusiveUtc.toISOString()}::timestamptz`,
    );
  }

  const limit = Math.min(Math.max(filters?.limit ?? 100, 1), 500);

  const rows = await db.execute<{
    id: string;
    actor_user_id: string | null;
    actor_name: string | null;
    actor_email: string | null;
    action: string;
    entity_type: string;
    entity_id: string;
    before_json: unknown;
    after_json: unknown;
    reason: string | null;
    created_at: Date;
  }>(sql`
    SELECT
      a.id::text,
      a.actor_user_id,
      u.full_name AS actor_name,
      u.email AS actor_email,
      a.action,
      a.entity_type,
      a.entity_id,
      a.before_json,
      a.after_json,
      a.reason,
      a.created_at
    FROM public.audit_logs a
    LEFT JOIN public.users u ON u.id = a.actor_user_id
    WHERE ${sql.join(conditions, sql` AND `)}
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT ${limit}
  `);

  return rows.map((r) => ({
    id: r.id,
    actorUserId: r.actor_user_id,
    actorName: r.actor_name,
    actorEmail: r.actor_email,
    action: r.action,
    entityType: r.entity_type,
    entityId: r.entity_id,
    beforeJson: r.before_json,
    afterJson: r.after_json,
    reason: r.reason,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

export { auditLogs };
