import { execFileSync } from "child_process";
import path from "path";
import { describe, expect, it } from "vitest";
import { isAggregatorApiEnabled } from "@/lib/env";
import { formatInr } from "@/lib/money";
import { resolveAggregatorCommission } from "@/server/services/orders";

describe("WP-08 aggregator guards & commission math", () => {
  it("defaults AGGREGATOR_API_ENABLED feature flag to false", () => {
    expect(isAggregatorApiEnabled({})).toBe(false);
    expect(isAggregatorApiEnabled({ AGGREGATOR_API_ENABLED: "" })).toBe(false);
    expect(isAggregatorApiEnabled({ AGGREGATOR_API_ENABLED: "false" })).toBe(false);
    expect(isAggregatorApiEnabled({ AGGREGATOR_API_ENABLED: "0" })).toBe(false);
    expect(isAggregatorApiEnabled({ AGGREGATOR_API_ENABLED: "true" })).toBe(true);
    expect(isAggregatorApiEnabled({ AGGREGATOR_API_ENABLED: "TRUE" })).toBe(true);
  });

  it("converts 18% of ₹420 to 1800 bps and exactly ₹75.60 (7560 paise)", () => {
    const result = resolveAggregatorCommission({
      baseTotalPaise: 42000n,
      commissionPercent: "18",
    });
    expect(result.commissionBps).toBe(1800);
    expect(result.commissionPaise).toBe(7560n);
    expect(formatInr(result.commissionPaise!)).toBe("₹75.60");
  });

  it("passes static repository check confirming no network calls to aggregator domains", () => {
    const scriptPath = path.resolve(process.cwd(), "scripts/check-no-aggregator-calls.mjs");
    const output = execFileSync(process.execPath, [scriptPath], { encoding: "utf8" });
    expect(output).toContain("OK: No network calls or URLs to aggregator domains");
  });
});
