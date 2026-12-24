# Check results

| File | What it shows |
|---|---|
| `verify-all-2026-12-24.txt` | `scripts/verify-all.sh` in a fresh clone at commit `64bf8e6`: green for everything except the contract tests, which did not run |
| `verify-all-final-2026-12-24.txt` | The same script in a fresh clone of the finished work: 270 TypeScript tests, contract tests skipped |
| `sepolia-receipts-2026-12-24.txt` | The two rescue transactions, read again from public nodes |
| `eval-part1-repeat-2026-12-24.md` | The evaluation, repeated: the same numbers as on 2026-10-20 |
| `attacks-1440.png` | The third attack in the simulated demo |

`STATUS.md` said 375 tests. What this run shows:

| Suite | Claimed | Result here |
|---|---|---|
| core | 91 | 91 passed |
| agent | 117 | 117 passed |
| web | 10 | 10 passed |
| eval | 8 | 8 passed |
| contracts (Forge) | 149 | **not run**: Foundry is not on this computer. The source holds 151 test functions, two more than the claim. The reason is not known until Forge runs |

So 226 of the 375 are confirmed. The new CI workflow installs Foundry and runs the rest.
