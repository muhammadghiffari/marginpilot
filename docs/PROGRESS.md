# Progress

| Task | State | Command that proves it | Result |
|---|---|---|---|
| 1 Fresh check and CI | Done, except the contract tests and CI itself | `bash scripts/verify-all.sh` in a fresh clone | Green, 226 tests; contract tests skipped (no Foundry here). Output: `docs/evidence/verify-all-2026-12-24.txt`. CI has not run: nothing is pushed |
| 2 Attack scenarios | Done | `pnpm --filter @marginpilot/agent test`, `pnpm --filter @marginpilot/web test` | `attacks.test.ts` 8 passed, `view.test.tsx` 6 passed |
| 3 Recorded live-model run | Code done; the real run needs the owner's key | `pnpm --filter @marginpilot/agent test`; `pnpm --filter @marginpilot/agent live-run` | `live-run.test.ts` 11 passed with a fake model. Without a key the command stops and names the missing settings. **No real model was called** |
