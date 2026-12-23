import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { isAggregatorApiEnabled } from "@/lib/env";
import { ALLOWED_ORDER_TRANSITIONS, ORDER_STATUSES, type OrderStatus } from "@/lib/order-state";
import type { ReceiptPaperWidth } from "@/lib/print";
import { assertCanManageSetting, assertCanViewSettings } from "@/server/auth/policies";
import type { AuthenticatedUser } from "@/server/auth/session";
import type { Database } from "@/server/db";
import {
  businessSettings,
  categories,
  orderTargets,
  tillPrinterSettings,
} from "@/server/db/schema";
import { writeAudit } from "./audit";

export const DEFAULT_TILL_NAME = "Main";
export const EDITABLE_FEATURE_FLAG_KEYS = ["AGGREGATOR_API_ENABLED"] as const;
export type EditableFeatureFlagKey = (typeof EDITABLE_FEATURE_FLAG_KEYS)[number];

// ---------------------------------------------------------------------------
// Printer settings per till (WP-17)
// ---------------------------------------------------------------------------

export const upsertTillPrinterSchema = z.object({
  tillName: z
    .string()
    .trim()
    .min(1, "Till name is required.")
    .max(60, "Till name must be 60 characters or fewer."),
  paperWidth: z.enum(["58mm", "80mm"]),
  printerLabel: z
    .string()
    .trim()
    .max(120, "Printer label must be 120 characters or fewer.")
    .optional()
    .nullable(),
  kitchenTicketEnabled: z.boolean(),
});

export type UpsertTillPrinterInput = z.infer<typeof upsertTillPrinterSchema>;

export interface TillPrinterSettingDto {
  id: string | null;
  tillName: string;
  paperWidth: ReceiptPaperWidth;
  printerLabel: string | null;
  kitchenTicketEnabled: boolean;
  configured: boolean;
  updatedAt: string | null;
}

export function normalizeTillName(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  return trimmed.length > 0 ? trimmed.slice(0, 60) : DEFAULT_TILL_NAME;
}

/**
 * Internal helper used by WP-11 print routes (after print-route authorization succeeds)
 * to load the database-configured paper width for a till (replaces temporary `?width=` / localStorage).
 */
