# Check results

| File | What it shows |
|---|---|
| `verify-all-2026-12-24.txt` | `scripts/verify-all.sh` in a fresh clone at commit `64bf8e6`: green for everything except the contract tests, which did not run |

`STATUS.md` says 375 tests. What this run shows:

| Suite | Claimed | Result here |
|---|---|---|
| core | 91 | 91 passed |
| agent | 117 | 117 passed |
| web | 10 | 10 passed |
| eval | 8 | 8 passed |
| contracts (Forge) | 149 | **not run**: Foundry is not on this computer. The source holds 151 test functions, two more than the claim. The reason is not known until Forge runs |

So 226 of the 375 are confirmed. The new CI workflow installs Foundry and runs the rest.
