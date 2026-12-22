import { z } from "zod";

const serverEnvSchema = z.object({
  DATABASE_URL: z.string().min(1).optional(),
  NEXT_PUBLIC_APP_ENV: z.enum(["local", "preview", "staging", "production"]).default("local"),
  NEXT_PUBLIC_APP_VERSION: z.string().min(1).default("0.1.0"),
  SENTRY_DSN: z.string().optional(),
  NEXT_PUBLIC_SENTRY_DSN: z.string().optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export function getAppVersion(): string {
  return process.env.NEXT_PUBLIC_APP_VERSION?.trim() || "0.1.0";
}

export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error("DATABASE_URL is not configured");
  }
  return url;
}

export function getSentryDsn(): string | undefined {
  const candidate = (process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN || "").trim();
  return candidate.length > 0 ? candidate : undefined;
}

export function getSupabaseUrl(): string {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!url) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL is not configured");
  }
  return url;
}

export function getSupabaseAnonKey(): string {
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!key) {
    throw new Error("NEXT_PUBLIC_SUPABASE_ANON_KEY is not configured");
  }
  return key;
}

export function getSupabaseServiceRoleKey(): string {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!key) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured");
  }
  return key;
}

export function getSessionSigningSecret(): string {
  const secret = process.env.SESSION_SIGNING_SECRET?.trim();
  if (!secret || secret.length < 16) {
    throw new Error("SESSION_SIGNING_SECRET must be set (minimum 16 characters)");
  }
  return secret;
}

export function isTrustedDeviceSessionEnabled(): boolean {
  return process.env.TRUSTED_DEVICE_SESSION_ENABLED?.trim().toLowerCase() === "true";
}

/**
 * Feature flag for official Zomato/Swiggy partner API integration (WP-08 / D9).
 * Defaults to false; manual-entry fallback is the launch path.
 */
export function isAggregatorApiEnabled(
  raw: Record<string, string | undefined> = process.env,
): boolean {
  return raw.AGGREGATOR_API_ENABLED?.trim().toLowerCase() === "true";
}

export function parseServerEnv(raw: NodeJS.ProcessEnv = process.env): ServerEnv {
  return serverEnvSchema.parse({
    DATABASE_URL: raw.DATABASE_URL?.trim() || undefined,
    NEXT_PUBLIC_APP_ENV: raw.NEXT_PUBLIC_APP_ENV?.trim() || undefined,
    NEXT_PUBLIC_APP_VERSION: raw.NEXT_PUBLIC_APP_VERSION?.trim() || undefined,
    SENTRY_DSN: raw.SENTRY_DSN?.trim() || undefined,
    NEXT_PUBLIC_SENTRY_DSN: raw.NEXT_PUBLIC_SENTRY_DSN?.trim() || undefined,
    LOG_LEVEL: raw.LOG_LEVEL?.trim() || undefined,
  });
}
