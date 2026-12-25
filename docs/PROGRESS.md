# Progress

| Task | State | Command that proves it | Result |
|---|---|---|---|
| 1 Fresh check and CI | ~~Done, except the contract tests and CI itself~~ Done, except CI itself (contract tests: see R1) | `bash scripts/verify-all.sh` in a fresh clone | Green, 226 tests; contract tests skipped (no Foundry here). Output: `docs/evidence/verify-all-2026-12-24.txt`. CI has not run: nothing is pushed |
| 2 Attack scenarios | Done | `pnpm --filter @marginpilot/agent test`, `pnpm --filter @marginpilot/web test` | `attacks.test.ts` 8 passed, `view.test.tsx` 6 passed |
| 3 Recorded live-model run | Code done; the real run needs the owner's key | `pnpm --filter @marginpilot/agent test`; `pnpm --filter @marginpilot/agent live-run` | `live-run.test.ts` 11 passed with a fake model. Without a key the command stops and names the missing settings. **No real model was called** |
| 4 Public demo | Done, except the real container build and the hosting | `pnpm --filter @marginpilot/agent test`; `uv run --no-project --with playwright python apps/web/test/browser_demo.py --channel msedge` | `visitors.test.ts` 9 passed. Browser check OK in Edge at 1440 and 390 px: attacks, run, signing without a key, reset, two visitors, server restart, keyboard, no console errors. Docker is not running here, so the image was **not built**; its steps were repeated by hand in an empty folder, and the browser check ran on that copy. The Chrome DevTools MCP was not available, so Playwright was used |
| 5 README and status | Done; the demo link is missing until the demo is online | `bash scripts/verify-all.sh` (it checks the links) | Every claim in the table links to a test, a transaction or a file. Both Sepolia transactions were read again from two public nodes. The evaluation gave the same numbers again |
| Independent review | Done | A reviewer that did not write the code found no critical and 4 important problems. All four were reproduced with a test that failed first, then fixed: recovery behind a proxy, a note that was not logged, limits that hit people on one Wi-Fi, two runs starting at the same moment |

## Finish line of the PRD

| ID | Result | Proof |
|---|---|---|
| R1 All checks from a fresh clone | ~~partly~~ pass | `scripts/verify-all.sh` in a fresh clone with submodules on Linux (WSL), at `85c2bef`: 150 contract tests and 646 TypeScript tests, nothing left out: `docs/evidence/verify-all-fresh-clone-2026-12-25.txt`. The web build and `scripts/check-bundle.sh` passed there too, and `scripts/browser-e2e.sh` passed on a local chain: questions, signing, rescue, market reset |
| R2 The same checks on GitHub | **not shown** | `.github/workflows/verify.yml` is written. The branch was pushed on 2026-12-25; the check starts only with a pull request |
| R3 Demo without wallet, funds or key | pass on this computer | `apps/web/test/browser_demo.py`, repeated on 2026-12-25 in Edge. Not online yet, and the container was not built |
| R4 Three attacks | pass | `apps/agent/test/attacks.test.ts`, `docs/evidence/attacks-1440.png` |
| R5 One recorded run with a real model | **not done** | needs the owner's key: `docs/HUMAN.md` |
| R6 Every claim has proof | pass | the table in `README.md`; claims without proof were removed or are listed as not shown |

## Known small problems

~~Not fixed.~~ Fixed as far as code can, on 2026-12-24. All tests use a fake model or a local mock server.

| Problem (as it was) | Now | Test |
|---|---|---|
| 1. ~~One call can cost more than 1 dollar if the provider ignores `max_tokens` (R27).~~ | A test question goes first; the first answer over the limit is the last. **Still possible:** one call by a provider that keeps the limit in the test and breaks it later (R27) | `live-run.test.ts`: "a test answer with ... stops the run before any real call", "a later call over the output limit is counted and is the last one", "tokens counted only in the total stop the test question and are charged" |
| 2. ~~In the mode for models without tools, broken arguments become an empty call.~~ | Broken text stays text | `openai-compat.test.ts`: "without tool support, arguments given as ... are not turned into an empty call" |
| 3. ~~Some OpenAI reasoning models refuse `max_tokens`. The run stops safely.~~ | The client corrects `max_tokens` and `temperature` once each | `openai-compat.test.ts`: "corrects max_tokens and temperature, keeps the tools, and remembers both", "corrects each setting once, then fails as before" |
| 4. ~~If the model endpoint answers `null`, the message is unclear.~~ | "the answer is not a chat completion" | `openai-compat.test.ts`: "a 200 answer that is ... is refused with a clear message" |

## Never run

GitHub CI, a real model, the container, a public host.
