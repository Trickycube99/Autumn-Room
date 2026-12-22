import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { getDatabaseUrl } from "@/lib/env";
import * as schema from "./schema";

let sqlClient: postgres.Sql | null = null;
let drizzleInstance: ReturnType<typeof drizzle<typeof schema>> | null = null;

export function getSqlClient(): postgres.Sql {
  if (!sqlClient) {
    sqlClient = postgres(getDatabaseUrl(), {
      max: 5,
      prepare: false,
      connect_timeout: 5,
      idle_timeout: 20,
    });
  }
  return sqlClient;
}

export function getDb() {
  if (!drizzleInstance) {
    drizzleInstance = drizzle(getSqlClient(), { schema });
  }
  return drizzleInstance;
}

export type Database = ReturnType<typeof getDb>;
export type DbTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type DbOrTx = Database | DbTransaction;

export type DbPingResult =
  { status: "up"; latencyMs: number } | { status: "down"; latencyMs: number };

export async function pingDatabase(): Promise<DbPingResult> {
  const startedAt = Date.now();
  try {
    const db = getDb();
    await db.execute(sql`SELECT 1`);
    return { status: "up", latencyMs: Date.now() - startedAt };
  } catch {
    return { status: "down", latencyMs: Date.now() - startedAt };
  }
}

export async function closeDatabase(): Promise<void> {
  if (sqlClient) {
    await sqlClient.end({ timeout: 5 });
    sqlClient = null;
    drizzleInstance = null;
  }
}
