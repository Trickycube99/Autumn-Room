import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS, isPermissionKey, type SystemRoleKey } from "@/lib/permissions";

const ROLES: readonly SystemRoleKey[] = ["owner", "manager", "cashier", "kitchen", "dispatch"];
const PERMISSION_TOKEN_RE = /`([a-z]+\.[a-z_]+)`/g;

describe("WP-20 role training guides match DEFAULT_ROLE_PERMISSIONS (PRD 4.2/4.3)", () => {
  for (const role of ROLES) {
    it(`docs/training/${role}.md references only permission keys allowed for ${role}`, () => {
      const filePath = path.resolve(process.cwd(), "docs", "training", `${role}.md`);
      expect(fs.existsSync(filePath)).toBe(true);

      const content = fs.readFileSync(filePath, "utf8");
      const allowedSet = new Set<string>(DEFAULT_ROLE_PERMISSIONS[role]);

      // Extract every backticked permission-shaped token in the document
      const matches = Array.from(content.matchAll(PERMISSION_TOKEN_RE), (m) => m[1]!);
      const foundPermKeys = matches.filter((token) => isPermissionKey(token));

      expect(foundPermKeys.length).toBeGreaterThan(0);

      for (const permKey of foundPermKeys) {
        expect(
          allowedSet.has(permKey),
          `Role "${role}" guide mentions disallowed permission "${permKey}"`,
        ).toBe(true);
      }

      // Also verify every granted permission for the role is documented in the guide
      const documentedSet = new Set<string>(foundPermKeys);
      for (const expectedKey of allowedSet) {
        expect(
          documentedSet.has(expectedKey),
          `Role "${role}" guide is missing granted permission "${expectedKey}"`,
        ).toBe(true);
      }
    });
  }
});

describe("WP-20 pilot checklist keeps blocking owner decisions open", () => {
  it("docs/pilot-checklist.md leaves D4, D5, D7, D12, and physical printer test unchecked", () => {
    const filePath = path.resolve(process.cwd(), "docs", "pilot-checklist.md");
    expect(fs.existsSync(filePath)).toBe(true);

    const content = fs.readFileSync(filePath, "utf8");
    expect(content).toMatch(/- \[ \] \*\*D4 —/);
    expect(content).toMatch(/- \[ \] \*\*D5 —/);
    expect(content).toMatch(/- \[ \] \*\*D7 —/);
    expect(content).toMatch(/- \[ \] \*\*D12 —/);
    expect(content).toMatch(/- \[ \] \*\*Physical receipt printer test/);
    expect(content).toMatch(/- \[ \] Customer notice text reviewed/);
    expect(content).toMatch(/- \[ \] Parallel run completed for at least \*\*5 operating days\*\*/);
  });
});
