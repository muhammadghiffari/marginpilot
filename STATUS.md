# STATUS (update at the end of every task; agents load this each session)

## HANDOFF 2026-12-25 (review of the audit fixes; read this block first)
**State.** Branch `final/public-demo`, pushed on 2026-12-25 at the owner's request; no pull request yet, `main` unchanged. Four reviews found that audit fixes 2, 3, 4, 5, 8 and 11 were not complete; the later rounds are in `docs/AUDIT.md` with their commits. New rules: D-074 to D-082, new risks R29 and R30. `contracts/src` is unchanged.
**Tests.** `bash scripts/verify-all.sh` GREEN, nothing left out: 150 Forge (6 suites) + 96 core + 521 agent + 21 web + 8 eval = 796 passed, 0 failed. Output: `docs/evidence/verify-all-fourth-review-2026-12-25.txt`, code at 238353c. The run before it, at 4d47f3a, was RED: 3 tests in `openai-compat.test.ts` failed with a fetch `TypeError`. Windows can give a test server a port that `fetch` refuses (6665, 6667, 6669); 238353c makes that helper avoid them. Other tests that listen on port 0 do not avoid them yet. ~~Run in the working copy, not in a fresh clone.~~
**Local chain.** `ANVIL_PORT=4192 AGENT_PORT=4193 bash scripts/e2e-anvil.sh` GREEN, run `COMPLETED`, two mined actions: `evidence/anvil-e2e-20261224T180113Z.json`, code at 4d47f3a (238353c changes only a test). This script does no market reset. A `jq` stand-in outside the project was used.
**Fresh clone.** At 85c2bef on Linux (WSL): `verify-all.sh` GREEN with the same 796 tests (`docs/evidence/verify-all-fresh-clone-2026-12-25.txt`), web build, `check-bundle.sh`, and `browser-e2e.sh` PASS (questions and edits, signing, rescue with two mined actions, market reset). `browser_demo.py` OK in Edge. The first `browser-e2e.sh` run failed because the test took the hint text for the list of answers; 85c2bef corrects the test.
**Not run.** GitHub CI, a real model, the container. The unpause during a reset (D-079) ran only against fakes: the vault was not paused in the browser run.
**Owner steps.** `docs/HUMAN.md`, parts 5 and 6.

## HANDOFF 2026-12-24 (audit fixes; older)
**State.** Branch `final/public-demo`, local only, not pushed. The 19 findings of `docs/AUDIT.md` are handled; each has its commit there. New rules: D-063 to D-073. `contracts/src` is unchanged.
**Tests.** `bash scripts/verify-all.sh` GREEN, nothing left out: 150 Forge (6 suites) + 96 core + 283 agent + 16 web + 8 eval = 553 passed, 0 failed. Output: `docs/evidence/verify-all-audit-fixes-2026-12-24.txt`. Run in the working copy, not in a fresh clone.
**Not run after the fixes.** `scripts/e2e-anvil.sh`, `scripts/browser-e2e.sh`, the browser check of the demo, GitHub CI, a real model, the container.
**Owner steps.** `docs/HUMAN.md`, new parts 5 and 6.

## HANDOFF 2026-12-24 (contract tests and model client; older, same day)
**State.** Branch `final/public-demo`, local only, not pushed. `docs/PLAN-2.md` tasks 1 and 2 are done. `contracts/src` is unchanged since `e117df1`.
**Tests.** `bash scripts/verify-all.sh` GREEN, nothing left out: 149 Forge (5 suites) + 92 core + 184 agent + 14 web + 8 eval = 447 passed, 0 failed. Output: `docs/evidence/verify-all-contracts-2026-12-24.txt`. Forge 1.11.0. Run in the working copy, not in a fresh clone.
**149 against 151.** The source has 148 `test...` and 3 `invariant_...` functions; this Forge version counts the 3 invariants as one test.
**Local chain.** `ANVIL_PORT=4192 AGENT_PORT=4193 bash scripts/e2e-anvil.sh` GREEN, run `COMPLETED`, two mined actions: `evidence/anvil-e2e-20261224T052237Z.json`. Port 8547 could not be used during that run (Windows refused it). `jq` is not installed here; a stand-in outside the project was used.
**Also done.** A provider that ignores `max_tokens` is stopped by a test question or at its first too long answer; one call can still pass the cost cap (R27, D-061), the client corrects refused `max_tokens`/`temperature` (D-062), the vault ABI was exported again.
**Never run.** GitHub CI, a real model, the container, a public host. `scripts/browser-e2e.sh` was not run this time.
**Owner steps.** `docs/HUMAN.md` (Indonesian).

