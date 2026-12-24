# Audit marginpilot

Date: 24 December 2026
Commit: `2aa1fff` (branch `final/public-demo`)

What this repo does: A person writes a rule in plain words, for example "max $260, keep $100 in reserve". The agent turns it into a signed permission (a "mandate") and repays loans in a simulated lending market. A smart contract (a program on a blockchain) checks every step.

Load assumed: the public demo runs as a simulation on one 512 MB server with up to 500 visitors. The real-chain mode runs on a test network with one shared market.

"Tested" below means that a small script outside the repo showed the problem. "Read" means that the code shows it, but nobody ran it.

## Must fix

1. **The address of the chain provider, with its key, can appear on the public page** (`apps/agent/src/orchestrator.ts:L144`, used at L242, L432-433, L694-695, L739-740, L956-962; `apps/agent/src/server.ts:L153`)
   - **What this is:** When a call to the chain fails, the agent writes the error text to the audit log. Every visitor can read that log at `/api/audit` and in the live stream.
   - **Problem:** The chain library puts the full `RPC_URL` in its error text, and many providers put the secret key in that address. Tested with a made-up key and a closed port: `/api/audit` showed the key.
   - **Fix:** In `errorMessage`, use the library's `shortMessage` when it exists, and replace the RPC address in the text. Do the same for the start error in `server.ts`. Add one test with a made-up key.
   - **If we skip it:** One short provider failure in real-chain mode can publish the key.
   - **Status:** fixed (06f49a8)

2. **Some "do not" sentences are ignored or turned into a permission** (`apps/agent/src/mandate/compile.ts:L213-252`)
   - **What this is:** This code reads the owner's words and decides what the agent may do: borrow, swap (exchange one coin for another), and which coins are locked.
   - **Problem:** Tested: "You can't borrow", "Borrowing is not allowed" and "Don’t borrow more" (curly apostrophe) give `allowBorrow = true`. "You can't swap" allows swaps. "Do not touch my ETH" does not lock ETH. "Repay only" still allows adding collateral (the deposit behind a loan). No question is asked, and the safe answer of the model is ignored.
   - **Fix:** Turn curly apostrophes into straight ones. Accept `do not`, `can't`, `cannot` and `not allowed` before or after the word. Accept "repay only". If the text and the model disagree, use the stricter answer or ask. Add these sentences as tests.
   - **If we skip it:** An owner can sign a permission that is wider than their words. The page shows the draft before signing, and the server key refuses borrow and swap on a real chain, but the owner's own wallet does not have that limit.
   - **Status:** fixed in five rounds (33d334d, 4294474, 8deaadd, 413d4b5, 4d47f3a). After the fourth fix an old "yes" could still beat a repeated "Do not borrow.", and words behind an answer were lost, because answers were lines in the text. The third fix let an old answer beat newer text. The review found that the first fix, a list of words, still gave borrow and swap permissions with conditions or a later "no". Now only a fully understood clause gives a permission.

3. **A payment that really happened can be missing from the report** (`apps/agent/src/orchestrator.ts:L817-835`, `L916-932`)
   - **What this is:** After a transaction is confirmed, the agent reads the new state and then writes the payment to its list.
   - **Problem:** If that read fails, the payment is never written. Tested: $86.57 was spent, but the report said "spent $0.00, 0 mined" and showed no transaction hash (the public ID of a payment). It is not sent twice, because the contract counts actions.
   - **Fix:** Catch the read error in `onMined`. Write the list entry with the transaction hash and "spend not known", then stop the run and ask the owner.
   - **If we skip it:** The owner reads that nothing was paid, although money moved.
   - **Status:** fixed in two rounds (bb1308d, 68103f2). The first fix missed a submit that fails after the chain has the transaction.

4. **A mandate transaction with unknown status looks like a normal server error** (`apps/agent/src/runtime.ts:L408-415`, `apps/agent/src/api/server.ts:L281-325`)
   - **What this is:** The server sends the signed mandate to the chain. If no answer comes in time, it raises `MandateTxUnknownError`.
   - **Problem:** The API does not know this error. Tested: the answer is `500 InternalError` without the hash, and the page has a text that says "retry shortly". If the first transaction is confirmed later, the retry makes a second mandate with a new, full budget.
   - **Fix:** Map the error to `502 ChainTransactionFailed` with `txHash`. The page already has a text for that code. Add one API test.
   - **If we skip it:** The owner sends again without knowing the status, and the agent can get the budget twice.
   - **Status:** fixed in two rounds (6f2d831, 8ee39cb). The first fix could call an old mandate active after it was revoked or replaced.

