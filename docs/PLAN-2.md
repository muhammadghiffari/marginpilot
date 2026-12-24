# MarginPilot Second Plan: contract tests and the model client

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** All contract tests run on this computer, and the four small problems in `docs/PROGRESS.md` are fixed as far as code can fix them.

**Architecture:** The changes stay in the model client (`apps/agent/src/llm/`) and the recorded run (`apps/agent/src/live/run.ts`). The contracts do not change.

**Tech Stack:** TypeScript strict, zod, Vitest, Foundry 1.11.0 (installed for this user on 24 December 2026), Solidity 0.8.24.

**Spec:** `docs/PRD-final.md` (R1, R5)

## Global Constraints

- `contracts/src` is frozen. If a contract itself is wrong, report it in `docs/security/KNOWN-RISKS.md` and `docs/HUMAN.md`; do not change it.
- Test network or simulation only. Never the main network, never real funds. No broadcast to a public network.
- Never read, print, log or commit a secret. Do not open `.env`.
- Every number in a document comes from a command that was run. Never invent a result.
- Fail closed. A broken answer of a model never becomes a valid tool call.
- Do not weaken, skip or delete a failing test to get green.
- TypeScript strict, zod at every boundary, no `any`. Conventional commits. Decisions are added at the bottom of `docs/DECISIONS.md` (next free number D-061); an old one that no longer holds is struck with `~~...~~`, never deleted.
- Ponytail rule: the smallest complete change.

## Review Focus

- A provider that ignores the output limit only for some calls: the first call that breaks the limit is the last one. (Task 1)
- A provider that counts only the input or only the output tokens: the missing side is charged at its worst case. (Task 1)
- A model that refuses `max_tokens` and tools at the same time: both corrections work together, and a request is not repeated without end. (Task 1)
- An endpoint that answers `[]`, a number, a text or HTML with status 200: the same clear message as for `null`. (Task 1)
- Windows: the contract scripts find `forge` in `~/.foundry/bin` in Git Bash without extra steps. (Task 2)

---

### Task 1: The model client and the cost limit

**Files:**
- Modify: `apps/agent/src/llm/provider.ts`, `apps/agent/src/llm/client.ts` (type of `temperature` in the response), `apps/agent/src/live/run.ts`, and the callers the type check names
- Test: `apps/agent/test/openai-compat.test.ts`, `apps/agent/test/live-run.test.ts`

- [ ] **Step 1: Failing tests, model client**
  - An answer with status 200 and the body `null`, `[]`, `5`, `"text"` or without `choices`: `LlmTransportError` whose text says `the answer is not a chat completion`. Checked with a zod schema in place of the cast.
  - Mode without tools: `{"toolCalls":[{"name":"execute_plan_action","arguments":"{\"planId\": \"x\", "}]}` keeps the broken text as `arguments`, so the tool boundary refuses it; a text that is valid JSON becomes the object; a missing `arguments` is `{}`; a number or a list stays what it is.
  - An answer 400 that names `max_completion_tokens`: the same request is sent again with `max_completion_tokens` in place of `max_tokens`. An answer 400 that names `temperature`: again without `temperature`. Both together work, with tools still in the request. At most one correction of each kind for one call; later calls to the same model use the corrected form at once. The answer then reports `temperature: null`, because it was not set. Any other 400 behaves as today.
- [ ] **Step 2: Failing tests, cost limit**
  - Before the first real call, `recordLiveRun` sends one test question: `Count from 1 to 200, separated by commas.` with a limit of 16 output tokens and no tools. If the answer reports more than 16 output tokens, or its text is longer than 160 characters, the run stops with `the provider ignores the output limit, so the cost limit of $1 cannot be kept`, and no other call is made. The test call is in the record with its cost, marked `"purpose": "output-limit-check"`. If the test call fails, the run stops with its message.
  - A later call that reports more output tokens than it was allowed: its cost counts, and the run stops with the same message.
  - Token counts of which one side is 0 or missing: that side is charged at its worst case.
  - The old tests of the cost limit still pass; where they count calls, they count the test call too. Write the changed numbers in the report.
- [ ] **Step 3:** `cd apps/web; npx vitest run --config ../../vitest.config.ts openai-compat live-run` → FAIL for the stated reasons
- [ ] **Step 4: Implement**, then the focused tests, `pnpm -r --if-present typecheck` and `pnpm -r --if-present test` → PASS
- [ ] **Step 5:** `docs/security/KNOWN-RISKS.md` R27: what is still not covered (a provider that hides the real count, and wrong prices), and the test. Decision D-061 for the test question, D-062 for the corrected settings.
- [ ] **Step 6:** Commit `fix: keep the cost limit when a provider ignores max_tokens`

### Task 2: The contract tests

**Files:**
- Modify: only `contracts/test/`, `scripts/`, `package.json` or documents, and only for what fails
- Create: `docs/evidence/verify-all-contracts-2026-12-24.txt` (the real output)

- [ ] **Step 1:** `cd contracts && forge build && forge test`. Save the output. Compare the number of tests with the 149 in `STATUS.md` and with the source, and explain the difference.
- [ ] **Step 2:** For each failure: find the cause with `superpowers:systematic-debugging`. Fix tests or tooling. A real fault in a contract is reported, not fixed.
- [ ] **Step 3:** `bash scripts/e2e-anvil.sh` on a local test chain → the rescue completes. It writes files into `evidence/` and `deployments/`: keep only what the documents name.
- [ ] **Step 4:** `bash scripts/verify-all.sh` → `VERIFY-ALL: GREEN` without the word SKIPPED. Save the output as evidence.
- [ ] **Step 5: Documents.** `STATUS.md`, `docs/PROGRESS.md` (R1, and the four problems with their tests), `docs/HUMAN.md` in simple Indonesian, shortest task first, without the step about Foundry, `README.md` where it says that the contract tests were not run.
- [ ] **Step 6:** Commit `test: run every contract test on this computer`
