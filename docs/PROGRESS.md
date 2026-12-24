# Progress

| Task | State | Command that proves it | Result |
|---|---|---|---|
| 1 Fresh check and CI | Done, except the contract tests and CI itself | `bash scripts/verify-all.sh` in a fresh clone | Green, 226 tests; contract tests skipped (no Foundry here). Output: `docs/evidence/verify-all-2026-12-24.txt`. CI has not run: nothing is pushed |
| 2 Attack scenarios | Done | `pnpm --filter @marginpilot/agent test`, `pnpm --filter @marginpilot/web test` | `attacks.test.ts` 8 passed, `view.test.tsx` 6 passed |
| 3 Recorded live-model run | Code done; the real run needs the owner's key | `pnpm --filter @marginpilot/agent test`; `pnpm --filter @marginpilot/agent live-run` | `live-run.test.ts` 11 passed with a fake model. Without a key the command stops and names the missing settings. **No real model was called** |
| 4 Public demo | Done, except the real container build and the hosting | `pnpm --filter @marginpilot/agent test`; `uv run --no-project --with playwright python apps/web/test/browser_demo.py --channel msedge` | `visitors.test.ts` 9 passed. Browser check OK in Edge at 1440 and 390 px: attacks, run, signing without a key, reset, two visitors, server restart, keyboard, no console errors. Docker is not running here, so the image was **not built**; its steps were repeated by hand in an empty folder, and the browser check ran on that copy. The Chrome DevTools MCP was not available, so Playwright was used |
| 5 README and status | Done; the demo link is missing until the demo is online | `bash scripts/verify-all.sh` (it checks the links) | Every claim in the table links to a test, a transaction or a file. Both Sepolia transactions were read again from two public nodes. The evaluation gave the same numbers again |
