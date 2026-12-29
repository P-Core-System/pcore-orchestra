#!/usr/bin/env bash
# Verification test for install.sh --check (Track C).
#
# Asserts:
#   - install.sh --all --check exits 0 on a clean (not-yet-installed) temp HOME
#   - install.sh --<host> --check exits 1 when an installed target differs from bundle (drift)
set -uo pipefail

GREEN='\033[0;32m'; RED='\033[0;31m'; NC='\033[0m'
PASS=0; FAIL=0
ok()  { echo "${GREEN}PASS${NC}: $1"; PASS=$((PASS+1)); }
bad() { echo "${RED}FAIL${NC}: $1"; FAIL=$((FAIL+1)); }

command -v bash >/dev/null 2>&1 || { echo "SKIP: bash not available"; exit 0; }
command -v node >/dev/null 2>&1 || { echo "SKIP: node not available"; exit 0; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
INSTALL="$ROOT/install.sh"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
export HOME="$WORK/home"
mkdir -p "$HOME"

echo "=== install.sh --check verification test ==="

# --- Case A: clean home, all hosts --check exits 0 (nothing installed yet, all clean) ---
out="$(bash "$INSTALL" --all --check 2>&1)"; rc=$?
[[ $rc -eq 0 ]] && ok "install.sh --all --check: clean home exits 0" || bad "install.sh --all --check exited $rc: $out"
echo "$out" | grep -q "idempotent, no drift" \
  && ok "install.sh --all --check: reports idempotent" \
  || bad "install.sh --all --check: missing idempotent report: $out"

# --- Case B: drift on a pre-installed target -> exit 1 ---
# Pre-install a claude agent that differs from the bundle.
mkdir -p "$HOME/.claude/agents"
echo "different content from bundle" > "$HOME/.claude/agents/orchestra.md"
out2="$(bash "$INSTALL" --claude --check 2>&1)"; rc2=$?
[[ $rc2 -eq 1 ]] && ok "install.sh --claude --check: drift target exits 1" || bad "install.sh --claude --check exited $rc2 (expect 1): $out2"
echo "$out2" | grep -q "DRIFT" \
  && ok "install.sh --claude --check: reports DRIFT" \
  || bad "install.sh --claude --check: missing DRIFT report: $out2"

# --- Case C: --check implies dry-run (no mutation) on clean home ---
# Re-run: targets still not installed; tree of HOME unchanged except no new files.
before="$(find "$HOME" -type f | sort | tr '\n' ' ')"
bash "$INSTALL" --all --check >/dev/null 2>&1
after="$(find "$HOME" -type f | sort | tr '\n' ' ')"
[[ "$before" == "$after" ]] \
  && ok "install.sh --all --check: does not mutate HOME (dry-run)" \
  || bad "install.sh --all --check: mutated HOME"

echo ""
echo "install.sh --check test: ${GREEN}$PASS passed${NC}, ${RED}$FAIL failed${NC}"
[[ "$FAIL" -eq 0 ]] || exit 1
