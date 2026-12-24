#!/usr/bin/env bash
# Everything that must be green before a PR/merge. Skips layers that do not exist yet (and says so).
set -u
cd "$(dirname "$0")/.."
fail=0
step() { printf '\n== %s ==\n' "$1"; }
run()  { "$@" || { echo "FAILED: $*"; fail=1; }; }

# Forge lives in ~/.foundry/bin on this machine; put it on PATH automatically so the
# contract suite runs without the caller exporting PATH first.
if ! command -v forge >/dev/null 2>&1 && [ -x "$HOME/.foundry/bin/forge" ]; then
  PATH="$HOME/.foundry/bin:$PATH"
  export PATH
fi

# On Windows "python3" can be a stub that only opens the Store, so try it before trusting it.
PY=python3; "$PY" -c '' >/dev/null 2>&1 || PY=python
skipped=""

step "secrets";  run bash scripts/check-secrets.sh
step "script syntax"; for s in scripts/*.sh; do run bash -n "$s"; done
step "opencode.json valid"; run "$PY" -I -m json.tool opencode.json >/dev/null
step "worked example (reference numbers)"; run "$PY" -I eval/worked_example.py >/dev/null

step "contracts"
if [ -f contracts/foundry.toml ] && command -v forge >/dev/null 2>&1; then
  pushd contracts >/dev/null
  run forge build
  run forge test
  popd >/dev/null
elif [ -n "${CI:-}" ]; then echo "FAILED: CI must run the contract tests, but forge is missing"; fail=1
else echo "skipped (forge missing)"; skipped=" (contract tests SKIPPED: forge missing)"; fi

step "typescript"
if [ -f package.json ] && command -v pnpm >/dev/null 2>&1; then
  run pnpm -r --if-present typecheck
  run pnpm -r --if-present test
else echo "skipped (no package.json yet)"; fi

step "docs link check (relative .md links)"
"$PY" -I - <<'PY' || fail=1
import re, pathlib, sys
root = pathlib.Path('.')
bad = 0
for p in root.rglob('*.md'):
    if any(x in p.parts for x in ('node_modules', '.git', 'out', 'lib')): continue
    for m in re.finditer(r'\]\(([^)#\s]+\.md)(#[^)]*)?\)', p.read_text(encoding='utf-8')):
        link = m.group(1)
        if '://' in link: continue
        t = (p.parent / link).resolve()
        if not t.exists():
            print(f'broken link in {p}: {link}'); bad = 1
sys.exit(bad)
PY

echo
[ "$fail" -eq 0 ] && echo "VERIFY-ALL: GREEN$skipped" || { echo "VERIFY-ALL: RED"; exit 1; }
