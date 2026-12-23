import { afterEach, describe, expect, it, vi } from "vitest";
import { logger, redactLogData } from "@/lib/logger";

describe("WP-19 log redaction (phone, address, token)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("removes phone numbers, addresses, and tokens from structured fields and free-text strings", () => {
    const samplePhone = "+91 98765 43210";
    const sampleAddress = "42 Indiranagar 100 Feet Road, Bengaluru";
    const sampleJwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    const sampleBearer = `Bearer ${sampleJwt}`;
    const sampleSecret = "sb_secret_supersecretvalue999";

    const redacted = redactLogData({
      phone: samplePhone,
      deliveryAddress: sampleAddress,
      accessToken: sampleJwt,
      authorization: sampleBearer,
      message: `Calling ${samplePhone}; delivery address: ${sampleAddress}; auth ${sampleBearer}; key=${sampleSecret}`,
    }) as Record<string, string>;

    expect(redacted.phone).toBe("[REDACTED]");
    expect(redacted.deliveryAddress).toBe("[REDACTED]");
    expect(redacted.accessToken).toBe("[REDACTED]");
    expect(redacted.authorization).toBe("[REDACTED]");
    expect(redacted.message).not.toContain("98765");
    expect(redacted.message).not.toContain("Indiranagar");
    expect(redacted.message).not.toContain("eyJhbGciOi");
    expect(redacted.message).not.toContain("sb_secret_");
    expect(redacted.message).toContain("[REDACTED_PHONE]");
    expect(redacted.message).toContain("[REDACTED_ADDRESS]");
    expect(redacted.message).toContain("[REDACTED_TOKEN]");

    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    logger.info("sample.privacy.check", {
      customer_phone: samplePhone,
      address: sampleAddress,
      token: sampleJwt,
      note: `inline ${samplePhone} ${sampleBearer}`,
    });
    expect(spy).toHaveBeenCalledTimes(1);
    const emitted = String(spy.mock.calls[0]?.[0]);
    expect(emitted).not.toContain("98765");
    expect(emitted).not.toContain("Indiranagar");
    expect(emitted).not.toContain("eyJhbGciOi");
  });
});
