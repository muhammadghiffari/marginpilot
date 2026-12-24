# MarginPilot: final PRD

**Goal:** a stranger opens a public link, watches an agent work inside a signed budget, sees three attacks refused by the contract, and can check the proof.

**Where it stands (28 October 2026):** 375 tests pass according to `STATUS.md`. Real transactions exist on the Sepolia test network. The language model client has only been tested with scripted answers (decision D-036). There is no public demo and no CI.

## Requirements
| ID | Requirement | Accepted when |
|---|---|---|
| R1 | Fresh clone passes all checks | `scripts/verify-all.sh` output saved, with the count |
| R2 | CI runs the same script on pull requests | Green on the final pull request |
| R3 | Demo needs no wallet, funds or key | Works in a private browser window, in simulation mode |
| R4 | Three attacks: hidden instruction in market data, amount over budget, wrong address | Each one shows the refusing rule and the contract error |
| R5 | One recorded run with a real model | Model name, prompts, tool calls, cost and result saved. A bad proposal that the vault stops still counts |
| R6 | Every claim in the README has proof | Link to a test, a transaction or a file |

## Not doing
Main network, real money, new contract features, a real lending protocol, a new Sepolia deployment unless the old one stops working.

## Done means
R1 to R4 and R6 pass. R5 passes once the owner has added a model key.
