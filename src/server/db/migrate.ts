import { config } from "dotenv";
import path from "path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

async function runMigrations() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to run migrations");
  }

  const client = postgres(databaseUrl, { max: 1 });
  try {
    const db = drizzle(client);
    const migrationsFolder = path.resolve(process.cwd(), "src/server/db/migrations");
    await migrate(db, { migrationsFolder });
    console.log(JSON.stringify({ level: "info", event: "db.migrate.complete" }));
  } finally {
    await client.end({ timeout: 5 });
  }
}

runMigrations().catch((err: unknown) => {
  console.error(
    JSON.stringify({
      level: "error",
      event: "db.migrate.failed",
      message: err instanceof Error ? err.message : "Unknown migration error",
    }),
  );
  process.exit(1);
});
