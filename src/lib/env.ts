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
