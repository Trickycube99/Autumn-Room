import { describe, expect, it } from "vitest";
import { resolveDescribeDb } from "../integration/describe-db";

const fakeSkip = () => undefined;
const fakeDescribe = Object.assign(() => undefined, {
  skip: fakeSkip,
}) as unknown as typeof describe;

describe("CI describeDb skip guard (DEC-51)", () => {
  it("throws in CI when DATABASE_URL is missing", () => {
    expect(() => resolveDescribeDb({ CI: "true", DATABASE_URL: "" }, fakeDescribe)).toThrow(
      /DATABASE_URL is required in CI/,
    );
    expect(() => resolveDescribeDb({ CI: "1" }, fakeDescribe)).toThrow(
      /DATABASE_URL is required in CI/,
    );
  });

  it("returns describe (never skip) in CI when DATABASE_URL is set", () => {
    const fn = resolveDescribeDb(
      {
        CI: "true",
        DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/autumn_room_test",
      },
      fakeDescribe,
    );
    expect(fn).toBe(fakeDescribe);
    expect(fn).not.toBe(fakeSkip);
  });

  it("allows describe.skip locally when DATABASE_URL is missing", () => {
    expect(resolveDescribeDb({}, fakeDescribe)).toBe(fakeSkip);
    expect(resolveDescribeDb({ CI: "false", DATABASE_URL: "" }, fakeDescribe)).toBe(fakeSkip);
    expect(resolveDescribeDb({ CI: "0" }, fakeDescribe)).toBe(fakeSkip);
  });

  it("returns describe locally when DATABASE_URL is set", () => {
    expect(
      resolveDescribeDb({ DATABASE_URL: "postgresql://localhost:5432/test" }, fakeDescribe),
    ).toBe(fakeDescribe);
  });
});
