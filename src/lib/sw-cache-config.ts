/**
 * Single authoritative service worker cache exclusion list (WP-18).
 *
 * Serwist registers a `NetworkOnly` handler for EVERY pattern below BEFORE any
 * caching rule so business data, PII, and live operational routes are NEVER
 * written to Cache Storage.
 */
export interface SwExclusionPattern {
  name: string;
  pattern: RegExp;
  reason: string;
}

export const SW_EXCLUDED_PATTERNS: readonly SwExclusionPattern[] = [
  {
    name: "api_routes",
    pattern: /^\/api(\/|$)/i,
    reason:
      "All /api routes serve live mutations, auth state, or business data and must never be cached.",
  },
  {
    name: "orders",
    pattern: /^\/orders(\/|$)/i,
    reason: "Order queues, order details, and new-order entry contain live order state and totals.",
  },
  {
    name: "payments_and_refunds",
    pattern: /^\/(payments|refunds)(\/|$)/i,
    reason:
      "Payment and refund ledger routes represent financial events and must never be served stale.",
  },
  {
    name: "invoices_and_print",
    pattern: /^\/(invoices|print)(\/|$)/i,
    reason:
      "Invoices and printable receipts/tickets carry tax snapshots, payment data, and customer contact details.",
  },
  {
    name: "cash_and_expenses",
    pattern: /^\/(cash|expenses)(\/|$)/i,
    reason:
      "Cash drawer sessions, movements, and variance records must always come live from the server.",
  },
  {
    name: "reports_and_dashboard",
    pattern: /^\/(reports|dashboard|exports)(\/|$)/i,
    reason:
      "Reports, KPI dashboards, and CSV exports expose financial metrics and must never persist in SW cache.",
  },
  {
    name: "customers",
    pattern: /^\/customers(\/|$)/i,
    reason:
      "Customer pages contain PII (phone, address) subject to server-side masking and retention (D7).",
  },
  {
    name: "kds_and_dispatch",
    pattern: /^\/(kds|dispatch)(\/|$)/i,
    reason:
      "Kitchen display and dispatch views rely on live status and must never show cached HTML/data.",
  },
  {
    name: "supabase_endpoints",
    pattern: /(127\.0\.0\.1:54321|localhost:54321|\.supabase\.co)/i,
    reason:
      "Supabase Auth, REST, and Realtime traffic carries tokens and live data and must bypass SW cache.",
  },
  {
    name: "health_check",
    pattern: /^\/health(\/|$)/i,
    reason: "Health checks must always report live server and database connectivity.",
  },
] as const;

export const SW_APP_SHELL_ROUTES = ["/offline", "/install"] as const;

/**
 * Returns true if the given pathname or full URL matches any exclusion rule.
 */
export function isCacheExcludedUrl(urlOrPath: string): boolean {
  let pathname = urlOrPath;
  try {
    if (urlOrPath.startsWith("http://") || urlOrPath.startsWith("https://")) {
      const parsed = new URL(urlOrPath);
      if (SW_EXCLUDED_PATTERNS.some((rule) => rule.pattern.test(parsed.href))) {
        return true;
      }
      pathname = parsed.pathname;
    }
  } catch {
    // Fall back to direct string match
  }
  return SW_EXCLUDED_PATTERNS.some(
    (rule) => rule.pattern.test(pathname) || rule.pattern.test(urlOrPath),
  );
}