## HANDOFF 2026-12-24 (public demo; older, same day)
**State.** Branch `final/public-demo`, local only, not pushed. `docs/PLAN.md` tasks 1 to 5 are done as far as this computer allows; proof per task in `docs/PROGRESS.md`, decisions D-049 to D-060.
~~**Tests.** 92 core + 156 agent + 14 web + 8 eval = 270 passed. Forge tests **not run** (no Foundry here); last green record is 2026-10-28.~~
**New.** CI file, three visible attacks, `live-run` command with a $1 cap (never run with a real model), one simulated market per visitor, container and `fly.toml`, new README.
**Owner steps.** `docs/HUMAN.md`: ~~Forge tests,~~ push and pull request, model key, hosting.
**Replaces in the block below:** next tasks 5, 10 and CI. The Fly env list below is for a Sepolia deployment; the public demo is a simulation and needs **no** secrets.

## HANDOFF 2026-10-28 (older)
**State.** `main` = `origin/main`, gate green (verify-all, 2026-10-28): 149 Forge + 91 core + 117 agent + 10 web + 8 eval = 375 tests. Tasks 1-4 and 6 done and pushed:
1 integrated remote work (D-042/D-043; local I-02 commits stay on `wip/dev-a-local`, not pushed), MIT license, README "Team and roles";
2 EIP-712 digest pin (Solidity vs viem) + vault signature edge-case tests (T09d-g);
3 UI/chain bugs fixed with regression tests (D-047: viem block-number cache made snapshots stale on fast chains; non-JSON error responses; SSE notice);
4 public-demo hardening (D-048): demo envelope, Origin check, CSP, cooldowns, SSE caps, gas guard, guarded `POST /api/demo/reset`, `/api/health`, `scripts/check-bundle.sh`;
6 redactor keeps tx/plan hashes in hash-named fields (free text still redacted); evidence generator `apps/agent/src/cli/evidence.ts`
(`collect | add-tx | import | generate`, tests `apps/agent/test/evidence.test.ts`); `evidence/manifests/sepolia-run2-2026-10-21.json` + `evidence/receipts/...json` = 40 REAL Sepolia receipts re-read from chain (all success).
**Tools.** `bash scripts/browser-e2e.sh` = fresh anvil 31338 + deploy + agent + headless Chromium UI rescue + reset + evidence generate + bundle scan (needs `pip install playwright`; one run ~2 min; never run two at once, it has a lock). `SERVE_ONLY=1` keeps the stack up.
**Rules in force.** `contracts/src/*.sol` frozen (tests only; ask if a change seems needed). No force push, no tags, merge not rebase. Date docs honestly: the 20 Oct 23:59 Beijing deadline passed (D-046). Node here is v26 (repo wants 22): warnings only.
**Next tasks (user order):** 8 explicit-gas Sepolia deploy with fresh keys (dry-run gas first; remove the Sepolia refusal in `scripts/deploy-testnet.sh`; archive the current `deployments/11155111.json` as `11155111-run2.json`; vault deploy ~15.89M gas, keep bytecode identical),
9 reuse `scripts/testnet-evidence.sh` (6 vault rejections incl. Paused) + one S1 through the UI + kill switch through the UI, record with `evidence add-tx/collect`, then `generate` to `docs/submission/EXECUTION-EVIDENCE.md` (archive the old hand-written one as `EXECUTION-EVIDENCE-2026-10-21.md`),
10 Dockerfile + `fly.toml` (ONE always-on machine, auto_stop off, min 1, no autoscale; `TRUST_PROXY=true`), exact env list below, smoke test the public URL,
5 live LLM once during the Sepolia/public smoke run (`LLM_*` env, record via `collect`: audit shows model),
11 docs refresh from one fresh-clone verify-all (README, TECH-DOC, SECURITY-SELF-ASSESSMENT, DEMO-SCRIPT, CHECKLIST, KNOWN-RISKS dup R22, stale M3/M4 lines), 12 final gate. Also still to do: `.github/workflows/verify.yml` (minimal; push needs `workflow` token scope).
**Fly env (names only, set with `fly secrets set`):** CHAIN_MODE=testnet CHAIN_ID=11155111 RPC_URL (dedicated, in-sync) DEMO_OWNER_PRIVATE_KEY EXECUTOR_PRIVATE_KEY ALLOW_DEMO_CONTROLS=true EXPLORER_BASE_URL=https://sepolia.etherscan.io HOST=0.0.0.0 PORT TRUST_PROXY=true ALLOWED_ORIGINS(optional) MIN_EXECUTOR_BALANCE_WEI; live LLM: LLM_PROVIDER LLM_MODEL LLM_BASE_URL LLM_API_KEY (+ LLM_FALLBACK_*).
**HUMAN items open.** (a) two fresh Sepolia keys imported with `cast wallet import` (owner/deployer, executor) and funded after the dry-run estimate; (b) dedicated Sepolia RPC URL (public nodes are out of sync / drpc is paid); (c) Fly.io account + secrets; (d) LLM key with a spend cap; (e) `workflow` scope on the gh token for CI; (f) present for every broadcast; (g) confirm "Team and roles" names in README (Dev A = Muhammad Ghiffari, Dev B = Radith were assumed from the task split); (h) submission-era items in `docs/submission/CHECKLIST.md` (deck, video, organizer email) are untouched.
**Known gaps.** FR-01 only 12 prompts; FR-05 grounding test missing; FR-15/16 missing; S6/S8 no scenario tests; R20 custom ecrecover unaudited; MetaMask path never run with a real wallet (R24); redactor still masks 64-hex values in free text by design.

