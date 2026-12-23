import { config } from "dotenv";
import path from "path";
import { describe, expect, it, afterAll } from "vitest";
import { inArray, like, sql } from "drizzle-orm";
import { closeDatabase, getDb } from "@/server/db";
import {
  categories,
  ingredients,
  ingredientStock,
  orders,
  products,
  recipes,
  stockMovements,
} from "@/server/db/schema";
import { seedIdentity } from "@/server/db/seed-identity";
import { seedUnitConversions } from "@/server/db/seed-inventory";
import { loadDemoSeed, readDemoFixture } from "../../seed/load-demo";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

afterAll(async () => {
  await closeDatabase();
});

async function snapshotDemoState() {
  const db = getDb();
  const fixture = readDemoFixture();
  const catIds = fixture.categories.map((c) => c.id);
  const ingIds = fixture.ingredients.map((i) => i.id);
  const orderIds = fixture.orders.map((o) => o.id);

  const [catCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(categories)
    .where(inArray(categories.id, catIds));
  const [prodCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(products)
    .where(like(products.sku, "DEMO-P%"));
  const [ingCount] = await db
    .select({
      count: sql<number>`count(*)::int`,
      perishables: sql<number>`count(*) filter (where ${ingredients.isPerishable})::int`,
    })
    .from(ingredients)
    .where(inArray(ingredients.id, ingIds));
  const [recipeCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(recipes)
    .where(
      inArray(
        recipes.id,
        fixture.recipes.map((r) => r.id),
      ),
    );
  const [orderSummary] = await db
    .select({
      count: sql<number>`count(*)::int`,
      totalPaise: sql<string>`coalesce(sum(${orders.totalPaise}), 0)::text`,
      paidPaise: sql<string>`coalesce(sum(${orders.amountPaidPaise}), 0)::text`,
    })
    .from(orders)
    .where(inArray(orders.id, orderIds));

  // Verify stock cache invariant for every demo ingredient
  const stockRows = await db
    .select({
      ingredientId: ingredientStock.ingredientId,
      onHandBase: ingredientStock.onHandBase,
    })
    .from(ingredientStock)
    .where(inArray(ingredientStock.ingredientId, ingIds));

  const movementSums = await db
    .select({
      ingredientId: stockMovements.ingredientId,
      sumDelta: sql<string>`coalesce(sum(${stockMovements.quantityDeltaBase}), 0)::text`,
    })
    .from(stockMovements)
    .where(inArray(stockMovements.ingredientId, ingIds))
    .groupBy(stockMovements.ingredientId);

  const sumMap = new Map(movementSums.map((r) => [r.ingredientId, Number(r.sumDelta)]));

  return {
    categories: catCount?.count ?? 0,
    products: prodCount?.count ?? 0,
    ingredients: ingCount?.count ?? 0,
    perishables: ingCount?.perishables ?? 0,
    recipes: recipeCount?.count ?? 0,
    orders: orderSummary?.count ?? 0,
    totalPaise: orderSummary?.totalPaise ?? "0",
    paidPaise: orderSummary?.paidPaise ?? "0",
    stockMatchesLedger: stockRows.every(
      (r) => Math.abs(Number(r.onHandBase) - (sumMap.get(r.ingredientId) ?? 0)) < 0.001,
    ),
  };
}

describe("WP-20 seed data idempotency (04-data-model.md §11)", () => {
  it("loads demo-orders.json cleanly and produces identical state when run twice", async () => {
    const db = getDb();
    const idRes = await seedIdentity(db);
    await seedUnitConversions(db);
    await loadDemoSeed(db, idRes.roleIds);

    const first = await snapshotDemoState();

    // Run seed a second time — must insert zero duplicate orders/payments/movements
    const secondRun = await loadDemoSeed(db, idRes.roleIds);
    const second = await snapshotDemoState();

    expect(secondRun.insertedOrders).toBe(0);
    expect(secondRun.insertedPayments).toBe(0);
    expect(secondRun.insertedMovements).toBe(0);

    expect(first).toEqual(second);
    expect(first.categories).toBe(5);
    expect(first.products).toBe(30);
    expect(first.ingredients).toBe(25);
    expect(first.perishables).toBe(3);
    expect(first.recipes).toBe(10);
    expect(first.orders).toBe(60);
    expect(first.stockMatchesLedger).toBe(true);
  });

  it("ensures every demo order obeys the totals invariant subtotal - discount + delivery + tax = total", () => {
    const fixture = readDemoFixture();
    expect(fixture.orders).toHaveLength(60);
    for (const order of fixture.orders) {
      const expected =
        order.subtotalPaise - order.discountPaise + order.deliveryFeePaise + order.taxPaise;
      expect(order.totalPaise).toBe(expected);
      if (order.payment) {
        expect(order.payment.amountPaise).toBe(order.totalPaise);
        expect(order.amountPaidPaise).toBe(order.totalPaise);
      }
    }
  });
});
