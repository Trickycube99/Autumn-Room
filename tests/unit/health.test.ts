import { beforeEach, describe, expect, it, vi } from "vitest";

const pingDatabaseMock = vi.fn();

vi.mock("@/server/db", () => ({
  pingDatabase: () => pingDatabaseMock(),
}));

import { GET } from "../../app/health/route";

describe("GET /health", () => {
  beforeEach(() => {
    pingDatabaseMock.mockReset();
  });

  it("returns 200 with version and db up status when database responds", async () => {
    pingDatabaseMock.mockResolvedValue({ status: "up", latencyMs: 4 });

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.version).toBe("0.1.0");
    expect(body.db).toEqual({ status: "up", latencyMs: 4 });
    expect(typeof body.timestamp).toBe("string");
  });

  it("returns 503 with db down status when database is unreachable", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    pingDatabaseMock.mockResolvedValue({ status: "down", latencyMs: 12 });

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.status).toBe("error");
    expect(body.db).toEqual({ status: "down", latencyMs: 12 });
    warnSpy.mockRestore();
  });
});
