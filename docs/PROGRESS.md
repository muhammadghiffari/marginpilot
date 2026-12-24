# Progress

| Task | State | Command that proves it | Result |
|---|---|---|---|
| 1 Fresh check and CI | Done, except the contract tests and CI itself | `bash scripts/verify-all.sh` in a fresh clone | Green, 226 tests; contract tests skipped (no Foundry here). Output: `docs/evidence/verify-all-2026-12-24.txt`. CI has not run: nothing is pushed |
| 2 Attack scenarios | Done | `pnpm --filter @marginpilot/agent test`, `pnpm --filter @marginpilot/web test` | `attacks.test.ts` 8 passed, `view.test.tsx` 6 passed |
| 3 Recorded live-model run | Code done; the real run needs the owner's key | `pnpm --filter @marginpilot/agent test`; `pnpm --filter @marginpilot/agent live-run` | `live-run.test.ts` 11 passed with a fake model. Without a key the command stops and names the missing settings. **No real model was called** |
| 4 Public demo | Done, except the real container build and the hosting | `pnpm --filter @marginpilot/agent test`; `uv run --no-project --with playwright python apps/web/test/browser_demo.py --channel msedge` | `visitors.test.ts` 9 passed. Browser check OK in Edge at 1440 and 390 px: attacks, run, signing without a key, reset, two visitors, server restart, keyboard, no console errors. Docker is not running here, so the image was **not built**; its steps were repeated by hand in an empty folder, and the browser check ran on that copy. The Chrome DevTools MCP was not available, so Playwright was used |
| 5 README and status | Done; the demo link is missing until the demo is online | `bash scripts/verify-all.sh` (it checks the links) | Every claim in the table links to a test, a transaction or a file. Both Sepolia transactions were read again from two public nodes. The evaluation gave the same numbers again |
| Independent review | Done | A reviewer that did not write the code found no critical and 4 important problems. All four were reproduced with a test that failed first, then fixed: recovery behind a proxy, a note that was not logged, limits that hit people on one Wi-Fi, two runs starting at the same moment |

## Finish line of the PRD

| ID | Result | Proof |
|---|---|---|
| R1 All checks from a fresh clone | **partly** | `scripts/verify-all.sh` is green with 270 TypeScript tests: `docs/evidence/verify-all-final-2026-12-24.txt`. The contract tests were skipped, because Foundry is missing |
| R2 The same checks on GitHub | **not shown** | `.github/workflows/verify.yml` is written. Nothing was pushed |
| R3 Demo without wallet, funds or key | pass on this computer | `apps/web/test/browser_demo.py`. Not online yet, and the container was not built |
| R4 Three attacks | pass | `apps/agent/test/attacks.test.ts`, `docs/evidence/attacks-1440.png` |
| R5 One recorded run with a real model | **not done** | needs the owner's key: `docs/HUMAN.md` |
| R6 Every claim has proof | pass | the table in `README.md`; claims without proof were removed or are listed as not shown |

## Known small problems, not fixed

1. One call can cost more than 1 dollar if the provider ignores `max_tokens` (R27).
2. In the mode for models without tools, broken arguments become an empty call. No money can move this way, because an action needs a plan ID.
3. Some OpenAI reasoning models refuse `max_tokens`. The run stops safely.
4. If the model endpoint answers `null`, the message is unclear. Nothing is done.