Last updated: 2026-10-21. The default demo remains SIMULATED. Real EVM transactions have now
mined on **Ethereum Sepolia 11155111** against a self-deployed SIMULATED lending market; local
anvil 31338 remains separate evidence. The local `.env` still points at anvil; Sepolia was run
using an ignored temporary override file (without duplicating keys).
- **Real chain adapter (2026-10-21):** `apps/agent/src/chain/viem-port.ts` implements reads,
  simulate-before-submit, receipt handling, unknown-tx reconciliation, owner/executor writes and
  custom-error decoding. `AgentRuntime` serves both modes; `CHAIN_MODE=simulated|anvil|testnet|chain`
  is explicit (no silent fallback). Owner signing supports a server key that must match the
  deployment owner, or a browser-wallet EIP-712 prepare/verify/relay flow.
- **Local-anvil E2E GREEN:** `bash scripts/e2e-anvil.sh` on a throwaway chain 31338 deployed the
  simulator, refreshed prices, installed mandate #1, ran the two-repay rescue and mined both actions.
  Evidence: `evidence/anvil-e2e-20261021T060254Z.json` (mandate
  `0x62dcec…0b8ad`, actions `0x85136a…d8366` and `0x82088d…f5225`). This is REAL EVM on anvil,
  **not public testnet**; the UI labels it `ANVIL`.
- **Current gate:** `scripts/verify-all.sh` GREEN = 145 Forge + 89 core + 81 agent + 8 web + 8 eval =
  **331 tests**; `check-secrets: clean`; workspace typechecks green (2026-10-21). The merged
  `a/A-05-adversarial` branch adds 15 Foundry adversarial tests and 3 A-06 invariants.
- **Public Sepolia run driven from the browser (primary proof):** vault
  `0xd7FC116f1acaE8cE017114aD7E41F132a998743C` on chain `11155111`. A Playwright session against
  the served console shocked the market with the owner controls, drafted and signed mandate #13
  (tx `0xe70ba8…f5a8`) and ran the rescue: **run `run-mvihf91d-1` = `COMPLETED`**, two mined
  REPAY actions `0x756b52…6e04` ($86.57) and `0xadb2d8…5fb9` ($163.59),
  `spentUsd(2) = $250.16 / $260`, pool HFs `0.942857… → 1.005002…` and `1.051428… → 1.116670…`,
  audit chain verified. 13 receipts re-read from a second public RPC:
  `evidence/sepolia-ui-e2e-20261022.json`. Screenshots:
  `docs/submission/screenshots/testnet-sepolia-{desktop,mobile}.png`.
