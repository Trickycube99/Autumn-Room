import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDatabase, getDb } from "@/server/db";
import { auditLogs, idempotencyKeys, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { writeAudit } from "@/server/services/audit";
import { IdempotencyError, runIdempotent } from "@/server/services/idempotency";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb("WP-01 DB integration: audit, idempotency, unique email", () => {
  const testRunId = randomUUID();
  let cashierRoleId = "";
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);
    cashierRoleId = seeded.roleIds.cashier;
  });

  afterAll(async () => {
    const db = getDb();
    for (const userId of createdUserIds) {
      await db.delete(idempotencyKeys).where(eq(idempotencyKeys.userId, userId));
      await db.delete(users).where(eq(users.id, userId));
    }
    await closeDatabase();
  });

  it("writes audit row inside caller transaction and rolls back on failure", async () => {
    const db = getDb();
    const entityId = `rollback-${testRunId}`;

    await expect(
      db.transaction(async (tx) => {
        await writeAudit(tx, {
          businessId: DEFAULT_BUSINESS_ID,
          actorUserId: null,
          action: "wp01.rollback_test",
          entityType: "wp01_test",
          entityId,
          before: { secret: "should-redact", ok: true },
          after: { ok: false },
          reason: "simulated failure",
        });
        throw new Error("Simulated business write failure");
      }),
    ).rejects.toThrow("Simulated business write failure");

    const rows = await db.select().from(auditLogs).where(eq(auditLogs.entityId, entityId));
    expect(rows).toHaveLength(0);
  });

  it("commits audit row with secret redaction and blocks UPDATE and DELETE via trigger", async () => {
    const db = getDb();
    const entityId = `immutable-${testRunId}`;

    const inserted = await db.transaction(async (tx) =>
      writeAudit(tx, {
        businessId: DEFAULT_BUSINESS_ID,
        actorUserId: null,
        action: "wp01.immutable_test",
        entityType: "wp01_test",
        entityId,
        before: { password: "plain-text-password", value: 1 },
        after: { value: 2 },
        reason: "trigger test",
      }),
    );

    expect(inserted.beforeJson).toEqual({ password: "[REDACTED]", value: 1 });

    async function expectAppendOnlyError(promise: Promise<unknown>) {
      let caught: unknown;
      try {
        await promise;
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeDefined();
      const message =
        caught instanceof Error
          ? `${caught.message} ${(caught as { cause?: { message?: string } }).cause?.message ?? ""}`
          : String(caught);
      expect(message).toMatch(/append-only/i);
    }

    await expectAppendOnlyError(
      db.execute(sql`UPDATE audit_logs SET reason = 'tampered' WHERE id = ${inserted.id}`),
    );

    await expectAppendOnlyError(db.execute(sql`DELETE FROM audit_logs WHERE id = ${inserted.id}`));

    const [stillThere] = await db.select().from(auditLogs).where(eq(auditLogs.id, inserted.id));
    expect(stillThere?.reason).toBe("trigger test");
  });

  it("replays idempotent response without duplicating write and rejects payload mismatch", async () => {
    const db = getDb();
    const userId = randomUUID();
    const email = `idem-${testRunId}@autumnroom.local`;
    createdUserIds.push(userId);

    await db.insert(users).values({
      id: userId,
      businessId: DEFAULT_BUSINESS_ID,
      fullName: "Idempotency Tester",
      email,
      roleId: cashierRoleId,
    });

    const key = `key-${testRunId}`;
    let executions = 0;

    const first = await runIdempotent({
      db,
      key,
      userId,
      route: "/api/test/idempotent",
      requestBody: { amountPaise: 50000, note: "first" },
      execute: async () => {
        executions += 1;
        return { status: 201, body: { execution: executions, ok: true } };
      },
    });

    const second = await runIdempotent({
      db,
      key,
      userId,
      route: "/api/test/idempotent",
      requestBody: { note: "first", amountPaise: 50000 },
      execute: async () => {
        executions += 1;
        return { status: 201, body: { execution: executions, ok: true } };
      },
    });

    expect(first).toEqual({ replayed: false, status: 201, body: { execution: 1, ok: true } });
    expect(second).toEqual({ replayed: true, status: 201, body: { execution: 1, ok: true } });
    expect(executions).toBe(1);

    await expect(
      runIdempotent({
        db,
        key,
        userId,
        route: "/api/test/idempotent",
        requestBody: { amountPaise: 99999 },
        execute: async () => ({ status: 201, body: { ok: true } }),
      }),
    ).rejects.toBeInstanceOf(IdempotencyError);

    const retryKey = `retry-${testRunId}`;
    await expect(
      runIdempotent({
        db,
        key: retryKey,
        userId,
        route: "/api/test/idempotent",
        requestBody: { ok: true },
        execute: async () => {
          throw new Error("boom");
        },
      }),
    ).rejects.toThrow("boom");

    const afterRollback = await runIdempotent({
      db,
      key: retryKey,
      userId,
      route: "/api/test/idempotent",
      requestBody: { ok: true },
      execute: async () => ({ status: 200, body: { recovered: true } }),
    });
    expect(afterRollback).toEqual({ replayed: false, status: 200, body: { recovered: true } });
  });

  it("prevents duplicate user emails including case variants (no shared logins)", async () => {
    const db = getDb();
    const userA = randomUUID();
    const userB = randomUUID();
    const userC = randomUUID();
    const baseEmail = `shared-${testRunId}@autumnroom.local`;
    createdUserIds.push(userA, userB, userC);

    await db.insert(users).values({
      id: userA,
      businessId: DEFAULT_BUSINESS_ID,
      fullName: "First User",
      email: baseEmail,
      roleId: cashierRoleId,
    });

    await expect(
      db.insert(users).values({
        id: userB,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: "Duplicate Exact",
        email: baseEmail,
        roleId: cashierRoleId,
      }),
    ).rejects.toThrow();

    await expect(
      db.insert(users).values({
        id: userC,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: "Duplicate Case",
        email: baseEmail.toUpperCase(),
        roleId: cashierRoleId,
      }),
    ).rejects.toThrow();
  });
});
