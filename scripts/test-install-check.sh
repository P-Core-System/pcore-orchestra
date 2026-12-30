#!/usr/bin/env bash
# Hermetic contract tests for install.sh --check (Track C).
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
export QODER_CONFIG_DIR="$HOME/.qoder"
export KIRO_CONFIG_DIR="$HOME/.kiro"
export AGENTS_SKILLS="$HOME/.agents/skills"
mkdir -p "$HOME"

run_check() {
  local host="$1"
  if CHECK_OUT="$(bash "$INSTALL" "--$host" --check 2>&1)"; then
    CHECK_RC=0
  else
    CHECK_RC=$?
  fi
}

expect_check() {
  local host="$1" expected="$2" label="$3" path_text="${4:-}"
  run_check "$host"
  if [[ "$CHECK_RC" -eq "$expected" ]]; then
    ok "$label exits $expected"
  else
    bad "$label exited $CHECK_RC (expected $expected): $CHECK_OUT"
  fi
  if [[ -n "$path_text" ]]; then
    if grep -qF -- "$path_text" <<<"$CHECK_OUT"; then
      ok "$label reports $path_text"
    else
      bad "$label omitted $path_text: $CHECK_OUT"
    fi
  fi
}

snapshot_tree() {
  node - "$HOME" <<'NODE'
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const root = process.argv[2];
const hash = crypto.createHash("sha256");
function visit(dir, prefix = "") {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    hash.update(`${entry.isDirectory() ? "d" : entry.isSymbolicLink() ? "l" : "f"}:${rel}\0`);
    if (entry.isDirectory()) visit(full, rel);
    else if (entry.isSymbolicLink()) hash.update(fs.readlinkSync(full));
    else hash.update(fs.readFileSync(full));
  }
}
visit(root);
process.stdout.write(hash.digest("hex"));
NODE
}

echo "=== install.sh --check managed-output test ==="

# A clean, not-yet-installed selected host is a valid first-run state.
expect_check qoder 0 "clean uninstalled Qoder"
expect_check kiro 0 "clean uninstalled Kiro"

# Build real installed fixtures through the ordinary installer path.
if bash "$INSTALL" --qoder >"$WORK/install-qoder.log" 2>&1 \
    && bash "$INSTALL" --kiro >"$WORK/install-kiro.log" 2>&1; then
  ok "ordinary installers create hermetic Qoder and Kiro fixtures"
else
  bad "ordinary fixture install failed: $(cat "$WORK/install-qoder.log" "$WORK/install-kiro.log" 2>/dev/null)"
fi
expect_check qoder 0 "clean installed Qoder"
expect_check kiro 0 "clean installed Kiro"

# Unmanaged files and user-preserved Kiro agent fields are outside the contract.
echo "user note" > "$QODER_CONFIG_DIR/user-note.txt"
cat > "$KIRO_CONFIG_DIR/agents/user-custom.json" <<'JSON'
{"name":"user-custom","prompt":"unmanaged"}
JSON
node - "$KIRO_CONFIG_DIR/agents/orchestra.json" <<'NODE'
const fs = require("node:fs");
const file = process.argv[2];
const value = JSON.parse(fs.readFileSync(file, "utf8"));
value.userExtension = { keep: true };
fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
NODE
node - "$QODER_CONFIG_DIR/settings.json" "$KIRO_CONFIG_DIR/settings.json" <<'NODE'
const fs = require("node:fs");
for (const file of process.argv.slice(2)) {
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  value.userExtension = { keep: true };
  value.hooks ||= {};
  value.hooks.SessionStart ||= [];
  value.hooks.SessionStart.push({ hooks: [{ type: "command", command: "node /user/custom.js" }] });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}
NODE
expect_check qoder 0 "Qoder unmanaged root file"
expect_check kiro 0 "Kiro unmanaged agent and fields"

# Selected-host scope: drift on the other host must not affect the result.
cp "$KIRO_CONFIG_DIR/agents/orchestra-planner.json" "$WORK/kiro-planner.json"
echo "invalid" > "$KIRO_CONFIG_DIR/agents/orchestra-planner.json"
expect_check qoder 0 "unselected Kiro drift"
cp "$WORK/kiro-planner.json" "$KIRO_CONFIG_DIR/agents/orchestra-planner.json"

cp "$QODER_CONFIG_DIR/agents/orchestra-planner.md" "$WORK/qoder-planner.md"
echo "stale" >> "$QODER_CONFIG_DIR/agents/orchestra-planner.md"
expect_check kiro 0 "unselected Qoder drift"
cp "$WORK/qoder-planner.md" "$QODER_CONFIG_DIR/agents/orchestra-planner.md"

# Qoder's installer owns the full generated agent tree.
echo "stale" >> "$QODER_CONFIG_DIR/agents/orchestra-planner.md"
expect_check qoder 1 "stale Qoder managed file" "agents/orchestra-planner.md"
cp "$WORK/qoder-planner.md" "$QODER_CONFIG_DIR/agents/orchestra-planner.md"

# Copied hooks, skills, and managed config are part of the same full contract.
cp "$QODER_CONFIG_DIR/hooks/orchestra-prompt.js" "$WORK/qoder-prompt.js"
echo "stale" >> "$QODER_CONFIG_DIR/hooks/orchestra-prompt.js"
expect_check qoder 1 "stale Qoder managed hook" "hooks/orchestra-prompt.js"
cp "$WORK/qoder-prompt.js" "$QODER_CONFIG_DIR/hooks/orchestra-prompt.js"