- **UI now links the explorer:** the `TESTNET` badge opens the vault, a **Deployment** card links
  all seven contracts, the owner-signed mandate transaction is linked, and every mined action links
  to Etherscan (`apps/web/src/app.tsx`).
- **Agent now completes a rescue in one run on a slow chain:** a plan that ages past
  `MAX_PLAN_AGE_BLOCKS` is **replanned** (fresh observe → fresh plan → continue) instead of ending
  the run; the stale action is never broadcast. Covered by
  `apps/agent/test/run-session.test.ts` (a chain that advances four blocks per mined action).
- **Read-consistency fix (2026-10-22):** a public RPC load-balances over nodes with different
  sync heights, so mixed snapshots caused a `$0.00` ledger row for a real `$163.59` action and a
  planner that read a spent budget from the previous mandate. The agent now reads every
  snapshot at one explicit block, re-reads until a mined action is visible, and fails closed when
  the mandate does not match the vault's active mandate (2 new agent tests).
- **First Sepolia deployment (API-driven):** vault `0x2014c1F2f3175f46f9b2158fe68510Dc3F05fFA1`,
  mandate tx `0xa01bc7…22e1d`, REPAY receipts `0x72abb3…e640c2` and `0xe43f22…ca103a`, both runs
  `COMPLETED_PARTIAL` (the run stopped at the plan-age limit before the replan fix). Verified
  receipts: `evidence/sepolia-e2e-20261021.json`; the archived record is
  `deployments/11155111-run1.json`. Read-only `scripts/verify-sepolia-bytecode.sh` matched all
  seven on-chain creation inputs to pinned source.
- **A-10 tooling merged (2026-10-21):** `scripts/testnet-evidence.sh` with `evidence/testnet-31337.json` / `evidence/TESTNET-EVIDENCE.md` (15 txs, H1 success + R1–R6 expected reverts); keystore mode via `OWNER_ACCOUNT`/`EXECUTOR_ACCOUNT` also works on chain 31337, and a testnet deploy writes `eval/fixtures/testnet-<chainId>.json` instead of the committed local fixture.
- **Sepolia deployment caveat:** Forge's gas estimates produced failed creation transactions;
  successful contracts were deployed with explicit per-tx `cast` gas limits and an optimized
  via-IR vault. `scripts/deploy-testnet.sh` now **refuses Sepolia before broadcast** rather than
  risk another failed deployment; a reviewed explicit-gas replacement remains outstanding. The
  current oracle refresh CLI selects the on-chain admin key (the executor is not the admin).
- **Earlier validation (2026-10-20):** Part 2 remains SIMULATED (`MockChainPort`, D-034);
  D-036 LLM client is mock-tested only; the web console was verified at 1440px/390px; A-04/A-07 are
  merged (`7039146`/`c7000f0`); push credentials are still missing.

## Milestones
- [ ] M0 Setup done (both machines pass `scripts/preflight.sh`; repo pushed; keys funded) — Owner; push still blocked
- [x] M1 Foundations: contracts compile + core types/optimizer tests green; `MockChainPort` ready
- [x] M2 End-to-end on anvil: S1 + S7 automated, agent drives vault via `ViemChainPort` (2026-10-21)
- [ ] M3 Testnet: Sepolia deployed and a **browser-driven rescue completed** (run `run-mvi45nsz-2`, `COMPLETED`, two mined REPAYs); S2/S7 (+S3/S4) and a reproducible guarded deploy remain
- [ ] M4 Eval + docs: `pnpm eval:run` results, security self-assessment, tech doc filled — eval done; public-testnet evidence recorded in `evidence/sepolia-ui-e2e-20261021.json`
- [ ] M5 Public URL live, final verification, submitted

