import { AuthError } from "./errors";
import type { AuthenticatedUser } from "./session";

export type StaffAction = "create" | "edit" | "deactivate" | "assign_role" | "change_permissions";

const MANAGER_ALLOWED_TARGET_ROLES = new Set(["cashier", "kitchen", "dispatch"]);

export interface StaffManagementIntent {
  action: StaffAction;
  /** Role key of the existing user being edited/deactivated/reassigned (omit for create). */
  currentRoleKey?: string;
  /** Role key being assigned on create or assign_role. */
  targetRoleKey?: string;
}

/**
 * Enforces DEC-03 boundaries for staff administration:
 * - Owner: unrestricted access (holds `staff.manage`).
 * - Manager: may create, edit, and deactivate Cashier, Kitchen, and Dispatch users.
 *   May NOT create or change Owner/Manager users, assign Owner/Manager roles,
 *   or change permission sets.
 * - All other roles: denied (403).
 */
export function assertCanManageStaff(
  actor: AuthenticatedUser | null | undefined,
  intent: StaffManagementIntent,
): asserts actor is AuthenticatedUser {
  if (!actor) {
    throw new AuthError(401, "UNAUTHENTICATED", "Sign in is required.");
  }
  if (!actor.isActive) {
    throw new AuthError(401, "ACCOUNT_DEACTIVATED", "This account has been deactivated.");
  }

  if (actor.permissions.has("staff.manage")) {
    return;
  }

  if (actor.roleKey !== "manager") {
    throw new AuthError(403, "FORBIDDEN", "Missing required permission: staff.manage");
  }

  if (intent.action === "change_permissions") {
    throw new AuthError(403, "FORBIDDEN", "Only the Owner can change permission sets.");
  }

  if (intent.currentRoleKey && !MANAGER_ALLOWED_TARGET_ROLES.has(intent.currentRoleKey)) {
    throw new AuthError(
      403,
      "FORBIDDEN",
      "Managers cannot modify Owner or Manager accounts.",
    );
  }

  if (intent.action === "assign_role") {
    if (!intent.targetRoleKey || !MANAGER_ALLOWED_TARGET_ROLES.has(intent.targetRoleKey)) {
      throw new AuthError(
        403,
        "FORBIDDEN",
        "Managers cannot assign Owner or Manager roles.",
      );
    }
    return;
  }

  if (intent.targetRoleKey && !MANAGER_ALLOWED_TARGET_ROLES.has(intent.targetRoleKey)) {
    throw new AuthError(
      403,
      "FORBIDDEN",
      "Managers can only manage Cashier, Kitchen, and Dispatch accounts.",
    );
  }
}

export type SettingScope =
  | "business_profile"
  | "invoice_identity"
  | "tax_config"
  | "security"
  | "refund_limit_edit"
  | "operating_hours"
  | "order_targets"
  | "kds"
  | "printers"
  | "discount_max"
  | "refund_limit_display"
  | "operational";

const OWNER_ONLY_SETTING_SCOPES = new Set<SettingScope>([
  "business_profile",
  "invoice_identity",
  "tax_config",
  "security",
  "refund_limit_edit",
]);

const MANAGER_ALLOWED_SETTING_SCOPES = new Set<SettingScope>([
  "operating_hours",
  "order_targets",
  "kds",
  "printers",
  "discount_max",
  "refund_limit_display",
  "operational",
]);

export function canViewSettings(actor: AuthenticatedUser | null | undefined): boolean {
  if (!actor || !actor.isActive) return false;
  return actor.permissions.has("settings.manage") || actor.roleKey === "manager";
}

export function canEditSetting(
  actor: AuthenticatedUser | null | undefined,
  scope: SettingScope,
): boolean {
  if (!actor || !actor.isActive) return false;
  if (actor.permissions.has("settings.manage")) return true;
  if (actor.roleKey === "manager" && MANAGER_ALLOWED_SETTING_SCOPES.has(scope)) {
    return scope !== "refund_limit_display";
  }
  return false;
}

/**
 * Enforces DEC-03 boundaries for settings mutations:
 * - Owner: unrestricted access (holds `settings.manage`).
 * - Manager: may modify operational settings (operating hours, KDS targets, KDS sound,
 *   printers, max discount, default source / operational notice). May NOT modify
 *   ownership/business profile, invoice identity (`invoice_prefix`), tax configuration,
 *   manager refund limit value, or security settings.
 * - All other roles: denied (403).
 */
export function assertCanManageSetting(
  actor: AuthenticatedUser | null | undefined,
  scope: SettingScope,
): asserts actor is AuthenticatedUser {
  if (!actor) {
    throw new AuthError(401, "UNAUTHENTICATED", "Sign in is required.");
  }
  if (!actor.isActive) {
    throw new AuthError(401, "ACCOUNT_DEACTIVATED", "This account has been deactivated.");
  }

  if (actor.permissions.has("settings.manage")) {
    return;
  }

  if (actor.roleKey !== "manager") {
    throw new AuthError(403, "FORBIDDEN", "Missing required permission: settings.manage");
  }

  if (OWNER_ONLY_SETTING_SCOPES.has(scope) || scope === "refund_limit_display") {
    throw new AuthError(
      403,
      "FORBIDDEN",
      `Only the Owner can modify ${scope.replaceAll("_", " ")}.`,
    );
  }
}

export function assertCanViewSettings(
  actor: AuthenticatedUser | null | undefined,
): asserts actor is AuthenticatedUser {
  if (!actor) {
    throw new AuthError(401, "UNAUTHENTICATED", "Sign in is required.");
  }
  if (!actor.isActive) {
    throw new AuthError(401, "ACCOUNT_DEACTIVATED", "This account has been deactivated.");
  }
  if (!canViewSettings(actor)) {
    throw new AuthError(403, "FORBIDDEN", "Only Owner and Manager can view settings.");
  }
}
