import { describe, expect, it } from "vitest";
import { getPaperWidthPx, normalizePaperWidth } from "@/lib/print";

describe("WP-11 print helpers", () => {
  it("normalizes 58mm and 80mm paper width inputs and defaults to 80mm", () => {
    expect(normalizePaperWidth("58")).toBe("58mm");
    expect(normalizePaperWidth("58mm")).toBe("58mm");
    expect(normalizePaperWidth(" 58MM ")).toBe("58mm");
    expect(normalizePaperWidth("80")).toBe("80mm");
    expect(normalizePaperWidth("80mm")).toBe("80mm");
    expect(normalizePaperWidth(undefined)).toBe("80mm");
    expect(normalizePaperWidth("invalid")).toBe("80mm");
  });

  it("maps paper widths to positive screen preview pixel widths", () => {
    expect(getPaperWidthPx("58mm")).toBe(220);
    expect(getPaperWidthPx("80mm")).toBe(302);
  });
});