## Task board (ids and deliverables in tasks/*.md; states: todo / doing / blocked / done)
| Task | Owner | Pri | State | PR/commit | Notes |
|---|---|---|---|---|---|
| A-01 | Dev A | P0 | done | b6b5a7f | Foundry scaffold, MockERC20 + MockOracle, 7 tests |
| A-02 | Dev A | P0 | done | f1d41c1 | LendingSim; HF 0.942857/1.051429, 11 tests |
| A-03 | Dev A | P0 | done | a7893aa | MockSwap; 30 bps fee, slippage, setBroken, 5 tests |
| A-04 | Dev A | P0 | done | #1 `7039146` + `b01a970` | Auth/pause/withdraw; EIP-712 mandate; checks #1–#16; effects + `ActionExecuted`; D-030/D-031/D-032 role + reserve-price parity; 125 Forge tests |
| A-05 | Dev A | P0 | done | `a/A-05-adversarial` `2dd2611` | Adversarial T01–T16 suite; T09c rejects signatures bound to another vault or chainId with `BadSignature`; 145 Forge tests; merged with main |
| A-06 | Dev A | P0 | todo | | |
| A-07 | Dev A | P0 | done | #2 `c7000f0` | `Deploy.s.sol` + `scripts/deploy.sh`; `deployments/31337.json`, `eval/fixtures/base.json`, 5 ABIs; 128 Forge tests |
| A-08 | Dev A | P0 | todo | | |
| A-09 | Dev A | P0 | cut | D-034 | anvil runner + liquidator bot cut to protect the deadline; Part 2 runs SIMULATED on `MockChainPort` |
| A-10 | Dev A | P0 | doing | `a/A-10-testnet` `6505654` + local evidence | `scripts/testnet-evidence.sh` + `evidence/testnet-31337.json` (15 txs, H1 + R1–R6 reverts), keystore mode, chain-specific testnet fixtures; plus the public Sepolia vault and four mined REPAY receipts; S2/S7 and a reproducible guarded deploy wrapper are still outstanding |
| B-18 | Dev B | P0 | doing | local | Browser-driven Sepolia rescue (`COMPLETED`) + explorer links in the console + replan-on-stale-plan fix; docs/commits pending |
| A-11 | Dev A | P1 | todo | | |
| A-12 | Dev A | P1 | todo | | |
| A-13 | Dev A | P0 | todo | | |
| B-01 | Dev B | P0 | done | 759a7cc | workspace scaffold; `pnpm -r typecheck`, `pnpm -r test`, verify-all green |
| B-02 | Dev B | P0 | done | b499d92 | strict types/schemas; 10 tests pass, typecheck green |
| B-03 | Dev B | P0 | done | d82f8dd | 6/18-dec valuation, HF pinned 0.942857/1.051429; 18 tests green |
| B-04 | Dev B | P0 | done | 250462e | pinned 86.57/163.59, 250.16 spend, 16.417875 loss, baseline 64.00; 11 optimizer tests |
| B-05 | Dev B | P0 | done | 9284979 | ordered #1-#15 + pure #16; 21 policy tests, D-023 set; D-025 |
| B-06 | Dev B | P0 | done | 43282e9 | 31 new tests: atomic rollback, UNKNOWN no-resubmit, event ledger, audit chain, redactor, state machines; 81 total |
| B-07 | Dev B | P0 | done | 81837e6 | `LlmClient`, typed live stub, `ScriptedLlm`, normalizer, clarifications, sanitizer/tripwire; m01–m12 zero dangerous widening; 16 tests green |
| B-08 | Dev B | P0 | done | 5f61240 + 8fcbb0d | `ViemChainPort` in `apps/agent/src/chain/viem-port.ts`; explicit `CHAIN_MODE`, owner-key + browser-wallet signing, receipt/unknown handling; local-anvil E2E green (`evidence/anvil-e2e-20261021T060254Z.json`). Public testnet remains A-10 (human). |
| B-09 | Dev B | P0 | done | d8b0701 | fixed tool set + orchestrator; S1–S5/S7/S9 green with `ScriptedLlm` on `MockChainPort` (SIMULATED); 12 tests; verify-all GREEN |
| B-10 | Dev B | P0 | done | 81c5794 | Fastify API + SSE + zod + demo gating + 429 + static serving + demo signing; 8 contract tests; verify-all GREEN |
| B-11 | Dev B | P0 | done | 99ecd55 | Vite/React console served with the API: compile/sign/run/SSE/audit/scenario lab; 5 web tests; 1440px + 390px browser check; all labels SIMULATED |
| B-12 | Dev B | P0 | done | 4c4da28 + Part 2 | Part 1: 500 seeded SIMULATED cases + generated summary. Part 2 (`eval/results/2026-10-20T14-11-32-655Z/`): 28 SIMULATED runs (A–D × S1–S5/S7/S9/T15); D 0 violations 7/7 acceptance; 8 eval tests |
| B-13 | Dev B | P1 | todo | | |
| B-14 | Dev B | P1 | todo | | |
| B-15 | Dev B | P1 | todo | | |
| B-16 | Dev B | P1 | todo | | |
| B-17 | Dev B | P2 | todo | | |
| I-1 | both | - | todo | | |
| I-2 | both | - | todo | | |
| I-3 | both | - | todo | | |
| I-4 | both | - | todo | | |
| I-5 | both | - | todo | | |
| I-6 | both | - | todo | | |

