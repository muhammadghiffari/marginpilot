# Progress

| Task | State | Command that proves it | Result |
|---|---|---|---|
| 1 Fresh check and CI | Done, except the contract tests and CI itself | `bash scripts/verify-all.sh` in a fresh clone | Green, 226 tests; contract tests skipped (no Foundry here). Output: `docs/evidence/verify-all-2026-12-24.txt`. CI has not run: nothing is pushed |
| 2 Attack scenarios | Done | `pnpm --filter @marginpilot/agent test`, `pnpm --filter @marginpilot/web test` | `attacks.test.ts` 8 passed, `view.test.tsx` 6 passed |
