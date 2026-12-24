import { config } from "dotenv";
import path from "path";
import { describe } from "vitest";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

/**
 * Resolves the Vitest `describe` helper for database-backed integration tests.
 *
 * - In CI (`process.env.CI` truthy): NEVER skips silently. Throws immediately if
 *   `DATABASE_URL` is missing, and always returns `describe`.
 * - Locally (`process.env.CI` unset/false): returns `describe` when `DATABASE_URL`
 *   is present, otherwise `describe.skip` so pure unit workflows can run without Postgres.
 */
export function resolveDescribeDb(
  env: Record<string, string | undefined> = process.env,
  suiteApi: typeof describe = describe,
): typeof describe | typeof describe.skip {
  const rawCi = (env.CI ?? "").trim().toLowerCase();
  const isCi = rawCi !== "" && rawCi !== "false" && rawCi !== "0";
  const hasDbUrl = Boolean(env.DATABASE_URL && env.DATABASE_URL.trim().length > 0);

  if (isCi) {
    if (!hasDbUrl) {
      throw new Error(
        "DATABASE_URL is required in CI — refusing to skip database integration tests.",
      );
    }
    return suiteApi;
  }

  return hasDbUrl ? suiteApi : suiteApi.skip;
}

export const describeDb = resolveDescribeDb();
