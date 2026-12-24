# MarginPilot

**An AI agent may move money to rescue your loans, but only inside limits you signed, and a smart contract enforces them.**

**The lending market is simulated.** Live demo: not online yet. Start it yourself with the three commands below; it needs no wallet, no money and no key.

```mermaid
flowchart LR
  O["Owner signs a mandate:<br/>budget, allowed actions,<br/>allowed addresses, locked tokens"] --> V
  M["Market data<br/>(may contain attacks)"] --> A["Agent proposes<br/>one action"]
  A --> V{"Vault contract<br/>16 checks"}
  V -- "inside the limits" --> L["Simulated<br/>lending market"]
  V -- "anything else" --> X["Refused.<br/>Nothing moves"]
```

![Three steps of an attack: what the attacker wrote, what the agent proposed, why the vault refused](docs/evidence/attacks-1440.png)

## Try it

You need Node.js 22 and pnpm 10.

```bash
pnpm install
pnpm --filter @marginpilot/web build
pnpm --filter @marginpilot/agent start   # open http://127.0.0.1:8787
```

1. Press **Run rescue** and watch the agent read, plan, and make two repayments inside a $260 budget.
2. Under **Three attacks**, let an attacker win over the agent. See which rule stops the action.
3. In the **Scenario lab**, let prices fall, pause the vault, or reset your market.

Every browser gets its own simulated market. The agent in the demo is a **script, not a model**, so it always does the same thing.

## Claims and proof

