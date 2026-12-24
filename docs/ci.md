# CI Pipeline & Branch Protection Guide

The GitHub Actions workflow in `.github/workflows/ci.yml` defines three jobs that run on every pull request and push to `main`.

## Jobs

| Job ID | Check name (for branch protection) | What it runs |
|---|---|---|
| `verify` | `Lint, Typecheck, Unit, Build` | `pnpm install --frozen-lockfile`, `pnpm audit --audit-level high`, `pnpm check:no-aggregator-calls`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test:unit`, `pnpm db:migrate`, `pnpm db:seed` (`Verify idempotent seed`), `pnpm build` |
| `integration` | `Integration tests` | Boots `postgres:17-alpine`, bootstraps Supabase-compatible `anon` / `authenticated` / `service_role` roles, runs `pnpm db:migrate`, `pnpm db:seed`, and `pnpm vitest run tests/integration` with strict skip detection (`numPendingTests === 0`, `numTodoTests === 0`, `numFailedTests === 0`, `numPassedTests > 0`) |
| `e2e` | `E2E tests (desktop & android)` | Runs after `verify` and `integration`; starts local Supabase CLI (`v3.7.0`), exports local env vars, resets DB schema + migrates + restarts Realtime + seeds, installs Chromium, builds Next.js, runs `pnpm test:e2e` for both `desktop` (`1366×768`) and `android` (`390×844`), and uploads `playwright-report/` + `test-results/` on failure |

### Action Version Pinning

All workflow actions use **major-version tags** to match the repository's existing convention:
- `actions/checkout@v4`
- `pnpm/action-setup@v4` (`version: 10.34.10`)
- `actions/setup-node@v4` (`node-version: "22"`)
- `supabase/setup-cli@v3` (`version: "3.7.0"`, matching `package.json`)
- `actions/upload-artifact@v4`

## Required GitHub Branch-Protection Settings (Owner Action Required)

These settings **cannot** be applied from the local repository. Configure them on GitHub under **Settings → Branches → Branch protection rules** (or **Rules → Rulesets**):

1. **Target branch:** `main`
2. Enable **Require a pull request before merging**
   - Require approvals: `1` (or as desired by the owner)
   - Dismiss stale pull request approvals when new commits are pushed
3. Enable **Require status checks to pass before merging**
   - Enable **Require branches to be up to date before merging**
   - Select **all three** required checks:
     - `Lint, Typecheck, Unit, Build`
     - `Integration tests`
     - `E2E tests (desktop & android)`
4. Enable **Do not allow bypassing the above settings** (recommended)
5. Disable **Allow force pushes** and **Allow deletions**

## Integration Test Skip Guard (`DEC-51`)

Database integration tests that previously used inline `process.env.DATABASE_URL ? describe : describe.skip` now use `tests/integration/describe-db.ts`:
- When `CI` is set, missing `DATABASE_URL` throws immediately and `describeDb` always resolves to `describe` (never `describe.skip`).
- Locally (when `CI` is unset/false), missing `DATABASE_URL` continues to skip gracefully.

<!-- Branch protection verification test PR (safe to keep or remove). -->
