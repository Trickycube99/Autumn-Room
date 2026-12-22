import { describe, expect, it } from "vitest";
import { redactLogData } from "@/lib/logger";
import { maskAddress, maskPhone, normalizePhoneToE164 } from "@/lib/phone";

describe("phone normalization (PRD 5.2 & 9.9)", () => {
  it("normalizes Indian mobile variants to the same E.164 string", () => {
    expect(normalizePhoneToE164("98765 43210")).toBe("+919876543210");
    expect(normalizePhoneToE164("+91 98765 43210")).toBe("+919876543210");
    expect(normalizePhoneToE164("09876543210")).toBe("+919876543210");
    expect(normalizePhoneToE164("91-98765-43210")).toBe("+919876543210");
    expect(normalizePhoneToE164("00919876543210")).toBe("+919876543210");
  });

  it("accepts international numbers with explicit country code", () => {
    expect(normalizePhoneToE164("+44 7700 900123")).toBe("+447700900123");
  });

  it("rejects invalid Indian mobile numbers and garbage input", () => {
    expect(() => normalizePhoneToE164("12345")).toThrow();
    expect(() => normalizePhoneToE164("5123456789")).toThrow();
    expect(() => normalizePhoneToE164("abc")).toThrow();
  });
});

describe("phone and address masking (DEC-11)", () => {
  it("masks phone showing last 4 digits only", () => {
    expect(maskPhone("+919876543210")).toBe("+91 XXXXXX3210");
    expect(maskPhone("+447700900123")).toMatch(/0123$/);
    expect(maskPhone("+447700900123")).not.toContain("7700");
    expect(maskPhone(null)).toBeNull();
  });

  it("masks street address lines while keeping area name", () => {
    const masked = maskAddress({
      id: "addr-1",
      line1: "42 MG Road",
      line2: "Flat 3B",
      landmark: "Near Metro",
      deliveryAreaName: "Indiranagar",
    });
    expect(masked.line1).toBe("Address hidden");
    expect(masked.line2).toBeNull();
    expect(masked.landmark).toBeNull();
    expect(masked.deliveryAreaName).toBe("Indiranagar");
  });
});

describe("logger PII redaction", () => {
  it("redacts phone/address keys and inline phone numbers", () => {
    const clean = redactLogData({
      event: "test.event",
      phone: "+919876543210",
      address: "42 MG Road",
      note: "Called +91 98765 43210 for directions",
      nested: { line1: "Secret street", safe: 42 },
    });
    expect(clean).toEqual({
      event: "test.event",
      phone: "[REDACTED]",
      address: "[REDACTED]",
      note: "Called [REDACTED_PHONE] for directions",
      nested: { line1: "[REDACTED]", safe: 42 },
    });
  });
});
