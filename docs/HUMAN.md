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
