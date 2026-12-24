# Check results

| File | What it shows |
|---|---|
| `verify-all-2026-12-24.txt` | `scripts/verify-all.sh` in a fresh clone at commit `64bf8e6`: green for everything except the contract tests, which did not run |
| `verify-all-final-2026-12-24.txt` | The same script in a fresh clone of the finished work: 270 TypeScript tests, contract tests skipped |
| `verify-all-contracts-2026-12-24.txt` | The same script with Foundry 1.11.0, in the working copy: 149 contract tests and 298 TypeScript tests, nothing left out |
| `verify-all-fresh-clone-2026-12-25.txt` | The newest run, in a fresh clone with submodules on Linux at `85c2bef`: 150 contract tests and 646 TypeScript tests, nothing left out. The home folder in the paths is replaced by `~` |
| `verify-all-fourth-review-2026-12-25.txt` | The run after the fourth review of the audit fixes, in the working copy: 150 contract tests and 646 TypeScript tests, nothing left out |
| `verify-all-third-review-2026-12-25.txt` | After the third review: 150 contract tests and 630 TypeScript tests |
| `verify-all-second-review-2026-12-25.txt` | The run after the second review of the audit fixes, in the working copy: 150 contract tests and 593 TypeScript tests, nothing left out |
| `verify-all-review-round-2026-12-25.txt` | The run after the first review of the audit fixes, in the working copy: 150 contract tests and 533 TypeScript tests, nothing left out |
| `verify-all-audit-fixes-2026-12-24.txt` | The run after the first round of audit fixes, in the working copy: 150 contract tests and 403 TypeScript tests, nothing left out |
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
| contracts (Forge) | 149 | ~~**not run**: Foundry is not on this computer. The source holds 151 test functions, two more than the claim. The reason is not known until Forge runs~~ 149 passed later the same day. The source has 148 `test` and 3 `invariant` functions; Forge counts the invariants as one |

~~So 226 of the 375 are confirmed. The new CI workflow installs Foundry and runs the rest.~~ This table is the first run; the newest one is `verify-all-fresh-clone-2026-12-25.txt`. The CI workflow has not run yet.
