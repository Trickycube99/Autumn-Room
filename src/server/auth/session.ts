import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { isTrustedDeviceSessionEnabled } from "@/lib/env";
import { isPermissionKey, type PermissionKey } from "@/lib/permissions";
import { getDb } from "@/server/db";
import { permissions, rolePermissions, roles, users } from "@/server/db/schema";
import {
  DEVICE_TRUST_COOKIE,
  LAST_ACTIVITY_COOKIE,
  REAUTH_AT_COOKIE,
  REAUTH_WINDOW_MS,
  getSessionTimeoutMs,
  sessionCookieOptions,
  signTimestamp,
  verifyDeviceTrust,
  verifySignedTimestamp,
} from "./cookies";
import { AuthError } from "./errors";
import { createSupabaseServerClient } from "./supabase";

export interface AuthenticatedUser {
  id: string;
  businessId: string;
  fullName: string;
  email: string | null;
  roleId: string;
  roleKey: string;
  roleName: string;
  permissions: Set<PermissionKey>;
  isActive: boolean;
  onShift: boolean;
  lastSeenAt: Date | null;
}

export function serializeUserSummary(user: AuthenticatedUser) {
  return {
    id: user.id,
    businessId: user.businessId,
    fullName: user.fullName,
    email: user.email,
    roleKey: user.roleKey,
    roleName: user.roleName,
    permissions: Array.from(user.permissions).sort(),
    onShift: user.onShift,
  };
}

export async function loadUserWithPermissions(userId: string): Promise<AuthenticatedUser | null> {
  const db = getDb();

  const [row] = await db
    .select({
      id: users.id,
      businessId: users.businessId,
      fullName: users.fullName,
      email: users.email,
      roleId: users.roleId,
      roleKey: roles.key,
      roleName: roles.name,
      isActive: users.isActive,
      onShift: users.onShift,
      lastSeenAt: users.lastSeenAt,
    })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .where(eq(users.id, userId))
    .limit(1);

  if (!row) {
    return null;
  }

  const permRows = await db
    .select({ key: permissions.key })
    .from(rolePermissions)
    .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
    .where(eq(rolePermissions.roleId, row.roleId));

  const permSet = new Set<PermissionKey>();
  for (const p of permRows) {
    if (isPermissionKey(p.key)) {
      permSet.add(p.key);
    }
  }

  return {
    id: row.id,
    businessId: row.businessId,
    fullName: row.fullName,
    email: row.email,
    roleId: row.roleId,
    roleKey: row.roleKey,
    roleName: row.roleName,
    permissions: permSet,
    isActive: row.isActive,
    onShift: row.onShift,
    lastSeenAt: row.lastSeenAt,
  };
}

export interface GetCurrentUserOptions {
  /** Set true inside route handlers that should slide the 12h activity window. */
  touchActivity?: boolean;
  request?: Request;
}

/**
 * Loads the authenticated user from Supabase Auth (JWT verified with Auth server),
 * enforces the 12-hour desktop inactivity timeout, and loads role/permissions from DB.
 */
export async function getCurrentUser(
  options: GetCurrentUserOptions = {},
): Promise<{ user: AuthenticatedUser | null; reason?: "timeout" | "deactivated" }> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user: authUser },
    error,
  } = await supabase.auth.getUser();

  if (error || !authUser) {
    return { user: null };
  }

  const cookieStore = await cookies();
  const lastActivityRaw = cookieStore.get(LAST_ACTIVITY_COOKIE)?.value;
  const lastActivityMs = verifySignedTimestamp(lastActivityRaw, authUser.id);
  const deviceTrustRaw = cookieStore.get(DEVICE_TRUST_COOKIE)?.value;
  const isTrustedDevice = verifyDeviceTrust(deviceTrustRaw, authUser.id);
  const timeoutMs = getSessionTimeoutMs(isTrustedDevice, isTrustedDeviceSessionEnabled());
  const now = Date.now();

  if (lastActivityMs === null || now - lastActivityMs > timeoutMs) {
    return { user: null, reason: "timeout" };
  }

  const appUser = await loadUserWithPermissions(authUser.id);
  if (!appUser) {
    return { user: null };
  }

  if (!appUser.isActive) {
    return { user: null, reason: "deactivated" };
  }

  if (options.touchActivity) {
    try {
      const signed = signTimestamp(now, appUser.id);
      cookieStore.set(
        LAST_ACTIVITY_COOKIE,
        signed,
        sessionCookieOptions(Math.floor(timeoutMs / 1000), options.request),
      );
    } catch {
      // Ignored in Server Components where cookie mutation is disallowed.
    }
  }

  return { user: appUser };
}

export async function requireUser(options: GetCurrentUserOptions = {}): Promise<AuthenticatedUser> {
  const { user, reason } = await getCurrentUser(options);
  if (!user) {
    if (reason === "timeout") {
      throw new AuthError(
        401,
        "SESSION_EXPIRED",
        "Your session expired after 12 hours of inactivity.",
      );
    }
    if (reason === "deactivated") {
      throw new AuthError(401, "ACCOUNT_DEACTIVATED", "This account has been deactivated.");
    }
    throw new AuthError(401, "UNAUTHENTICATED", "Sign in is required.");
  }
  return user;
}

/**
 * Pure server-side authorization guard. Throws 401 if unauthenticated or
 * 403 if the user lacks the required permission key.
 */
export function requirePermission(
  user: AuthenticatedUser | null | undefined,
  key: PermissionKey,
): asserts user is AuthenticatedUser {
  if (!user) {
    throw new AuthError(401, "UNAUTHENTICATED", "Sign in is required.");
  }
  if (!user.isActive) {
    throw new AuthError(401, "ACCOUNT_DEACTIVATED", "This account has been deactivated.");
  }
  if (!user.permissions.has(key)) {
    throw new AuthError(403, "FORBIDDEN", `Missing required permission: ${key}`);
  }
}

/**
 * Verifies the user recently re-entered their password (within REAUTH_WINDOW_MS)
 * before performing a sensitive action.
 */
export async function requireRecentReauth(user: AuthenticatedUser): Promise<void> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(REAUTH_AT_COOKIE)?.value;
  const verifiedAt = verifySignedTimestamp(raw, user.id);

  if (verifiedAt === null || Date.now() - verifiedAt > REAUTH_WINDOW_MS) {
    throw new AuthError(
      403,
      "REAUTH_REQUIRED",
      "Please re-enter your password to confirm this sensitive action.",
    );
  }
}

/**
 * Convenience guard for server actions: verifies session, inactivity window,
 * active status, and permission key in one call.
 */
export async function requireActionPermission(key: PermissionKey): Promise<AuthenticatedUser> {
  const user = await requireUser();
  requirePermission(user, key);
  return user;
}
