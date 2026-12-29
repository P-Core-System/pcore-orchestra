#!/usr/bin/env bash
# Verification test for scripts/setup-repo-scoping.sh (Track C).
#
# Runs setup-repo-scoping.sh in a throwaway directory and asserts:
#   - output echoes the COMMON_PATTERNS surface (node_modules, vendor, etc.)
#   - .ignore and .cursorignore are written
#   - re-run is idempotent (skips when both exist)
set -uo pipefail

GREEN='\033[0;32m'; RED='\033[0;31m'; NC='\033[0m'
PASS=0; FAIL=0
ok()  { echo "${GREEN}PASS${NC}: $1"; PASS=$((PASS+1)); }
bad() { echo "${RED}FAIL${NC}: $1"; FAIL=$((FAIL+1)); }

command -v bash >/dev/null 2>&1 || { echo "SKIP: bash not available"; exit 0; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SCOPING="$ROOT/scripts/setup-repo-scoping.sh"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "=== setup-repo-scoping.sh verification test ==="

# --- single-repo mode: writes .ignore + .cursorignore, echoes COMMON_PATTERNS ---
out="$(bash "$SCOPING" "$WORK" 2>&1)"
rc=$?
[[ $rc -eq 0 ]] && ok "setup-repo-scoping.sh exits 0" || bad "setup-repo-scoping.sh exited $rc"

echo "$out" | grep -q "Type:   single-repo" \
  && ok "output reports single-repo type" || bad "output missing type: $out"

# COMMON_PATTERNS are written into the .ignore / .cursorignore files.
grep -q "node_modules/" "$WORK/.ignore" \
  && ok ".ignore contains node_modules/ (COMMON_PATTERNS)" || bad ".ignore missing node_modules/"
grep -q "vendor/" "$WORK/.ignore" \
  && ok ".ignore contains vendor/ (COMMON_PATTERNS)" || bad ".ignore missing vendor/"
grep -q ".git/" "$WORK/.ignore" \
  && ok ".ignore contains .git/ (COMMON_PATTERNS)" || bad ".ignore missing .git/"
grep -q "node_modules/" "$WORK/.cursorignore" \
  && ok ".cursorignore contains node_modules/ (COMMON_PATTERNS)" || bad ".cursorignore missing node_modules/"
grep -q "vendor/" "$WORK/.cursorignore" \
  && ok ".cursorignore contains vendor/ (COMMON_PATTERNS)" || bad ".cursorignore missing vendor/"

# --- idempotency: re-run skips when both exist ---
out2="$(bash "$SCOPING" "$WORK" 2>&1)"
echo "$out2" | grep -q "skip (both exist already)" \
  && ok "re-run is idempotent (skips when both exist)" \
  || bad "re-run did not skip: $out2"

# --- monorepo flag writes per-subproject ignores ---
mono="$WORK/mono"
mkdir -p "$mono/sub1" "$mono/sub2"
touch "$mono/sub1/package.json" "$mono/sub2/package.json"
out3="$(bash "$SCOPING" --monorepo "$mono" 2>&1)"
echo "$out3" | grep -q "Type:   monorepo" \
  && ok "monorepo mode detected" || bad "monorepo mode not detected: $out3"
[[ -f "$mono/.ignore" && -f "$mono/.cursorignore" ]] \
  && ok "monorepo root ignores written" || bad "monorepo root ignores missing"
[[ -f "$mono/sub1/.ignore" && -f "$mono/sub1/.cursorignore" ]] \
  && ok "monorepo subproject ignores written" || bad "monorepo subproject ignores missing"

echo ""
echo "setup-repo-scoping test: ${GREEN}$PASS passed${NC}, ${RED}$FAIL failed${NC}"
[[ "$FAIL" -eq 0 ]] || exit 1