## Pinned versions (fill when installed: forge-std, OpenZeppelin if used, solc, viem, zod, vitest, Fastify/Express, Vite)
- solc 0.8.24 (`contracts/foundry.toml`)
- forge-std v1.17.0 (`f3dae6e`, `contracts/foundry.lock`)
- OpenZeppelin v5.0.2 (`dbb6104`, `contracts/foundry.lock`)

## Spec notes for Dev B (2026-10-20)
- **EIP-712:** arrays use standard encoding (each address padded to 32 bytes, concatenated, `keccak256`), not `abi.encodePacked(address[])`. `SET_MANDATE_TYPEHASH` is the full EIP-712 `encodeType` hash, including the referenced `Mandate` type string. viem's `hashTypedData` already does both; `INTERFACES.md` §8 types are unchanged.
- **Events:** vault pause events are `VaultPaused` / `VaultUnpaused`; the error remains `Paused` (D-022). Update any ABI/event usage accordingly.
- **Pools:** `MandateVault` reads `LendingSim.pools(uint8)` for the collateral/debt tokens (checks #11 and #16). `CONTRACTS.md` §2.3 will document that public getter; `PolicyContext.pools` already carries exactly `{ collateralToken, debtToken }` per pool.
- **Wrong-role target (D-030/D-032):** on chain, a lending action at an allowed target that is not `LendingSim` maps the failed `pools()` read (start of #11) to `TargetNotAllowed`; a SWAP at a target that answers `pools()` is rejected immediately after #9. The mirror already names both; move its SWAP check from after #15 to after #9 to match the vault's precedence. `PolicyContext.lendingSim`/`swapTarget` carry the roles.
- **Missing price (D-032):** the vault maps a missing oracle price in the #11 price set (including the reserve token) to `StalePrice`; it no longer leaks `MockOracle.UnknownToken`.

## Blockers
- **M3 completion still pending:** S2/S7/kill-switch public-testnet cases have not been broadcast;
  `scripts/deploy-testnet.sh` refuses Sepolia after its earlier Forge gas failures, so a
  reproducible guarded explicit-gas path is still needed. The existing Sepolia deployment and
  public receipts are real; do not conflate this tooling gap with a missing broadcast.
- **Push still needs the human's terminal:** agent-side git has no cached credential
  (`could not read Username for 'https://github.com'` with `GIT_TERMINAL_PROMPT=0`); no credential
  may be pasted to an agent. Local work is committed in small commits; push remains the human's.
- **A-09 was cut** (D-034): Part 2 numbers remain SIMULATED on `MockChainPort`. The local-anvil E2E
  is separate real-EVM proof; it does not turn Part 2 into on-chain results.
- **A-13 (public URL)** is human-run and not done.

## Decisions needed from human
See `docs/DECISIONS.md` rows with OPEN/VERIFY (D-003, D-013, D-020, D-021). D-006 and D-016 are superseded by D-036/D-035; D-018 is superseded by D-027.
