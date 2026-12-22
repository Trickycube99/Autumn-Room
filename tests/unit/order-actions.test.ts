import { describe, expect, it } from "vitest";
import { formatIstDateTime, formatIstTime } from "@/lib/ist";
import { getAllowedOrderActions, ORDER_CHANNEL_LABELS } from "@/lib/order-state";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";

describe("order queue helpers (WP-07)", () => {
  it("exposes explicit required channel labels", () => {
    expect(ORDER_CHANNEL_LABELS).toEqual({
      PHONE: "PHONE",
      WHATSAPP: "WHATSAPP",
      WALK_IN: "WALK-IN",
      ZOMATO: "ZOMATO",
      SWIGGY: "SWIGGY",
      OTHER: "OTHER",
    });
  });

  it("gates allowed status actions by role permissions matching WP-05", () => {
    const kitchen = new Set(DEFAULT_ROLE_PERMISSIONS.kitchen);
    const dispatch = new Set(DEFAULT_ROLE_PERMISSIONS.dispatch);
    const cashier = new Set(DEFAULT_ROLE_PERMISSIONS.cashier);
    const manager = new Set(DEFAULT_ROLE_PERMISSIONS.manager);

    // Kitchen can accept/prepare/ready, never cancel/reopen/dispatch
    expect(getAllowedOrderActions("NEW", kitchen).map((a) => a.to)).toEqual(["ACCEPTED"]);
    expect(getAllowedOrderActions("READY", kitchen)).toEqual([]);

    // Dispatch can only dispatch/complete
    expect(getAllowedOrderActions("NEW", dispatch)).toEqual([]);
    expect(getAllowedOrderActions("READY", dispatch).map((a) => a.to)).toEqual(["DISPATCHED"]);
    expect(getAllowedOrderActions("DISPATCHED", dispatch).map((a) => a.to)).toEqual(["COMPLETED"]);

    // Cashier can cancel pre-prep (with reason) but not post-prep or reopen
    expect(getAllowedOrderActions("NEW", cashier)).toEqual([
      { to: "CANCELLED", label: "Cancel order", requiresReason: true, isDestructive: true },
    ]);
    expect(getAllowedOrderActions("PREPARING", cashier)).toEqual([]);
    expect(getAllowedOrderActions("READY", cashier)).toEqual([]);

    // Manager can reopen READY -> PREPARING and cancel PREPARING -> CANCELLED with reason
    expect(getAllowedOrderActions("PREPARING", manager).map((a) => a.to)).toEqual([
      "READY",
      "CANCELLED",
    ]);
    expect(getAllowedOrderActions("READY", manager).map((a) => a.to)).toEqual([
      "DISPATCHED",
      "PREPARING",
    ]);
    expect(
      getAllowedOrderActions("READY", manager).find((a) => a.to === "PREPARING")?.requiresReason,
    ).toBe(true);
  });

  it("formats timestamps in IST (Asia/Kolkata) 12-hour format", () => {
    // 2026-06-15T18:45:00Z = 2026-06-16 12:15 am IST
    const formatted = formatIstDateTime("2026-06-15T18:45:00.000Z");
    expect(formatted).toContain("IST");
    expect(formatted).toMatch(/16/);
    expect(formatted.toLowerCase()).toContain("12:15");
    expect(formatIstTime("2026-06-15T18:45:00.000Z")).toContain("IST");
  });
});