5. **The kill switch locks itself when it fails** (`apps/agent/src/api/server.ts:L461-473`, same order for reset at `L554-566`)
   - **What this is:** The kill switch stops the vault (the contract that holds the money). A waiting time stops people from pressing it too often.
   - **Problem:** The waiting time starts before the pause is sent. Tested with a 60 second waiting time: the first try failed with 500, and the second try got `429 PauseCooldown`.
   - **Fix:** Start the waiting time only after `runtime.pause()` worked. Use a simple "in progress" flag against two presses at once. Do the same for reset.
   - **If we skip it:** In an emergency, one network error blocks the stop button for the whole waiting time.
   - **Status:** fixed in four rounds (6f2d831, d6ebd92, b3a10f8, 9d74442). After the third fix a run could still start in that time. After the second fix a late unpause could still open the vault. After the first fix a reset could still open the vault after a press on the kill switch.

6. **A run that nobody approves blocks all other runs without end** (`apps/agent/src/api/server.ts:L375-405`, `L449-459`)
   - **What this is:** `POST /api/run` with `autoExecute: false` creates a run that waits for an approval.
   - **Problem:** The waiting run counts as active and has no time limit. Tested: the next run gets `409 RunAlreadyActive`. On a real chain all people share one list, so one request blocks runs and resets for everybody until a restart or an approval.
   - **Fix:** Give a waiting run an end time, for example 5 minutes, and then mark it as aborted. Add one test.
   - **If we skip it:** One visitor can stop the shared demo with one request.
   - **Status:** fixed (6f2d831)

7. **The price test accepts zero and endless numbers** (`apps/agent/src/api/server.ts:L54-64`)
   - **What this is:** `/api/demo/shock` lets a visitor change a price in the test market.
   - **Problem:** The price has no lower or upper limit. Read: on a real chain, a very large mUSDC price makes `liquidReserveUsd8` in the vault fail. Then `getVault` fails, and state, kill switch and reset all need it. A price of 0 makes `healthFactor` divide by zero. The simulation refuses 0, but the contract does not.
   - **Fix:** Allow only a sensible range in `ShockBody`, for example from 1 cent to $1,000,000. Add one test for 0 and one for a very large number.
   - **If we skip it:** One request can break the shared test-network demo until somebody repairs the price by hand.
   - **Status:** fixed (6f2d831)

8. **The website accepts only a $260 budget, and its own second example fails** (`apps/agent/src/runtime.ts:L86-97`, `L235-237`; `apps/web/src/app.tsx:L12-15`)
   - **What this is:** The website does not ask a real model. It uses one fixed answer with $260, and the code compares this answer with the text.
   - **Problem:** Tested: the example "Scarce budget · $150 cap" gives questions about the budget. After the answer "$150" it asks the same questions again. The same happens with $200, so the person can never sign.
   - **Fix:** Build the fixed answer from the amounts that `extractTotalBudgetCandidates` finds when there is exactly one amount. Add one test for each example on the page.
   - **If we skip it:** A judge who presses the second example reaches a dead end.
   - **Status:** fixed in five rounds (33d334d, 4294474, 8deaadd, 413d4b5, 4d47f3a). After the fourth fix an old "$500" still beat a newer "Budget $0.". The third fix let an old budget answer beat a newer budget. The second fix asked only about clauses with certain words. The first fix still took a debt or a time as the budget and dropped some limits without a word.

