import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import {
  DESKTOP_INACTIVITY_TIMEOUT_MS,
  signTimestamp,
  verifySignedTimestamp,
} from "@/server/auth/cookies";
import { AuthError } from "@/server/auth/errors";
import { clearAllAuthRateLimits, consumeAuthRateLimit } from "@/server/auth/rate-limit";
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import { hashRequestBody } from "@/server/services/idempotency";

const ORIGINAL_SECRET = process.env.SESSION_SIGNING_SECRET;

function makeUser(
  roleKey: keyof typeof DEFAULT_ROLE_PERMISSIONS,
  isActive = true,
): AuthenticatedUser {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    businessId: "00000000-0000-4000-8000-000000000001",
    fullName: `Test ${roleKey}`,
    email: `${roleKey}@autumnroom.local`,
    roleId: "22222222-2222-4222-8222-222222222222",
    roleKey,
    roleName: roleKey,
    permissions: new Set(DEFAULT_ROLE_PERMISSIONS[roleKey]),
    isActive,
    onShift: true,
    lastSeenAt: null,
  };
}

beforeEach(() => {
  process.env.SESSION_SIGNING_SECRET = "0123456789abcdef0123456789abcdef";
  clearAllAuthRateLimits();
});

afterEach(() => {
  if (ORIGINAL_SECRET === undefined) {
    delete process.env.SESSION_SIGNING_SECRET;
  } else {
    process.env.SESSION_SIGNING_SECRET = ORIGINAL_SECRET;
  }
});

describe("requirePermission", () => {
  it("throws 403 when a cashier requests refund.issue_unlimited", () => {
    const cashier = makeUser("cashier");
    expect(() => requirePermission(cashier, "refund.issue_unlimited")).toThrow(AuthError);
    try {
      requirePermission(cashier, "refund.issue_unlimited");
    } catch (err) {
      expect(err).toBeInstanceOf(AuthError);
      expect((err as AuthError).status).toBe(403);
      expect((err as AuthError).code).toBe("FORBIDDEN");
    }
  });

  it("allows an owner to pass refund.issue_unlimited", () => {
    const owner = makeUser("owner");
    expect(() => requirePermission(owner, "refund.issue_unlimited")).not.toThrow();
  });

  it("throws 401 when user is missing or deactivated", () => {
    expect(() => requirePermission(null, "order.create")).toThrow(
      expect.objectContaining({ status: 401, code: "UNAUTHENTICATED" }),
    );
    expect(() => requirePermission(makeUser("owner", false), "order.create")).toThrow(
      expect.objectContaining({ status: 401, code: "ACCOUNT_DEACTIVATED" }),
    );
  });
});

describe("consumeAuthRateLimit", () => {
  it("rate limits after 5 attempts across 10 sequential sign-in attempts", () => {
    const base = 1_700_000_000_000;
    const results = Array.from({ length: 10 }, (_, idx) =>
      consumeAuthRateLimit("cashier@autumnroom.local", "10.0.0.1", base + idx * 1000),
    );

    expect(results.slice(0, 5).every((r) => r.allowed)).toBe(true);
    expect(results.slice(5).every((r) => !r.allowed && r.retryAfterSeconds > 0)).toBe(true);
  });
});

describe("session cookie signing & 12h timeout", () => {
  it("signs and verifies timestamps scoped to user id", () => {
    const ts = Date.now();
    const token = signTimestamp(ts, "user-a");

    expect(verifySignedTimestamp(token, "user-a")).toBe(ts);
    expect(verifySignedTimestamp(token, "user-b")).toBeNull();
    expect(verifySignedTimestamp(`${token}x`, "user-a")).toBeNull();
    expect(DESKTOP_INACTIVITY_TIMEOUT_MS).toBe(12 * 60 * 60 * 1000);
  });
});

describe("hashRequestBody", () => {
  it("produces identical hashes regardless of object key order", () => {
    expect(hashRequestBody({ b: 2, a: 1 })).toBe(hashRequestBody({ a: 1, b: 2 }));
    expect(hashRequestBody({ a: 1 })).not.toBe(hashRequestBody({ a: 2 }));
  });
});
