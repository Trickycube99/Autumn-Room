import { describe, expect, it } from "vitest";
import { resolveDescribeDb } from "../integration/describe-db";

describe("CI describeDb skip guard (DEC-51)", () => {
  it("throws in CI when DATABASE_URL is missing", () => {
    expect(() => resolveDescribeDb({ CI: "true", DATABASE_URL: "" })).toThrow(
      /DATABASE_URL is required in CI/,
    );
    expect(() => resolveDescribeDb({ CI: "1" })).toThrow(/DATABASE_URL is required in CI/);
  });

  it("returns describe (never skip) in CI when DATABASE_URL is set", () => {
    const fn = resolveDescribeDb({
      CI: "true",
      DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/autumn_room_test",
    });
    expect(fn).toBe(describe);
    expect(fn).not.toBe(describe.skip);
  });

  it("allows describe.skip locally when DATABASE_URL is missing", () => {
    expect(resolveDescribeDb({})).toBe(describe.skip);
    expect(resolveDescribeDb({ CI: "false", DATABASE_URL: "" })).toBe(describe.skip);
    expect(resolveDescribeDb({ CI: "0" })).toBe(describe.skip);
  });

  it("returns describe locally when DATABASE_URL is set", () => {
    expect(resolveDescribeDb({ DATABASE_URL: "postgresql://localhost:5432/test" })).toBe(describe);
  });
});