9. **The web server library has known security holes** (`apps/agent/package.json:L17`, `fastify` 5.6.1)
   - **What this is:** Fastify receives all requests from the internet.
   - **Problem:** Advisory [GHSA-5jx6-q7gq-p2vm](https://github.com/fastify/fastify/security/advisories/GHSA-5jx6-q7gq-p2vm) (high) covers 5.0.0 up to 5.12.8. A visitor sends a request body in tiny pieces and never finishes it, and the server keeps all pieces in memory. This server sets no `requestTimeout`, so the case applies. The 64 KB body limit makes it harder, but the machine has only 512 MB.
   - **Fix:** Update to 5.12.9 or newer and set `requestTimeout`, for example 30 seconds. Then run the API tests.
   - **If we skip it:** Somebody can stop the public demo with many slow requests.
   - **Status:** fixed (51e94cc). Fastify is 5.12.10.

10. **The basic deploy script does not refuse a main network** (`scripts/deploy.sh:L40-78`, `contracts/script/Deploy.s.sol:L50-57`)
    - **What this is:** `deploy.sh` puts the contracts on a chain. `deploy-testnet.sh` has a list of main networks that it refuses.
    - **Problem:** Read: `deploy.sh` has no such list, and `Deploy.s.sol` does not check either. With a main network in `RPC_URL` and `OWNER_ACCOUNT` and `EXECUTOR_ACCOUNT` set, it sends real transactions. Risk R17 says only that a new or unknown chain ID can slip through. Here chain 1 slips through too.
    - **Fix:** Add a check at the start of `run()` in `Deploy.s.sol` that allows only the known test and local chain IDs. This folder is not frozen, and one check covers both scripts.
    - **If we skip it:** One wrong setting can spend real money, against the rule "test network only".
    - **Status:** fixed (6696d65)

11. **Reset can run at the same time as a new run or a new mandate** (`apps/agent/src/api/server.ts:L370-405`, `L548-568`; `apps/agent/src/chain/viem-port.ts:L633-678`)
    - **What this is:** On a real chain, reset sends several transactions one after another to repair the shared market.
    - **Problem:** Read: reset checks for active runs only once, at its start. `/api/run` does not know that a reset is in progress. A run can repay a loan, and then the reset writes the old debt back, so the money is spent for nothing. Reset, price change and mandate also use the same owner wallet and can take the same transaction number.
    - **Fix:** Use one "busy" flag for run start, reset, price change and mandate on the shared chain. Answer 409 while it is set. Add one test with a slow reset.
    - **If we skip it:** Two people on the shared demo can get a wrong market or a failed transaction.
    - **Status:** fixed in two rounds (6f2d831, d6ebd92). The first fix still let a mandate in during a run.

## Should fix

12. **The planner does not know the limit for one action** (`packages/core/src/optimizer.ts:L305`, `L335-366`; the check is in `packages/core/src/policy.ts:L183`)
    - **What this is:** A mandate has a total limit and a limit for one action (`maxPerActionUsd`). The planner chooses the repayments.
    - **Problem:** The planner looks only at the total. Tested with $50 for each action: it planned larger payments, all 4 tries were refused, and no loan was saved. With $100, one loan was saved, then 4 tries were refused. The limit itself holds.
    - **Fix:** Leave out repayments above `maxPerActionUsd` in the planner and give the reason in "Not done & why". Add one test.
    - **If we skip it:** A careful owner gets a stopped run without a clear reason.
    - **Status:** fixed (6cce84d)

13. **Limits for each address do not work well with IPv6, and the list only grows** (`apps/agent/src/api/server.ts:L87-111`, `L225-229`)
    - **What this is:** The server counts requests for each internet address.
    - **Problem:** Read: with IPv6 (the newer, longer addresses), one home connection usually has a huge number of addresses. Each new address gets a new, full limit, so the limit of 100 new visitors does not hold. No entry is ever deleted. Risk R26 speaks only of "somebody with many addresses".
    - **Fix:** For IPv6, use only the first 64 bits as the key. Delete entries that are full again when the list gets large. Add one test.
    - **If we skip it:** One person can push out other visitors and slowly fill the memory.
    - **Status:** fixed (cb3cf7b)

14. **The browser-wallet path still needs the owner's key on the server** (`apps/agent/src/chain/viem-port.ts:L271-274`, `L685-694`)
    - **What this is:** The owner signs in their own wallet, and the server only sends the signed mandate to the chain. The contract lets any sender do this.
    - **Problem:** Read: `setMandateWithSig` sends with the owner's wallet on the server. Without that key it stops with `OwnerSignerNotConfigured`. The page says "the server only relays the signature".
    - **Fix:** Send with the executor wallet when no owner key is set. Add one test without an owner key.
    - **If we skip it:** The safer way, with no owner key on the server, does not work.
    - **Status:** fixed (4da8142)

15. **The contracts cannot be built from the submission zip** (`scripts/package-submission.sh`)
    - **What this is:** The script makes the zip for the judges with `git archive`.
    - **Problem:** The two contract libraries are git submodules (links to other repos), and `git archive` leaves them out. Checked: the archive has 0 Solidity files under `contracts/lib`. `forge build` needs them, and `git submodule update` does not work without the git folder.
    - **Fix:** Copy the tracked files of both libraries into the zip. Or write the two `git clone` commands with the exact commits in the README.
    - **If we skip it:** A judge who uses the zip cannot run the contract tests.
    - **Status:** fixed (4a31998). The README has the two `git clone` commands; with the libraries inside, the secret scan refuses the zip.

16. **Report only: a signed but unused mandate still works after "revoke"** (`contracts/src/MandateVault.sol:L181-198`)
    - **What this is:** `revokeMandate` removes the active mandate. The contracts are frozen, so this is only a report.
    - **Problem:** Read: revoke does not change `nextMandateId`. If the owner signed the next mandate but did not send it, anybody who has the signature can still send it until its deadline. The server sets that deadline to 1 hour.
    - **Fix:** No contract change. Write in KNOWN-RISKS.md: after a revoke, also pause the vault until old signatures have ended.
    - **If we skip it:** An owner believes that everything is stopped, but the agent can get a new budget for up to 1 hour.
    - **Status:** left: the contract is frozen. Written down as R28 in KNOWN-RISKS.md and as steps in HUMAN.md (4a31998)

17. **The build and test tools have known holes** (`apps/web/package.json:L13`, `package.json:L15`)
    - **What this is:** Vite 7.3.7 builds the page, and Vitest 3.2.4 runs the tests. Both run only on a developer's computer.
    - **Problem:** [GHSA-p4f5-76q4-ffq7](https://github.com/vitejs/vite/security/advisories/GHSA-p4f5-76q4-ffq7) (critical) is fixed in Vite 7.3.8, and [GHSA-5xrq-8626-4rwp](https://github.com/vitest-dev/vitest/security/advisories/GHSA-5xrq-8626-4rwp) (critical) in Vitest 3.2.5. Both need a tool server that is open to the network. This repo uses `127.0.0.1`, so today it is not open.
    - **Fix:** Update to Vite 7.3.8 and Vitest 3.2.5.
    - **If we skip it:** A developer who starts the page with `--host` lets others on the same network run code on that computer.
    - **Status:** fixed (51e94cc). Vitest is 3.2.6, because 3.2.5 cannot be installed.

## Nice to have

18. **The setting "runs per hour" does not do what its name says** (`apps/agent/src/config.ts:L229-230`)
    - **What this is:** `DEMO_MAX_RUNS_PER_HOUR=20` sets the run limit on a real chain.
    - **Problem:** Read: a person gets 20 runs once, and after that only 1 new run each hour.
    - **Fix:** Use `limit / 3600` as the refill speed. Or change the name, if the slow refill is wanted.
    - **If we skip it:** The limit is stricter than the owner thinks. No money is at risk.
    - **Status:** fixed (cb3cf7b)

19. **Some code is never used** (`apps/agent/src/orchestrator.ts:L219-230`; `packages/core/src/mock-chain-port.ts:L327`; `packages/core/src/health.ts:L26`; `apps/agent/src/api/server.ts:L578`; `apps/web/src/format.ts:L36`; `.env.example:L46`)
    - **What this is:** `RescueOrchestrator.kill()`, `getOwner`, `isLiquidatable`, the type `ApiServer`, `priceUsd8()` in the web format file, and the setting `AUDIT_LOG_PATH`.
    - **Problem:** A search of the whole repo finds no caller, also not in the tests. A person who sets `AUDIT_LOG_PATH` expects a log file and gets none.
    - **Fix:** Delete them. The real kill switch is `/api/vault/pause` and stays.
    - **If we skip it:** Readers think that `kill()` is the kill switch.
    - **Status:** fixed (af18947)

Smaller findings left out: 2 (many chain reads for each `/api/state` call; reset on a real chain keeps old test notes).

## For the owner

These parts could go. This is your decision, not a finding.

- The approval path (`autoExecute: false` and `/api/run/:id/approve`). The page never uses it. Without it, finding 6 is gone too.
- The step rules `transitionAction` and `transitionRun` in `packages/core/src/state-machines.ts`. Only their own tests use them. The agent sets its state directly.
- `LiveLlmClient` and `createLlmClientFromEnv` in `apps/agent/src/llm/provider.ts`. Only tests use them.

Verdict: The money limits in the contract hold in what was checked, and no action is sent twice. Fix 1 to 4 first, then 5 to 11 before more people use the demo.

Lean: -25 lines, -0 dependencies possible.

Not checked:

- No whole test suite, no `forge` test, no anvil and no test network. Findings marked "Read" were not run.
- Contract tests were only searched, not read. The same is true for most TypeScript tests.
- Not read: `eval/worked_example.py`, the end of the part 2 runner in `eval`, `styles.css`, the browser scripts in Python, `.claude/skills`, `opencode.json` and most documents. STATUS.md, README.md and PROGRESS.md were read only in part.
- Security advisories: official GitHub pages for Fastify, `ws`, Vite, Vitest and OpenZeppelin were opened, but not every page of each list. `ws` 8.18.3 has open advisories, but the code uses no web sockets. React, viem, zod, tsx, esbuild and the other indirect packages were not compared.
- The live website, the settings at Fly.io and the `.env` file were not opened.