cp "$QODER_CONFIG_DIR/skills/orchestra-loop/SKILL.md" "$WORK/qoder-skill.md"
rm "$QODER_CONFIG_DIR/skills/orchestra-loop/SKILL.md"
expect_check qoder 1 "missing Qoder managed skill" "skills/orchestra-loop/SKILL.md"
cp "$WORK/qoder-skill.md" "$QODER_CONFIG_DIR/skills/orchestra-loop/SKILL.md"

cp "$QODER_CONFIG_DIR/settings.json" "$WORK/qoder-settings.json"
printf '{}\n' > "$QODER_CONFIG_DIR/settings.json"
expect_check qoder 1 "Qoder managed settings drift" "settings.json"
cp "$WORK/qoder-settings.json" "$QODER_CONFIG_DIR/settings.json"

cp "$QODER_CONFIG_DIR/agents/architect.md" "$WORK/qoder-architect.md"
rm "$QODER_CONFIG_DIR/agents/architect.md"
expect_check qoder 1 "missing Qoder managed file" "agents/architect.md"
cp "$WORK/qoder-architect.md" "$QODER_CONFIG_DIR/agents/architect.md"

echo "retired" > "$QODER_CONFIG_DIR/agents/retired-orchestra-agent.md"
expect_check qoder 1 "extra Qoder managed file" "agents/retired-orchestra-agent.md"
rm "$QODER_CONFIG_DIR/agents/retired-orchestra-agent.md"

# Kiro generated JSON compares managed fields only and uses its manifest to
# distinguish stale generated output from unrelated custom agents.
node - "$KIRO_CONFIG_DIR/agents/orchestra-planner.json" <<'NODE'
const fs = require("node:fs");
const file = process.argv[2];
const value = JSON.parse(fs.readFileSync(file, "utf8"));
value.prompt = "stale managed prompt";
fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
NODE
expect_check kiro 1 "stale Kiro generated file" "agents/orchestra-planner.json"
cp "$WORK/kiro-planner.json" "$KIRO_CONFIG_DIR/agents/orchestra-planner.json"

cp "$KIRO_CONFIG_DIR/hooks/orchestra-prompt.js" "$WORK/kiro-prompt.js"
echo "stale" >> "$KIRO_CONFIG_DIR/hooks/orchestra-prompt.js"
expect_check kiro 1 "stale Kiro managed hook" "hooks/orchestra-prompt.js"
cp "$WORK/kiro-prompt.js" "$KIRO_CONFIG_DIR/hooks/orchestra-prompt.js"

cp "$KIRO_CONFIG_DIR/skills/orchestra-loop/SKILL.md" "$WORK/kiro-skill.md"
rm "$KIRO_CONFIG_DIR/skills/orchestra-loop/SKILL.md"
expect_check kiro 1 "missing Kiro managed skill" "skills/orchestra-loop/SKILL.md"
cp "$WORK/kiro-skill.md" "$KIRO_CONFIG_DIR/skills/orchestra-loop/SKILL.md"

cp "$KIRO_CONFIG_DIR/hooks/orchestra-hooks.json" "$WORK/kiro-hooks.json"
printf '{}\n' > "$KIRO_CONFIG_DIR/hooks/orchestra-hooks.json"
expect_check kiro 1 "Kiro standalone hook config drift" "hooks/orchestra-hooks.json"
cp "$WORK/kiro-hooks.json" "$KIRO_CONFIG_DIR/hooks/orchestra-hooks.json"

cp "$KIRO_CONFIG_DIR/agents/architect.json" "$WORK/kiro-architect.json"
rm "$KIRO_CONFIG_DIR/agents/architect.json"
expect_check kiro 1 "missing Kiro generated file" "agents/architect.json"
cp "$WORK/kiro-architect.json" "$KIRO_CONFIG_DIR/agents/architect.json"

cp "$KIRO_CONFIG_DIR/.orchestra-managed-agents.json" "$WORK/kiro-manifest.json"
node - "$KIRO_CONFIG_DIR/.orchestra-managed-agents.json" <<'NODE'
const fs = require("node:fs");
const file = process.argv[2];
const value = JSON.parse(fs.readFileSync(file, "utf8"));
value.agents.push("retired-orchestra-agent");
value.agents.sort();
fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
NODE
echo '{"name":"retired-orchestra-agent"}' > "$KIRO_CONFIG_DIR/agents/retired-orchestra-agent.json"
expect_check kiro 1 "extra Kiro generated file" "agents/retired-orchestra-agent.json"
cp "$WORK/kiro-manifest.json" "$KIRO_CONFIG_DIR/.orchestra-managed-agents.json"
rm "$KIRO_CONFIG_DIR/agents/retired-orchestra-agent.json"

# Check mode is byte/name read-only across the complete fixture HOME and source.
before="$(snapshot_tree)"
source_before="$(git -C "$ROOT" status --porcelain=v1 -uall; git -C "$ROOT" diff --no-ext-diff | sha256sum)"
expect_check qoder 0 "final clean Qoder fixture"
expect_check kiro 0 "final clean Kiro fixture"
after="$(snapshot_tree)"
source_after="$(git -C "$ROOT" status --porcelain=v1 -uall; git -C "$ROOT" diff --no-ext-diff | sha256sum)"
if [[ "$before" == "$after" ]]; then
  ok "check mode makes zero HOME mutations"
else
  bad "check mode mutated the fixture HOME"
fi
if [[ "$source_before" == "$source_after" ]]; then
  ok "check mode makes zero source-tree mutations"
else
  bad "check mode mutated the source tree"
fi

echo ""
echo "install.sh --check test: ${GREEN}$PASS passed${NC}, ${RED}$FAIL failed${NC}"
[[ "$FAIL" -eq 0 ]] || exit 1