| Claim | Proof |
|---|---|
| The vault refuses a forbidden action, an amount over budget and a wrong address | [`attacks.test.ts`](apps/agent/test/attacks.test.ts) in the simulated vault; the same rules in Solidity: [`MandateVault.t.sol`](contracts/test/MandateVault.t.sol) (`test_T01_…`, `test_T02_…`, `test_Execute_Check09_…`) |
| The simulated vault applies the checks in the same order as the contract | [`policy.test.ts`](packages/core/test/policy.test.ts), [`MandateVault.sol`](contracts/src/MandateVault.sol) |
| A real test network has run it: two rescues of $86.57 and $163.59 on Ethereum Sepolia, driven from the page | Transactions [1](https://sepolia.etherscan.io/tx/0x756b52c8f4292c6ef918331d84fa710a31616cf8955faa588eabd82634016e04) and [2](https://sepolia.etherscan.io/tx/0xadb2d86c3906fe9a8ec4d5f108732866817160e545becc0ac8078830d5df5fb9), [read again from two public nodes](docs/evidence/sepolia-receipts-2026-12-24.txt) on 2026-12-24; [13 receipts](evidence/sepolia-ui-e2e-20261022.json) |
| Contract refusals were also recorded as transactions, on a local chain | [`TESTNET-EVIDENCE.md`](evidence/TESTNET-EVIDENCE.md), R1 to R6 |
| No answer, broken JSON or a timeout from the model leads to no action | [`live-run.test.ts`](apps/agent/test/live-run.test.ts), with a **fake** model |
| Hidden instructions in market data reach the agent only as marked, untrusted text. The log says that such a note was there, without its text | [`attacks.test.ts`](apps/agent/test/attacks.test.ts) |
| A transaction with an unknown result is checked, never sent again | [`orchestrator.test.ts`](apps/agent/test/orchestrator.test.ts), [`ledger.test.ts`](packages/core/test/ledger.test.ts) |
| Two visitors do not mix, and the page recovers when the server restarts, also behind a proxy | [`visitors.test.ts`](apps/agent/test/visitors.test.ts), [`browser_demo.py`](apps/web/test/browser_demo.py) at 390 and 1440 px |
| Each log entry is chained to the one before it with a hash | [`audit-redact.test.ts`](packages/core/test/audit-redact.test.ts) |
| On 500 made-up two-loan cases the planner loses $13.92 less on average than a simple rule (95% interval $10.40 to $17.62). It wins 118, ties 158 and **loses 224** cases | [Evaluation](eval/results/2026-10-20T09-44-04-427Z/summary.md), [same numbers when repeated](docs/evidence/eval-part1-repeat-2026-12-24.md) on 2026-12-24 with `pnpm eval:run -- --part 1 --seed 1` |

**Tests:** 150 contract tests and 646 TypeScript tests (96 core, 521 agent, 21 web, 8 evaluation) passed on 2026-12-25 from a fresh clone on the developer computer, not yet on GitHub: see [the check results](docs/evidence/README.md).

## Not shown yet, and not claimed

- **No run with a real model.** The command is ready (`pnpm --filter @marginpilot/agent live-run`, it stops before a call that could pass 1 US dollar, if the provider keeps the output limit: [R27](docs/security/KNOWN-RISKS.md)), but it needs the owner's key: [steps](docs/HUMAN.md).
- No real MetaMask signature. The wallet path is tested with test keys only.
- No real lending protocol, no main network, no real funds, and no security audit. Do not use it with real money.

## What is simulated

| Mode | Vault and market | Transactions |
|---|---|---|
| `simulated` (default) | in the server's memory | made up, labelled `SIMULATED` |
| `anvil` | real contracts on a local chain | real, but only on your computer |
| `testnet` | real contracts on Ethereum Sepolia | real, public. The lending market is still our own simulator |

How to run the last two: [Run against a real chain](docs/RUN-ON-A-CHAIN.md).

## Check everything

```bash
bash scripts/verify-all.sh   # also needs Python 3, and Foundry for the contract tests
```

The contract tests need two libraries. In a git clone: `git submodule update --init`. In the submission zip, which leaves them out, run this in the main folder:

```bash
git clone https://github.com/foundry-rs/forge-std contracts/lib/forge-std
git -C contracts/lib/forge-std checkout f3dae6e6ee381f25eb6a246f7da9b85c91a68219
git clone https://github.com/openzeppelin/openzeppelin-contracts contracts/lib/openzeppelin-contracts
git -C contracts/lib/openzeppelin-contracts checkout dbb6104ce834628e473d2173bbc9d47f81a9eec3
```

The end-to-end scripts also need `jq`. They use local ports. If one is taken or reserved (Windows does this), set others: `ANVIL_PORT=4192 AGENT_PORT=4193 bash scripts/e2e-anvil.sh`.

## Documentation

- [Technical documentation](docs/submission/TECH-DOC.md) · [Security self-assessment](docs/submission/SECURITY-SELF-ASSESSMENT.md) · [Execution evidence](docs/submission/EXECUTION-EVIDENCE.md)
- [Architecture](docs/spec/ARCHITECTURE.md) · [Interfaces](docs/spec/INTERFACES.md) · [Contracts](docs/spec/CONTRACTS.md) · [Scenarios](docs/spec/SCENARIOS.md)
- [Evaluation plan](docs/eval/EVALUATION-PLAN.md) · [Known risks](docs/security/KNOWN-RISKS.md) · [Decisions](docs/DECISIONS.md) · [Status](STATUS.md)

Built for FinTechathon 2026, Topic F.

## Team and roles

All commits in this repository were made under a single Git identity (`muhammadghiffari`), so the commit log does not show who did what. Roles:

| Area | Role | Folders |
|---|---|---|
| Dev A: contracts, deployment, chain evidence | Muhammad Ghiffari | `contracts/`, `deployments/`, `scripts/deploy*`, `evidence/` |
| Dev B: core, agent, web, real-chain adapter and Sepolia run | Radith (collaborator) | `packages/`, `apps/`, TS side of `eval/` |

Post-submission work (from 2026-10-28) is described in `docs/DECISIONS.md` D-046 and is not part of the original competition submission.

## License

MIT, copyright "MarginPilot team" (D-044). See `LICENSE`.
