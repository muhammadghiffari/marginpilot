# Run against a real chain

Moved here from the README on 2026-12-24. Test networks only. The lending market is a **simulator** on every chain.

## Local anvil: real EVM path (local anvil, no public funds)

`scripts/e2e-anvil.sh` starts a throwaway anvil chain (31338), deploys and seeds the simulator,
installs an owner-signed mandate, runs the rescue, and writes real local-anvil receipts to
`evidence/`. It uses only anvil's public test keys and does not touch a public network.

```bash
bash scripts/e2e-anvil.sh
```

For an interactive UI on anvil, deploy on 31337 (`bash scripts/dev-anvil.sh` in one terminal,
`bash scripts/deploy.sh` in another), copy `.env.example` to `.env`, set
`CHAIN_MODE=anvil CHAIN_ID=31337 RPC_URL=http://127.0.0.1:8545`, and run
`bash scripts/start-testnet.sh anvil`. The UI badge is `ANVIL`.

## Ethereum Sepolia (public testnet; simulated lending market)

The live vault is
[`0xd7FC116f1acaE8cE017114aD7E41F132a998743C`](https://sepolia.etherscan.io/address/0xd7FC116f1acaE8cE017114aD7E41F132a998743C)
on chain `11155111`. A **browser session against the served console** shocked the market, signed
mandate #13 and ran the rescue: run `run-mvihf91d-1` finished **`COMPLETED`** with two mined REPAY
transactions ([$86.57](https://sepolia.etherscan.io/tx/0x756b52c8f4292c6ef918331d84fa710a31616cf8955faa588eabd82634016e04),
[$163.59](https://sepolia.etherscan.io/tx/0xadb2d86c3906fe9a8ec4d5f108732866817160e545becc0ac8078830d5df5fb9))
and both health factors above 1.0 (`0.943 → 1.005`, `1.051 → 1.117`), spending `$250.16` of the
`$260` mandate. Evidence: [13 receipts re-read from a second public RPC](../evidence/sepolia-ui-e2e-20261022.json)
and the screenshots in `docs/submission/screenshots/`. These are real **Sepolia EVM transactions**
against self-deployed simulator contracts, **not real DeFi positions**.

In the console the chain badge links to the vault, a **Deployment** card links all seven contracts,
the owner-signed mandate transaction is linked, and every mined action links to Etherscan.

The **Scenario lab** (bottom right, `TESTNET CONTROLS`) has the market controls: `mWETH -20%` /
`mWSTETH -20%` shock a pool, and **Refresh oracle timestamps** re-stamps every price (including the
reserve token). The mandate only accepts prices younger than its freshness window (600 s in the
demo), so a run that halts with `StalePrice` just needs that button and a second run.

To use the existing deployment, supply public Sepolia overrides **after** sourcing your ignored
`.env` (which holds the testnet-only keys). `scripts/start-testnet.sh` supports `ENV_FILE` pointing
to an ignored shell file that sources `.env` and then sets `CHAIN_ID=11155111`, Sepolia `RPC_URL`,
`EXPLORER_BASE_URL=https://sepolia.etherscan.io`, the public `OWNER_ADDRESS`/`EXECUTOR_ADDRESS`,
and `PORT`. Keep `HOST=127.0.0.1`; set `ALLOW_DEMO_CONTROLS=true` only for a loopback demo because
the shock controls and server-key mandate confirmation are not authenticated in demo mode. Never
proxy that configuration to a public URL. Run
`ENV_FILE=<your-ignored-config> bash scripts/start-testnet.sh testnet`.
The oracle refresh CLI now selects a configured key matching the oracle's **on-chain admin**;
the executor cannot refresh this admin-controlled oracle.

`apps/web/test/browser_testnet.py` replays the whole browser flow against a running testnet agent
(shock → draft → sign → run → check the explorer links, 390 px layout, no page errors):

```bash
source ~/.local/opencode-venv/bin/activate
python3 apps/web/test/browser_testnet.py --base-url http://127.0.0.1:8790
```

**Deployment caveat:** Sepolia's observed gas schedule caused earlier `scripts/deploy-testnet.sh`
Forge broadcasts to fail; it now refuses Sepolia before any RPC/broadcast. The recorded deployment
used an encrypted keystore and explicit per-transaction
`cast send` gas limits; the vault was compiled with `via_ir = true`, `optimizer_runs = 1` to fit the
observed 16,777,216 gas ceiling. A reusable manual-deploy wrapper is pending. Do not claim that
`deploy-testnet.sh` reproduced this deployment. The agent validates chain id, contract code, and
owner/executor roles at startup. Details: [Execution Evidence](submission/EXECUTION-EVIDENCE.md).
