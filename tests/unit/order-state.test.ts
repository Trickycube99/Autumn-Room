import { describe, expect, it } from "vitest";
import {
  ALLOWED_ORDER_TRANSITIONS,
  ORDER_STATUSES,
  isOrderTransitionAllowed,
  isPostPrepEditableStatus,
  isPrePrepStatus,
  isTerminalStatus,
  type OrderStatus,
} from "@/lib/order-state";
import { parsePercentStringToBps } from "@/server/services/orders";

describe("order state machine (PRD 5.1)", () => {
  const expectedEdges: Record<OrderStatus, readonly OrderStatus[]> = {
    NEW: ["ACCEPTED", "CANCELLED"],
    ACCEPTED: ["PREPARING", "CANCELLED"],
    PREPARING: ["READY", "CANCELLED"],
    READY: ["DISPATCHED", "PREPARING"],
    DISPATCHED: ["COMPLETED"],
    COMPLETED: [],
    CANCELLED: [],
  };

  it("matches every allowed and disallowed transition in the 7x7 matrix", () => {
    expect(ALLOWED_ORDER_TRANSITIONS).toEqual(expectedEdges);

    for (const from of ORDER_STATUSES) {
      for (const to of ORDER_STATUSES) {
        const expected = expectedEdges[from].includes(to);
        expect(isOrderTransitionAllowed(from, to)).toBe(expected);
      }
    }
  });

  it("classifies pre-prep, post-prep editable, and terminal statuses", () => {
    expect(isPrePrepStatus("NEW")).toBe(true);
    expect(isPrePrepStatus("ACCEPTED")).toBe(true);
    expect(isPrePrepStatus("PREPARING")).toBe(false);

    expect(isPostPrepEditableStatus("PREPARING")).toBe(true);
    expect(isPostPrepEditableStatus("READY")).toBe(true);
    expect(isPostPrepEditableStatus("DISPATCHED")).toBe(true);
    expect(isPostPrepEditableStatus("COMPLETED")).toBe(false);

    expect(isTerminalStatus("COMPLETED")).toBe(true);
    expect(isTerminalStatus("CANCELLED")).toBe(true);
    expect(isTerminalStatus("READY")).toBe(false);
  });

  it("parses max_discount_percent strings to integer bps without floats", () => {
    expect(parsePercentStringToBps("10.00")).toBe(1000);
    expect(parsePercentStringToBps("12.5")).toBe(1250);
    expect(parsePercentStringToBps("0")).toBe(0);
  });
});
