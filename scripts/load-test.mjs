import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { eq } from "drizzle-orm";
import { closeDatabase, getDb } from "@/server/db";
import { products, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

/**
 * Local load test script (WP-20).
 *
 * NOTE: `k6` is not installed in the local environment, so this script uses
 * Node.js 22 native `fetch` with zero extra dependencies.
 * Results produced on a single local machine are INDICATIVE ONLY and do not
 * substitute for a staging/production load test over real kitchen networking.
 *
 * Usage:
 *   BASE_URL=http://127.0.0.1:3006 TOTAL_ORDERS=40 DURATION_MS=15000 pnpm exec tsx scripts/load-test.mjs
 */

const BASE_URL = process.env.BASE_URL ?? "http://127.0.0.1:3006";
const TOTAL_ORDERS = Number.parseInt(process.env.TOTAL_ORDERS ?? "40", 10);
const DURATION_MS = Number.parseInt(process.env.DURATION_MS ?? "15000", 10);
const STAFF_COUNT = 4; // Distributes load across 4 cashiers to reflect real shift & respect 30 writes/min/user (WP-19).
const KDS_POLL_INTERVAL_MS = 1000;
const ORDER_LIST_POLL_INTERVAL_MS = 1500;

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function extractCookies(response) {
  const raw =
    typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

async function signIn(email, password) {
  const res = await fetch(`${BASE_URL}/api/auth/sign-in`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    throw new Error(`Sign-in failed for ${email}: HTTP ${res.status} ${await res.text()}`);
  }
  return extractCookies(res);
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error("Local Supabase env vars are required for load-test.mjs");
  }

  const db = getDb();
  const seeded = await seedIdentity(db);
  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Pick a real seeded demo product so pricing & tax match real traffic
  const [sampleProduct] = await db
    .select({ id: products.id, name: products.name })
    .from(products)
    .where(eq(products.sku, "DEMO-P01"))
    .limit(1);
  if (!sampleProduct) {
    throw new Error("Seed demo product DEMO-P01 not found. Run pnpm db:seed first.");
  }

  const runTag = randomUUID().slice(0, 6);
  const testPassword = `LoadTest!${randomUUID().slice(0, 8)}`;
  const authIds = [];

  async function createStaff(label, roleKey) {
    const email = `loadtest-${label}-${runTag}@autumnroom.local`;
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: testPassword,
      email_confirm: true,
    });
    if (error || !data.user) {
      throw new Error(`Failed creating ${email}: ${error?.message}`);
    }
    authIds.push(data.user.id);
    await db.insert(users).values({
      id: data.user.id,
      businessId: DEFAULT_BUSINESS_ID,
      fullName: `LoadTest ${label}`,
      email,
      roleId: seeded.roleIds[roleKey],
    });
    const cookie = await signIn(email, testPassword);
    return { email, id: data.user.id, cookie };
  }

  const createLatenciesMs = [];
  const kdsPollLatenciesMs = [];
  const orderListPollLatenciesMs = [];
  const createdAtByOrderNumber = new Map();
  const kdsVisibilityLatencyMs = [];
  let createErrors = 0;
  let kdsErrors = 0;
  let listErrors = 0;
  let stopPolling = false;

  try {
    const cashiers = [];
    for (let i = 0; i < STAFF_COUNT; i += 1) {
      cashiers.push(await createStaff(`cashier-${i + 1}`, "cashier"));
    }
    const kitchen = await createStaff("kitchen", "kitchen");

    const startedAt = Date.now();

    // Concurrent KDS polling loop
    const kdsLoop = (async () => {
      while (!stopPolling) {
        const t0 = performance.now();
        try {
          const res = await fetch(`${BASE_URL}/api/kds/tickets`, {
            headers: { cookie: kitchen.cookie },
          });
          const elapsed = performance.now() - t0;
          kdsPollLatenciesMs.push(elapsed);
          if (!res.ok) {
            kdsErrors += 1;
          } else {
            const json = await res.json();
            const now = Date.now();
            const tickets = json.tickets ?? [];
            for (const ticket of tickets) {
              const num = ticket.orderNumber;
              if (num && createdAtByOrderNumber.has(num)) {
                const seenLatency = now - createdAtByOrderNumber.get(num);
                kdsVisibilityLatencyMs.push(seenLatency);
                createdAtByOrderNumber.delete(num);
              }
            }
          }
        } catch {
          kdsErrors += 1;
        }
        await new Promise((r) => setTimeout(r, KDS_POLL_INTERVAL_MS));
      }
    })();

    // Concurrent order-list polling loop
    const listLoop = (async () => {
      while (!stopPolling) {
        const t0 = performance.now();
        try {
          const res = await fetch(`${BASE_URL}/api/orders?page=1&limit=25`, {
            headers: { cookie: cashiers[0].cookie },
          });
          orderListPollLatenciesMs.push(performance.now() - t0);
          if (!res.ok) listErrors += 1;
        } catch {
          listErrors += 1;
        }
        await new Promise((r) => setTimeout(r, ORDER_LIST_POLL_INTERVAL_MS));
      }
    })();

    // Dispatch TOTAL_ORDERS evenly across DURATION_MS (burst rate >> 100 orders/hour!)
    const spacingMs = Math.max(20, Math.floor(DURATION_MS / Math.max(1, TOTAL_ORDERS)));
    const createPromises = [];

    for (let i = 0; i < TOTAL_ORDERS; i += 1) {
      const cashier = cashiers[i % cashiers.length];
      const scheduledDelay = i * spacingMs;
      createPromises.push(
        (async () => {
          if (scheduledDelay > 0) {
            await new Promise((r) => setTimeout(r, scheduledDelay));
          }
          const t0 = performance.now();
          const sentWallMs = Date.now();
          try {
            const res = await fetch(`${BASE_URL}/api/orders`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                cookie: cashier.cookie,
                "idempotency-key": `loadtest-${runTag}-${i}`,
              },
              body: JSON.stringify({
                channel: i % 3 === 0 ? "PHONE" : i % 3 === 1 ? "WHATSAPP" : "WALK_IN",
                fulfilment: "PICKUP",
                customerName: `Load Guest ${i + 1}`,
                items: [{ productId: sampleProduct.id, quantity: 1 }],
              }),
            });
            const elapsed = performance.now() - t0;
            createLatenciesMs.push(elapsed);
            if (res.status !== 201 && res.status !== 200) {
              createErrors += 1;
            } else {
              const body = await res.json();
              const orderNumber = body.order?.orderNumber ?? body.orderNumber;
              if (orderNumber) {
                createdAtByOrderNumber.set(orderNumber, sentWallMs);
              }
            }
          } catch {
            createErrors += 1;
          }
        })(),
      );
    }

    await Promise.all(createPromises);
    // Allow one final KDS polling cycle to observe the last order(s)
    await new Promise((r) => setTimeout(r, KDS_POLL_INTERVAL_MS * 2));
    stopPolling = true;
    await Promise.all([kdsLoop, listLoop]);

    const totalWallSec = (Date.now() - startedAt) / 1000;
    const effectiveOrdersPerHour = Math.round((TOTAL_ORDERS / Math.max(0.1, totalWallSec)) * 3600);

    const summary = {
      label: "LOCAL INDICATIVE ONLY (single machine, Node.js fetch; k6 not installed)",
      baseUrl: BASE_URL,
      totalOrders: TOTAL_ORDERS,
      wallSeconds: Number(totalWallSec.toFixed(2)),
      effectiveOrdersPerHour,
      create: {
        count: createLatenciesMs.length,
        errors: createErrors,
        p50Ms: Number(percentile(createLatenciesMs, 50).toFixed(1)),
        p95Ms: Number(percentile(createLatenciesMs, 95).toFixed(1)),
        maxMs: Number(Math.max(0, ...createLatenciesMs).toFixed(1)),
        targetP95Ms: 2000,
        pass: percentile(createLatenciesMs, 95) < 2000 && createErrors === 0,
      },
      kdsVisibility: {
        observedOrders: kdsVisibilityLatencyMs.length,
        p50Ms: Number(percentile(kdsVisibilityLatencyMs, 50).toFixed(1)),
        p95Ms: Number(percentile(kdsVisibilityLatencyMs, 95).toFixed(1)),
        maxMs: Number(Math.max(0, ...kdsVisibilityLatencyMs).toFixed(1)),
        targetMs: 5000,
        pass:
          kdsVisibilityLatencyMs.length > 0 &&
          percentile(kdsVisibilityLatencyMs, 95) < 5000 &&
          kdsErrors === 0,
      },
      kdsPolling: {
        requests: kdsPollLatenciesMs.length,
        errors: kdsErrors,
        p50Ms: Number(percentile(kdsPollLatenciesMs, 50).toFixed(1)),
        p95Ms: Number(percentile(kdsPollLatenciesMs, 95).toFixed(1)),
      },
      orderListPolling: {
        requests: orderListPollLatenciesMs.length,
        errors: listErrors,
        p50Ms: Number(percentile(orderListPollLatenciesMs, 50).toFixed(1)),
        p95Ms: Number(percentile(orderListPollLatenciesMs, 95).toFixed(1)),
      },
    };

    console.log(JSON.stringify(summary, null, 2));
    if (!summary.create.pass || !summary.kdsVisibility.pass) {
      process.exitCode = 1;
    }
  } finally {
    for (const id of authIds) {
      await db
        .update(users)
        .set({ isActive: false, deactivatedAt: new Date() })
        .where(eq(users.id, id));
      await admin.auth.admin.deleteUser(id).catch(() => undefined);
    }
    await closeDatabase();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
