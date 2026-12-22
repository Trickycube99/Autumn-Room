import { afterEach, describe, expect, it } from "vitest";
import { getAppVersion, getSentryDsn, parseServerEnv } from "@/lib/env";

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("env helpers", () => {
  it("defaults app version when unset", () => {
    delete process.env.NEXT_PUBLIC_APP_VERSION;
    expect(getAppVersion()).toBe("0.1.0");
  });

  it("returns configured app version trimmed", () => {
    process.env.NEXT_PUBLIC_APP_VERSION = " 0.1.0-rc1 ";
    expect(getAppVersion()).toBe("0.1.0-rc1");
  });

  it("disables Sentry DSN when empty or whitespace", () => {
    process.env.SENTRY_DSN = "   ";
    process.env.NEXT_PUBLIC_SENTRY_DSN = "";
    expect(getSentryDsn()).toBeUndefined();
  });

  it("parses defaults safely without required secrets", () => {
    const parsed = parseServerEnv({ NODE_ENV: "test" });
    expect(parsed.NEXT_PUBLIC_APP_ENV).toBe("local");
    expect(parsed.NEXT_PUBLIC_APP_VERSION).toBe("0.1.0");
    expect(parsed.LOG_LEVEL).toBe("info");
    expect(parsed.DATABASE_URL).toBeUndefined();
  });
});
