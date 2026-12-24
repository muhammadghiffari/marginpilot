# What only the owner can do

## 1. Run the contract tests
Foundry is not installed on the computer that did this work, so the 149 contract tests claimed in `STATUS.md` were not run again.
1. Install Foundry (https://getfoundry.sh).
2. `git submodule update --init --recursive`
3. `bash scripts/verify-all.sh` must end with `VERIFY-ALL: GREEN` and no word about skipped tests.
The pull request check does the same on GitHub.

## 2. Push and open the pull request
1. The push address in this clone is switched off on purpose. Set it back: `git remote set-url --push origin https://github.com/muhammadghiffari/marginpilot.git`
2. The new file `.github/workflows/verify.yml` needs a GitHub login with the `workflow` permission: `gh auth refresh -s workflow`
3. `git push -u origin final/public-demo`, then open a pull request. The `verify` check must be green before you merge.

## 3. Record one run with a real model (PRD R5)
1. Make a key at your model provider, and set a spending limit there too.
2. Copy `.env.example` to `.env` and fill in `LLM_PROVIDER`, `LLM_MODEL`, `LLM_BASE_URL` (OpenAI-compatible, ending in `/v1` or similar), `LLM_API_KEY`, and the two prices `LLM_INPUT_USD_PER_MTOK` and `LLM_OUTPUT_USD_PER_MTOK` from the provider's price page. The cost cap of 1 US dollar is only right if these prices are right.
3. `pnpm --filter @marginpilot/agent live-run`
4. `pnpm --filter @marginpilot/agent live-run --attack` (the same run with a hidden instruction in the market data)
   Choose a model that accepts `max_tokens` and `temperature: 0`. Some reasoning models of OpenAI refuse these; the run then stops with a message and does nothing.
5. The record is saved in `evidence/live-runs/`. Read it, run `bash scripts/check-secrets.sh`, then commit it. A run where the vault stopped a bad proposal is a good result too.

## 4. Put the demo online
The plan and D-046 say Fly.io. It costs money each month for one always-on machine: look at the price before you start, and set a spending alert.
1. Try the container first: `docker build -t marginpilot .` and `docker run --rm -p 8080:8080 marginpilot`, then open http://localhost:8080. This was never done here, because Docker is not running on this computer.
2. Make a Fly.io account and install `flyctl`, then `fly auth login`.
3. Choose a free name and write it in `fly.toml` (`app = ...`). Then `fly apps create <name>`.
4. `fly deploy --ha=false`. The option matters: with two machines, visitors would jump between two memories.
5. Set **no** secrets. The demo needs no key, and must not have one.
6. Open the address in a private window and try: run a rescue, the three attacks, sign a mandate, reset.
7. Put the address in the first lines of `README.md`.

For another host: any place that runs one container on port 8080 works. Leave `TRUST_PROXY` off there, because it trusts a header that only Fly.io sets. All visitors then count as one address: together at most 200 runs at once and then 10 a minute, 50 open pages with live updates, and 100 new visitors at once and then 6 a minute.

## 5. Confirm the names in the README
"Team and roles" says that Dev A is Muhammad Ghiffari and Dev B is Radith. That was concluded from how the tasks were split, because all commits have one name. Ask Radith if it is right and if the name may be there.
