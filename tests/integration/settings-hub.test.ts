import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { execFileSync } from "child_process";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import { ORDER_STATUSES } from "@/lib/order-state";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import {
  auditLogs,
  businesses,
  businessSettings,
  orderTargets,
  roles,
  users,
} from "@/server/db/schema";
import { seedIdentity } from "@/server/db/seed-identity";
import {
  getEffectiveTillPrinterSetting,
  getIntegrationsStatus,
  getOrderStatusesAndTargets,
  listTillPrinterSettings,
  resolveAggregatorApiEnabled,
  updateFeatureFlag,
  upsertTillPrinterSetting,
} from "@/server/services/settings-hub";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

describe("WP-17 printer settings, order statuses, integrations status, and feature flags", () => {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const businessId = randomUUID();
  let owner: AuthenticatedUser;
  let manager: AuthenticatedUser;
  let cashier: AuthenticatedUser;
  let kitchen: AuthenticatedUser;
  let dispatch: AuthenticatedUser;

  beforeAll(async () => {
    const db = getDb();
    await seedIdentity(db);

    await db.insert(businesses).values({
      id: businessId,
      name: `WP17 Kitchen ${tag}`,
      invoicePrefix: `P${tag.slice(0, 3)}`,
    });
    await db.insert(businessSettings).values({ businessId });
    await db.insert(orderTargets).values({
      businessId,
      categoryId: null,
      targetMinutes: 18,
    });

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

    async function makeActor(
      label: string,
      roleKey: "owner" | "manager" | "cashier" | "kitchen" | "dispatch",
    ): Promise<AuthenticatedUser> {
      const id = randomUUID();
      const email = `wp17-${label}-${tag.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId,
        fullName: `WP17 ${label} ${tag}`,
        email,
        roleId: roleIdByKey.get(roleKey)!,
      });
      return {
        id,
        businessId,
        fullName: `WP17 ${label} ${tag}`,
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

  it("persists printer settings per till, audits changes, and enforces Manager vs Cashier/Kitchen 403", async () => {
    const db = getDb();

    // Unconfigured till defaults to 80mm / kitchenTicketEnabled false
    const defaultMain = await getEffectiveTillPrinterSetting(db, businessId, "Main");
    expect(defaultMain.configured).toBe(false);
    expect(defaultMain.paperWidth).toBe("80mm");
    expect(defaultMain.kitchenTicketEnabled).toBe(false);

    // Manager CAN configure Main till (DEC-03)
    const savedMain = await upsertTillPrinterSetting(db, manager, {
      tillName: "Main",
      paperWidth: "58mm",
      printerLabel: "Counter Epson TM-T82X",
      kitchenTicketEnabled: true,
    });
    expect(savedMain.paperWidth).toBe("58mm");
    expect(savedMain.kitchenTicketEnabled).toBe(true);
    expect(savedMain.printerLabel).toBe("Counter Epson TM-T82X");

    // Second till keeps independent width
    await upsertTillPrinterSetting(db, owner, {
      tillName: "Dispatch",
      paperWidth: "80mm",
      printerLabel: "Dispatch Thermal",
      kitchenTicketEnabled: false,
    });
    expect((await getEffectiveTillPrinterSetting(db, businessId, "Main")).paperWidth).toBe("58mm");
    expect((await getEffectiveTillPrinterSetting(db, businessId, "Dispatch")).paperWidth).toBe(
      "80mm",
    );

    // Update Main back to 80mm and verify audit has before & after
    await upsertTillPrinterSetting(db, manager, {
      tillName: "Main",
      paperWidth: "80mm",
      printerLabel: "Counter Wide",
      kitchenTicketEnabled: false,
    });
    const printerAudits = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.businessId, businessId),
          eq(auditLogs.action, "printer_settings.updated"),
          eq(auditLogs.entityId, `${businessId}:Main`),
        ),
      );
    expect(printerAudits.length).toBe(2);
    expect(printerAudits[1]?.beforeJson).toMatchObject({
      tillName: "Main",
      paperWidth: "58mm",
      kitchenTicketEnabled: true,
    });
    expect(printerAudits[1]?.afterJson).toMatchObject({
      tillName: "Main",
      paperWidth: "80mm",
      kitchenTicketEnabled: false,
    });

    const list = await listTillPrinterSettings(db, owner);
    expect(list.map((p) => p.tillName)).toEqual(["Dispatch", "Main"]);

    // Cashier, Kitchen, and Dispatch receive 403 on printer mutations and management reads
    for (const disallowed of [cashier, kitchen, dispatch]) {
      await expect(
        upsertTillPrinterSetting(db, disallowed, {
          tillName: "Main",
          paperWidth: "58mm",
          kitchenTicketEnabled: false,
        }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(listTillPrinterSettings(db, disallowed)).rejects.toMatchObject({ status: 403 });
    }
  });

  it("returns the 7 read-only canonical order statuses and links WP-02 order targets", async () => {
    const db = getDb();
    const res = await getOrderStatusesAndTargets(db, manager);
    expect(res.statuses.map((s) => s.key)).toEqual([...ORDER_STATUSES]);
    expect(res.statuses).toHaveLength(7);
    expect(res.targets.some((t) => t.categoryId === null && t.targetMinutes === 18)).toBe(true);
    await expect(getOrderStatusesAndTargets(db, cashier)).rejects.toMatchObject({ status: 403 });
  });

  it("shows manual fallback active for Zomato/Swiggy, restricts flag edits to Owner, audits before/after, and makes no aggregator calls", async () => {
    const db = getDb();
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    try {
      const initial = await getIntegrationsStatus(db, manager);
      const zomato = initial.integrations.find((i) => i.id === "zomato");
      const swiggy = initial.integrations.find((i) => i.id === "swiggy");
      expect(zomato?.mode).toBe("manual_fallback_active");
      expect(zomato?.statusLabel).toMatch(/manual fallback active/i);
      expect(zomato?.flagKey).toBe("AGGREGATOR_API_ENABLED");
      expect(zomato?.flagEnabled).toBe(false);
      expect(swiggy?.mode).toBe("manual_fallback_active");
      expect(swiggy?.flagEnabled).toBe(false);
      expect(initial.flags.map((f) => f.key)).toEqual(["AGGREGATOR_API_ENABLED"]);
      expect(initial.flags[0]?.enabled).toBe(false);

      // Single WP-08 flag resolution helper respects NULL -> env default (false)
      expect(resolveAggregatorApiEnabled(null, {})).toEqual({
        enabled: false,
        source: "env_default",
      });
      expect(resolveAggregatorApiEnabled(true, {})).toEqual({
        enabled: true,
        source: "db_override",
      });

      // Manager, Cashier, Kitchen, Dispatch receive 403 changing feature flag
      for (const disallowed of [manager, cashier, kitchen, dispatch]) {
        await expect(
          updateFeatureFlag(db, disallowed, {
            key: "AGGREGATOR_API_ENABLED",
            enabled: true,
          }),
        ).rejects.toMatchObject({ status: 403 });
      }

      // Owner enables AGGREGATOR_API_ENABLED -> audited with before & after, ZERO fetch calls
      const enabled = await updateFeatureFlag(db, owner, {
        key: "AGGREGATOR_API_ENABLED",
        enabled: true,
        reason: "Testing audit trail",
      });
      expect(enabled.enabled).toBe(true);
      expect(enabled.source).toBe("db_override");
      expect(fetchSpy).not.toHaveBeenCalled();

      const updatedStatus = await getIntegrationsStatus(db, owner);
      expect(updatedStatus.integrations.find((i) => i.id === "zomato")?.flagEnabled).toBe(true);
      expect(updatedStatus.integrations.find((i) => i.id === "swiggy")?.flagEnabled).toBe(true);

      const audits = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.businessId, businessId),
            eq(auditLogs.action, "feature_flag.updated"),
            eq(auditLogs.entityId, "AGGREGATOR_API_ENABLED"),
          ),
        );
      expect(audits.length).toBe(1);
      expect(audits[0]?.beforeJson).toMatchObject({
        key: "AGGREGATOR_API_ENABLED",
        enabled: false,
      });
      expect(audits[0]?.afterJson).toMatchObject({
        key: "AGGREGATOR_API_ENABLED",
        enabled: true,
      });
      expect(audits[0]?.reason).toBe("Testing audit trail");

      // WP-08 static check confirms zero aggregator domain calls exist in codebase
      const scriptPath = path.resolve(process.cwd(), "scripts/check-no-aggregator-calls.mjs");
      const output = execFileSync(process.execPath, [scriptPath], { encoding: "utf8" });
      expect(output).toContain("OK: No network calls or URLs to aggregator domains");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