export async function getEffectiveTillPrinterSetting(
  db: Database,
  businessId: string,
  tillNameRaw?: string | null,
): Promise<TillPrinterSettingDto> {
  const tillName = normalizeTillName(tillNameRaw);
  const [row] = await db
    .select()
    .from(tillPrinterSettings)
    .where(
      and(
        eq(tillPrinterSettings.businessId, businessId),
        eq(tillPrinterSettings.tillName, tillName),
      ),
    )
    .limit(1);

  if (!row) {
    return {
      id: null,
      tillName,
      paperWidth: "80mm",
      printerLabel: null,
      kitchenTicketEnabled: false,
      configured: false,
      updatedAt: null,
    };
  }

  return {
    id: row.id,
    tillName: row.tillName,
    paperWidth: row.paperWidth === "58mm" ? "58mm" : "80mm",
    printerLabel: row.printerLabel,
    kitchenTicketEnabled: row.kitchenTicketEnabled,
    configured: true,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listTillPrinterSettings(
  db: Database,
  actor: AuthenticatedUser,
): Promise<TillPrinterSettingDto[]> {
  assertCanViewSettings(actor);

  const rows = await db
    .select()
    .from(tillPrinterSettings)
    .where(eq(tillPrinterSettings.businessId, actor.businessId))
    .orderBy(asc(tillPrinterSettings.tillName));

  if (rows.length === 0) {
    return [
      {
        id: null,
        tillName: DEFAULT_TILL_NAME,
        paperWidth: "80mm",
        printerLabel: null,
        kitchenTicketEnabled: false,
        configured: false,
        updatedAt: null,
      },
    ];
  }

  return rows.map((row) => ({
    id: row.id,
    tillName: row.tillName,
    paperWidth: row.paperWidth === "58mm" ? "58mm" : "80mm",
    printerLabel: row.printerLabel,
    kitchenTicketEnabled: row.kitchenTicketEnabled,
    configured: true,
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function upsertTillPrinterSetting(
  db: Database,
  actor: AuthenticatedUser,
  rawInput: UpsertTillPrinterInput,
): Promise<TillPrinterSettingDto> {
  // DEC-03: Owner and Manager may manage printer settings; Cashier/Kitchen/Dispatch get 403.
  assertCanManageSetting(actor, "printers");
  const input = upsertTillPrinterSchema.parse(rawInput);
  const printerLabel =
    input.printerLabel && input.printerLabel.length > 0 ? input.printerLabel : null;

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(tillPrinterSettings)
      .where(
        and(
          eq(tillPrinterSettings.businessId, actor.businessId),
          eq(tillPrinterSettings.tillName, input.tillName),
        ),
      )
      .limit(1);

    const before = existing
      ? {
          tillName: existing.tillName,
          paperWidth: existing.paperWidth,
          printerLabel: existing.printerLabel,
          kitchenTicketEnabled: existing.kitchenTicketEnabled,
        }
      : null;

    const now = new Date();
    const [saved] = existing
      ? await tx
          .update(tillPrinterSettings)
          .set({
            paperWidth: input.paperWidth,
            printerLabel,
            kitchenTicketEnabled: input.kitchenTicketEnabled,
            updatedBy: actor.id,
            updatedAt: now,
          })
          .where(eq(tillPrinterSettings.id, existing.id))
          .returning()
      : await tx
          .insert(tillPrinterSettings)
          .values({
            businessId: actor.businessId,
            tillName: input.tillName,
            paperWidth: input.paperWidth,
            printerLabel,
            kitchenTicketEnabled: input.kitchenTicketEnabled,
            updatedBy: actor.id,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

    const after = {
      tillName: saved!.tillName,
      paperWidth: saved!.paperWidth,
      printerLabel: saved!.printerLabel,
      kitchenTicketEnabled: saved!.kitchenTicketEnabled,
    };

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "printer_settings.updated",
      entityType: "till_printer_settings",
      entityId: `${actor.businessId}:${saved!.tillName}`,
      before,
      after,
    });

    return {
      id: saved!.id,
      tillName: saved!.tillName,
      paperWidth: saved!.paperWidth === "58mm" ? "58mm" : "80mm",
      printerLabel: saved!.printerLabel,
      kitchenTicketEnabled: saved!.kitchenTicketEnabled,
      configured: true,
      updatedAt: saved!.updatedAt.toISOString(),
    };
  });
}

// ---------------------------------------------------------------------------
// Canonical order statuses & targets (read-only view referencing WP-02 / PRD 5.1)
// ---------------------------------------------------------------------------

const STATUS_DESCRIPTIONS: Record<OrderStatus, { label: string; meaning: string }> = {
  NEW: {
    label: "New",
    meaning: "Order created and waiting to be accepted by the kitchen.",
  },
  ACCEPTED: {
    label: "Accepted",
    meaning: "Kitchen accepted the order. Recipe stock deduction runs at this step (D1).",
  },
  PREPARING: {
    label: "Preparing",
    meaning: "Preparation started. Kitchen target timer runs from this moment.",
  },
  READY: {
    label: "Ready",
    meaning: "All required items are prepared and waiting for dispatch or customer pickup.",
  },
  DISPATCHED: {
    label: "Dispatched / Picked up",
    meaning: "Handed to the delivery rider or picked up by the customer.",
  },
  COMPLETED: {
    label: "Completed",
    meaning:
      "Terminal state confirming delivery or pickup completion (requires PAID or manager override).",
  },
  CANCELLED: {
    label: "Cancelled",
    meaning:
      "Terminal state. Reason is required; stock is restored automatically only before PREPARING (D2).",
  },
};

export interface OrderStatusesAndTargetsDto {
  statuses: Array<{
    key: OrderStatus;
    label: string;
    meaning: string;
    allowedNext: readonly OrderStatus[];
  }>;
  targets: Array<{
    id: string;
    categoryId: string | null;
    categoryName: string;
    targetMinutes: number;
  }>;
}

export async function getOrderStatusesAndTargets(
  db: Database,
  actor: AuthenticatedUser,
): Promise<OrderStatusesAndTargetsDto> {
  assertCanViewSettings(actor);

  const [targetRows, catRows] = await Promise.all([
    db
      .select()
      .from(orderTargets)
      .where(eq(orderTargets.businessId, actor.businessId))
      .orderBy(asc(orderTargets.categoryId)),
    db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(eq(categories.businessId, actor.businessId))
      .orderBy(asc(categories.name)),
  ]);

  const catNameById = new Map(catRows.map((c) => [c.id, c.name]));

  return {
    statuses: ORDER_STATUSES.map((key) => ({
      key,
      label: STATUS_DESCRIPTIONS[key].label,
      meaning: STATUS_DESCRIPTIONS[key].meaning,
      allowedNext: ALLOWED_ORDER_TRANSITIONS[key],
    })),
    targets: targetRows.map((t) => ({
      id: t.id,
      categoryId: t.categoryId,
      categoryName: t.categoryId
        ? (catNameById.get(t.categoryId) ?? "Unknown category")
        : "Default (all categories)",
      targetMinutes: t.targetMinutes,
    })),
  };
}

// ---------------------------------------------------------------------------
// Integrations status & feature flags (reuses WP-08 isAggregatorApiEnabled)
// ---------------------------------------------------------------------------

/**
 * Resolves the effective AGGREGATOR_API_ENABLED flag using the single WP-08 mechanism:
 * DB override on `business_settings.aggregator_api_enabled` when non-null, otherwise
 * `isAggregatorApiEnabled(rawEnv)` from `src/lib/env.ts` (default false).
 */
export function resolveAggregatorApiEnabled(
  dbOverride: boolean | null | undefined,
  rawEnv: Record<string, string | undefined> = process.env,
): { enabled: boolean; source: "db_override" | "env_default" } {
  if (typeof dbOverride === "boolean") {
    return { enabled: dbOverride, source: "db_override" };
  }
  return { enabled: isAggregatorApiEnabled(rawEnv), source: "env_default" };
}

export interface FeatureFlagDto {
  key: EditableFeatureFlagKey;
  enabled: boolean;
  source: "db_override" | "env_default";
  description: string;
}

export interface IntegrationStatusItem {
  id: string;
  name: string;
  mode: string;
  statusLabel: string;
  staffNote: string;
  flagKey?: EditableFeatureFlagKey;
  flagEnabled?: boolean;
}

export interface IntegrationsStatusDto {
  flags: FeatureFlagDto[];
  integrations: IntegrationStatusItem[];
}

export async function getIntegrationsStatus(
  db: Database,
  actor: AuthenticatedUser,
): Promise<IntegrationsStatusDto> {
  assertCanViewSettings(actor);

  const [settingsRow] = await db
    .select({ aggregatorApiEnabled: businessSettings.aggregatorApiEnabled })
    .from(businessSettings)
    .where(eq(businessSettings.businessId, actor.businessId))
    .limit(1);

  const aggFlag = resolveAggregatorApiEnabled(settingsRow?.aggregatorApiEnabled);

  return {
    flags: [
      {
        key: "AGGREGATOR_API_ENABLED",
        enabled: aggFlag.enabled,
        source: aggFlag.source,
        description:
          "Controls whether official Zomato/Swiggy partner API sync is enabled. The API integration is not built yet, so enabling this flag makes no external network calls.",
      },
    ],
    integrations: [
      {
        id: "zomato",
        name: "Zomato",
        mode: "manual_fallback_active",
        statusLabel: "Manual fallback active; official API pending",
        staffNote:
          "Enter Zomato orders manually from the New Zomato order form with the aggregator order reference, total, and commission. Do not expect orders to appear automatically.",
        flagKey: "AGGREGATOR_API_ENABLED",
        flagEnabled: aggFlag.enabled,
      },
      {
        id: "swiggy",
        name: "Swiggy",
        mode: "manual_fallback_active",
        statusLabel: "Manual fallback active; official API pending",
        staffNote:
          "Enter Swiggy orders manually from the New Swiggy order form with the aggregator order reference, total, and commission. Official API sync awaits partner approval.",
        flagKey: "AGGREGATOR_API_ENABLED",
        flagEnabled: aggFlag.enabled,
      },
      {
        id: "whatsapp",
        name: "WhatsApp",
        mode: "manual_capture",
        statusLabel: "Manual capture (no automated messaging in MVP)",
        staffNote:
          "Staff read incoming WhatsApp messages and punch orders in via New WhatsApp order. Confirmation messages are not sent automatically by the POS.",
      },
      {
        id: "phone",
        name: "Phone",
        mode: "manual_punch_in",
        statusLabel: "Manual punch-in (no telephony)",
        staffNote:
          "Take phone calls normally and record orders using New phone order with phone lookup for returning customers.",
      },
      {
        id: "printing",
        name: "Printing",
        mode: "browser_print",
        statusLabel: "Browser print (D8)",
        staffNote:
          "Receipts and kitchen tickets open in the browser print dialog using each till's saved 58 mm or 80 mm width. Choose the physical printer in the browser dialog.",
      },
      {
        id: "cash_drawer",
        name: "Cash drawer",
        mode: "optional_not_connected",
        statusLabel: "Optional, not connected",
        staffNote:
          "No automatic drawer kick is configured in MVP. Staff open the drawer manually and reconcile cash using the Cash drawer screen.",
      },
    ],
  };
}

export const updateFeatureFlagSchema = z.object({
  key: z.literal("AGGREGATOR_API_ENABLED"),
  enabled: z.boolean(),
  reason: z.string().trim().max(300).optional(),
});

export async function updateFeatureFlag(
  db: Database,
  actor: AuthenticatedUser,
  rawInput: z.infer<typeof updateFeatureFlagSchema>,
): Promise<FeatureFlagDto> {
  // DEC-03 / WP-17: Feature flags are security/platform settings -> Owner ONLY (403 for Manager).
  assertCanManageSetting(actor, "security");
  const input = updateFeatureFlagSchema.parse(rawInput);

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ aggregatorApiEnabled: businessSettings.aggregatorApiEnabled })
      .from(businessSettings)
      .where(eq(businessSettings.businessId, actor.businessId))
      .limit(1);

    const beforeResolved = resolveAggregatorApiEnabled(existing?.aggregatorApiEnabled);
    const now = new Date();

    if (existing) {
      await tx
        .update(businessSettings)
        .set({ aggregatorApiEnabled: input.enabled, updatedAt: now })
        .where(eq(businessSettings.businessId, actor.businessId));
    } else {
      await tx.insert(businessSettings).values({
        businessId: actor.businessId,
        aggregatorApiEnabled: input.enabled,
        updatedAt: now,
      });
    }

    const afterResolved = resolveAggregatorApiEnabled(input.enabled);

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "feature_flag.updated",
      entityType: "feature_flag",
      entityId: input.key,
      before: {
        key: input.key,
        enabled: beforeResolved.enabled,
        source: beforeResolved.source,
      },
      after: {
        key: input.key,
        enabled: afterResolved.enabled,
        source: afterResolved.source,
      },
      reason: input.reason || null,
    });

    return {
      key: input.key,
      enabled: afterResolved.enabled,
      source: afterResolved.source,
      description:
        "Controls whether official Zomato/Swiggy partner API sync is enabled. The API integration is not built yet, so enabling this flag makes no external network calls.",
    };
  });
}
