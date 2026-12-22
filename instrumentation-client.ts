import * as Sentry from "@sentry/nextjs";

const dsn = (process.env.NEXT_PUBLIC_SENTRY_DSN || "").trim();
const isProduction = process.env.NODE_ENV === "production";

Sentry.init({
  dsn: dsn || undefined,
  enabled: Boolean(dsn),
  tracesSampleRate: isProduction ? 0.1 : 1.0,
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
