#!/usr/bin/env bash
# Hermetic contract tests for install.sh --check (Track C).
set -uo pipefail

GREEN='\033[0;32m'; RED='\033[0;31m'; NC='\033[0m'
PASS=0; FAIL=0
ok()  { echo "${GREEN}PASS${NC}: $1"; PASS=$((PASS+1)); }
bad() { echo "${RED}FAIL${NC}: $1"; FAIL=$((FAIL+1)); }

command -v bash >/dev/null 2>&1 || { echo "SKIP: bash not available"; exit 0; }
command -v node >/dev/null 2>&1 || { echo "SKIP: node not available"; exit 0; }
command -v timeout >/dev/null 2>&1 || { echo "SKIP: timeout not available for no-follow fixtures"; exit 0; }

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
  if CHECK_OUT="$(timeout 30 bash "$INSTALL" "--$host" --check 2>&1)"; then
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
  local root="${1:-$HOME}"
  node - "$root" <<'NODE'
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

expect_readonly_check() {
  local host="$1" label="$2" path_text="$3"
  local before after
  before="$(snapshot_tree)"
  expect_check "$host" 1 "$label" "$path_text"
  after="$(snapshot_tree)"
  if [[ "$before" == "$after" ]]; then
    ok "$label makes zero HOME mutations"
  else
    bad "$label mutated the fixture HOME"
  fi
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

# A mixed managed/foreign group is preserved by mergers, but check mode must
# report it until a person separates the ownership boundary.
cp "$QODER_CONFIG_DIR/settings.json" "$WORK/qoder-settings-before-ambiguous.json"
node - "$QODER_CONFIG_DIR/settings.json" <<'NODE'
const fs = require("node:fs");
const file = process.argv[2];
const value = JSON.parse(fs.readFileSync(file, "utf8"));
const managed = value.hooks.SessionStart.find((group) =>
  group.hooks?.some((hook) => hook.command.includes("orchestra-session-start.js")));
value.hooks.SessionStart.unshift({
  matcher: "mixed-normalized",
  hooks: [
    { ...managed.hooks[0], command: `${managed.hooks[0].command} --legacy` },
    { type: "command", command: "node /opt/user/foreign-hook.js" },
  ],
});
fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
NODE
expect_check qoder 1 "Qoder unresolved mixed hook ownership" "ambiguous managed hook group"
cp "$WORK/qoder-settings-before-ambiguous.json" "$QODER_CONFIG_DIR/settings.json"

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

# No-follow safety: managed files, directories, selected-host roots, the Kiro
# source staging tree, its generated-agent manifest, and source payloads reject
# links before any read/traversal. FIFO targets would block if followed.
mkfifo "$WORK/outside-file.fifo"
cp "$QODER_CONFIG_DIR/agents/architect.md" "$WORK/qoder-architect-link-backup.md"
rm "$QODER_CONFIG_DIR/agents/architect.md"
ln -s "$WORK/outside-file.fifo" "$QODER_CONFIG_DIR/agents/architect.md"
expect_readonly_check qoder "Qoder managed file symlink" "agents/architect.md"
if [[ "$CHECK_RC" -ne 124 && "$CHECK_OUT" == *"symbolic link"* ]]; then
  ok "Qoder managed file symlink is rejected before outside FIFO read"
else
  bad "Qoder managed file symlink followed or omitted link reason: $CHECK_OUT"
fi
rm "$QODER_CONFIG_DIR/agents/architect.md"
cp "$WORK/qoder-architect-link-backup.md" "$QODER_CONFIG_DIR/agents/architect.md"

mkdir -p "$WORK/outside-skill"
mkfifo "$WORK/outside-skill/SKILL.md"
mv "$QODER_CONFIG_DIR/skills/orchestra-loop" "$WORK/qoder-loop-original"
ln -s "$WORK/outside-skill" "$QODER_CONFIG_DIR/skills/orchestra-loop"
expect_readonly_check qoder "Qoder managed directory symlink" "skills/orchestra-loop"
if [[ "$CHECK_RC" -ne 124 && "$CHECK_OUT" == *"symbolic link"* ]]; then
  ok "Qoder managed directory symlink is rejected before traversal"
else
  bad "Qoder managed directory symlink followed or omitted link reason: $CHECK_OUT"
fi
rm "$QODER_CONFIG_DIR/skills/orchestra-loop"
mv "$WORK/qoder-loop-original" "$QODER_CONFIG_DIR/skills/orchestra-loop"

mv "$QODER_CONFIG_DIR" "$WORK/qoder-root-original"
ln -s "$WORK/qoder-root-original" "$QODER_CONFIG_DIR"
expect_readonly_check qoder "Qoder selected-host root symlink" 'qoder: "."'
rm "$QODER_CONFIG_DIR"
mv "$WORK/qoder-root-original" "$QODER_CONFIG_DIR"

rm "$KIRO_CONFIG_DIR/.orchestra-managed-agents.json"
ln -s "$WORK/outside-file.fifo" "$KIRO_CONFIG_DIR/.orchestra-managed-agents.json"
expect_readonly_check kiro "Kiro manifest symlink" ".orchestra-managed-agents.json"
if [[ "$CHECK_RC" -ne 124 && "$CHECK_OUT" == *"symbolic link"* ]]; then
  ok "Kiro manifest symlink is rejected before outside FIFO read"
else
  bad "Kiro manifest symlink followed or omitted link reason: $CHECK_OUT"
fi
rm "$KIRO_CONFIG_DIR/.orchestra-managed-agents.json"
cp "$WORK/kiro-manifest.json" "$KIRO_CONFIG_DIR/.orchestra-managed-agents.json"

mv "$KIRO_CONFIG_DIR/orchestra-agent-src" "$WORK/kiro-source-original"
ln -s "$WORK/kiro-source-original" "$KIRO_CONFIG_DIR/orchestra-agent-src"
expect_readonly_check kiro "Kiro orchestra-agent-src symlink" "orchestra-agent-src"
rm "$KIRO_CONFIG_DIR/orchestra-agent-src"
mv "$WORK/kiro-source-original" "$KIRO_CONFIG_DIR/orchestra-agent-src"

SOURCE_FIXTURE="$WORK/source-fixture"
mkdir -p "$SOURCE_FIXTURE"
cp -a "$ROOT/bundle" "$SOURCE_FIXTURE/bundle"
rm "$SOURCE_FIXTURE/bundle/qoder/agents/architect.md"
ln -s "$WORK/outside-file.fifo" "$SOURCE_FIXTURE/bundle/qoder/agents/architect.md"
source_fixture_before="$(snapshot_tree "$SOURCE_FIXTURE")"
home_before="$(snapshot_tree)"
if CHECK_OUT="$(timeout 30 node "$ROOT/scripts/check-installed-outputs.js" \
    --root "$SOURCE_FIXTURE" --user-home "$HOME" --qoder "$QODER_CONFIG_DIR" 2>&1)"; then
  CHECK_RC=0
else
  CHECK_RC=$?
fi
if [[ "$CHECK_RC" -eq 1 && "$CHECK_OUT" == *"source/bundle/qoder/agents/architect.md"* \
    && "$CHECK_OUT" == *"symbolic link"* ]]; then
  ok "managed source symlink exits 1 with a safe source path"
else
  bad "managed source symlink was followed or misreported: rc=$CHECK_RC $CHECK_OUT"
fi
if [[ "$CHECK_RC" -ne 124 ]]; then
  ok "managed source symlink is rejected before outside FIFO read"
else
  bad "managed source symlink followed the outside FIFO"
fi
if [[ "$source_fixture_before" == "$(snapshot_tree "$SOURCE_FIXTURE")" \
    && "$home_before" == "$(snapshot_tree)" ]]; then
  ok "source symlink check makes zero source and HOME mutations"
else
  bad "source symlink check mutated source or HOME"
fi
rm -rf "$SOURCE_FIXTURE"

# Hostile managed filenames remain one escaped report line. They cannot inject
# terminal control sequences, fake drift lines, or ambiguous backslash escapes.
hostile_name=$'retired\nline\rpart\t\033[31m"\\\u202e.md'
printf 'hostile filename only\n' > "$QODER_CONFIG_DIR/agents/$hostile_name"
before_hostile="$(snapshot_tree)"
expect_check qoder 1 "hostile managed filename" "retired\\nline\\rpart\\t\\x1b"
after_hostile="$(snapshot_tree)"
printf '%s\n' "$CHECK_OUT" > "$WORK/hostile-output.txt"
if node - "$WORK/hostile-output.txt" <<'NODE'
const fs = require("node:fs");
const output = fs.readFileSync(process.argv[2], "utf8");
const drift = output.split("\n").filter((line) => line.includes("DRIFT qoder:"));
if (drift.length !== 1) process.exit(1);
if (/[\r\t\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029]/u.test(drift[0])) process.exit(2);
for (const token of ["\\n", "\\r", "\\t", "\\x1b", "\\\\", '\\"', "\\u{202e}"]) {
  if (!drift[0].includes(token)) process.exit(3);
}
NODE
then
  ok "hostile filename output is one terminal-safe escaped drift line"
else
  bad "hostile filename output is unsafe or multiline: $CHECK_OUT"
fi
if [[ "$before_hostile" == "$after_hostile" ]]; then
  ok "hostile filename check makes zero HOME mutations"
else
  bad "hostile filename check mutated HOME"
fi
rm "$QODER_CONFIG_DIR/agents/$hostile_name"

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

# Complete host matrix: a fresh all-host install must immediately pass each
# selected-host projection and the available host health entry point. External
# scheduler/network commands are hermetic stubs; no live host is touched.
MATRIX_HOME="$WORK/matrix-home"
FAKE_BIN="$WORK/fake-bin"
mkdir -p "$MATRIX_HOME" "$FAKE_BIN"
for tool in systemctl crontab curl; do
  printf '#!/usr/bin/env bash\nexit 0\n' > "$FAKE_BIN/$tool"
  chmod +x "$FAKE_BIN/$tool"
done
export PATH="$FAKE_BIN:/usr/bin:/bin"
export HOME="$MATRIX_HOME"
export CURSOR_HOME="$HOME/.cursor"
export OPENCODE_CONFIG_DIR="$HOME/.config/opencode"
export QODER_CONFIG_DIR="$HOME/.qoder"
export KIRO_CONFIG_DIR="$HOME/.kiro"
export CLAUDE_CONFIG_DIR="$HOME/.claude"
export CODEX_HOME="$HOME/.codex"
export AGENTS_SKILLS="$HOME/.agents/skills"
export PCORE_STATE_DIR="$HOME/.pcore-state"
# Foreign OpenCode agents predate Orchestra installation and must remain byte
# identical through every installer, diet, health, and check path. The nested
# fixture proves ownership is not inferred from an agents/ directory walk.
FOREIGN_AGENT="$OPENCODE_CONFIG_DIR/agents/user-custom.md"
FOREIGN_NESTED="$OPENCODE_CONFIG_DIR/agents/user-space/nested/user-custom.md"
mkdir -p "$(dirname "$FOREIGN_NESTED")"
cat > "$OPENCODE_CONFIG_DIR/opencode.json" <<'EOF'
{
  "$schema": "https://opencode.ai/config.json",
  "agents": {
    "user-custom": {
      "mode": "subagent",
      "model": "opencode/user-config-model",
      "hidden": false,
      "steps": 999,
      "x-user-field": { "preserve": true }
    }
  },
  "x-user-root": "preserve"
}
EOF
cat > "$FOREIGN_AGENT" <<'EOF'
---
name: user-custom
description: User-owned agent with deliberate non-Orchestra policy.
mode: subagent
model: opencode/user-private-model
hidden: false
steps: 777
x-user-field: keep-exactly
---

Foreign body. model: opencode/body-text-must-stay
EOF
cat > "$FOREIGN_NESTED" <<'EOF'
---
name: nested-user-custom
description: Nested foreign agent.
model: opencode/nested-private-model
hidden: false
steps: 888
x-nested-field: [one, two]
---

Nested foreign body must remain byte-identical.
EOF
foreign_hash() { sha256sum "$FOREIGN_AGENT" "$FOREIGN_NESTED"; }
FOREIGN_HASH_BEFORE="$(foreign_hash)"
if bash "$INSTALL" --all --skip-opencode-upgrade >"$WORK/matrix-install.log" 2>&1; then
  ok "fresh all-host install with foreign OpenCode agents succeeds"
else
  bad "fresh all-host install failed: $(cat "$WORK/matrix-install.log")"
fi
[[ "$FOREIGN_HASH_BEFORE" == "$(foreign_hash)" ]] \
  && ok "OpenCode install preserves root and nested foreign agents byte-identically" \
  || bad "OpenCode install changed a foreign agent"
if node - "$OPENCODE_CONFIG_DIR/opencode.json" <<'NODE'
const cfg = require(process.argv[2]);
const agent = cfg.agents?.["user-custom"];
process.exit(agent?.model === "opencode/user-config-model"
  && agent.hidden === false
  && agent.steps === 999
  && agent["x-user-field"]?.preserve === true
  && cfg["x-user-root"] === "preserve" ? 0 : 1);
NODE
then
  ok "OpenCode install preserves foreign config-agent policy"
else
  bad "OpenCode install changed foreign config-agent policy"
fi

# Context diet must repair only manifest-owned agents and remove only explicit
# legacy managed paths. It must not normalize a foreign model/hidden/steps row.
MANAGED_PLANNER="$OPENCODE_CONFIG_DIR/agents/orchestra-planner.md"
node - "$MANAGED_PLANNER" <<'NODE'
const fs = require("node:fs");
const file = process.argv[2];
let text = fs.readFileSync(file, "utf8");
text = text.replace(/^hidden: true$/m, "hidden: false");
text = text.replace(/^steps: 40$/m, "steps: 999");
text = text.replace(/^mode: subagent$/m, "mode: subagent\nmodel: opencode/stale-managed-model");
fs.writeFileSync(file, text);
NODE
mkdir -p "$OPENCODE_CONFIG_DIR/agents/references"
printf '%s\n' 'stale Orchestra identity mirror' > "$OPENCODE_CONFIG_DIR/agents/references/orchestra-planner-identity.md"
if OPENCODE_CONFIG_DIR="$OPENCODE_CONFIG_DIR" node "$ROOT/scripts/orchestra-context-diet.js" --apply >"$WORK/context-diet-apply.log" 2>&1; then
  ok "context diet apply repairs manifest-owned agents"
else
  bad "context diet apply failed: $(cat "$WORK/context-diet-apply.log")"
fi
if grep -q '^hidden: true$' "$MANAGED_PLANNER" \
  && grep -q '^steps: 40$' "$MANAGED_PLANNER" \
  && ! grep -q '^model: opencode/stale-managed-model$' "$MANAGED_PLANNER" \
  && [[ ! -e "$OPENCODE_CONFIG_DIR/agents/references/orchestra-planner-identity.md" ]]; then
  ok "managed agent normalization and stale managed deletion remain enforced"
else
  bad "managed agent normalization or stale managed deletion failed"
fi
[[ "$FOREIGN_HASH_BEFORE" == "$(foreign_hash)" ]] \
  && ok "context diet apply preserves foreign agents byte-identically" \
  || bad "context diet apply changed a foreign agent"
if OPENCODE_CONFIG_DIR="$OPENCODE_CONFIG_DIR" node "$ROOT/scripts/orchestra-context-diet.js" --check >"$WORK/context-diet-check.log" 2>&1; then
  ok "context diet check passes with foreign agents present"
else
  bad "context diet check failed: $(cat "$WORK/context-diet-check.log")"
fi
[[ "$FOREIGN_HASH_BEFORE" == "$(foreign_hash)" ]] \
  && ok "context diet check preserves foreign agents byte-identically" \
  || bad "context diet check changed a foreign agent"
for host in cursor opencode qoder kiro claude codex; do
  expect_check "$host" 0 "$host immediate managed-output check"
done
if CHECK_OUT="$(timeout 60 bash "$INSTALL" --all --check 2>&1)"; then CHECK_RC=0; else CHECK_RC=$?; fi
[[ "$CHECK_RC" -eq 0 ]] && ok "all-host aggregate check passes" || bad "all-host aggregate check failed: $CHECK_OUT"

health_case() {
  local host="$1" command="$2"
  if eval "$command" >"$WORK/health-$host.log" 2>&1; then
    ok "$host health passes"
  else
    bad "$host health failed: $(cat "$WORK/health-$host.log")"
  fi
}
health_case cursor "PCORE_HOOK_HOST=cursor node '$CURSOR_HOME/hooks/orchestra-health.js'"
health_case opencode "PCORE_HOOK_HOST=opencode node '$OPENCODE_CONFIG_DIR/hooks/orchestra-health-opencode.js'"
health_case qoder "PCORE_HOOK_HOST=qoder node '$QODER_CONFIG_DIR/hooks/orchestra-health.js'"
health_case kiro "PCORE_HOOK_HOST=kiro node '$KIRO_CONFIG_DIR/hooks/orchestra-health.js'"
health_case claude "node '$ROOT/scripts/health-claude.js' --check --home '$CLAUDE_CONFIG_DIR'"
health_case codex "node '$ROOT/scripts/health-codex.js' --check --home '$CODEX_HOME'"
[[ "$FOREIGN_HASH_BEFORE" == "$(foreign_hash)" ]] \
  && ok "OpenCode health preserves foreign agents byte-identically" \
  || bad "OpenCode health changed a foreign agent"

for dir in "$CURSOR_HOME" "$OPENCODE_CONFIG_DIR" "$QODER_CONFIG_DIR" "$KIRO_CONFIG_DIR" "$CLAUDE_CONFIG_DIR" "$CODEX_HOME"; do
  printf 'keep\n' > "$dir/user-owned.txt"
done
node - "$CURSOR_HOME/hooks.json" "$OPENCODE_CONFIG_DIR/opencode.json" "$QODER_CONFIG_DIR/settings.json" "$KIRO_CONFIG_DIR/settings.json" "$CLAUDE_CONFIG_DIR/settings.json" <<'NODE'
const fs = require("node:fs");
for (const file of process.argv.slice(2)) {
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  value.userExtension = { keep: true };
  if (file.endsWith("opencode.json")) {
    value.providers ||= {};
    value.providers.user = { models: { custom: { name: "keep" } } };
    value.permissions ||= [];
    value.permissions.push({ action: "user.extension", resource: "*", effect: "allow" });
  } else {
    const event = file.endsWith("hooks.json") ? "subagentStop" : "SubagentStop";
    const rows = value.hooks?.[event] || [];
    rows.reverse();
    for (const row of rows) {
      if (typeof row.matcher === "string") row.matcher = row.matcher.replace(/\|uat-agent$/, "");
    }
    if (file.endsWith("hooks.json")) {
      rows.unshift({ command: "node /opt/user/foreign-hook.js", matcher: "foreign" });
    } else {
      rows.unshift({ hooks: [{ type: "command", command: "node /opt/user/foreign-hook.js" }] });
    }
  }
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}
NODE
printf 'foreign = true\n' > "$CODEX_HOME/agents/user-custom.toml"
if bash "$INSTALL" --all --skip-opencode-upgrade >"$WORK/matrix-reinstall.log" 2>&1; then
  ok "all-host reinstall preserves user-owned data"
else
  bad "all-host reinstall failed: $(cat "$WORK/matrix-reinstall.log")"
fi
[[ "$FOREIGN_HASH_BEFORE" == "$(foreign_hash)" ]] \
  && ok "all-host reinstall preserves foreign OpenCode agents byte-identically" \
  || bad "all-host reinstall changed a foreign OpenCode agent"
if node - "$CURSOR_HOME" "$OPENCODE_CONFIG_DIR" "$QODER_CONFIG_DIR" "$KIRO_CONFIG_DIR" "$CLAUDE_CONFIG_DIR" "$CODEX_HOME" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const [cursor, opencode, qoder, kiro, claude, codex] = process.argv.slice(2);
for (const dir of [cursor, opencode, qoder, kiro, claude, codex]) {
  if (fs.readFileSync(path.join(dir, "user-owned.txt"), "utf8") !== "keep\n") process.exit(1);
}
for (const file of [path.join(cursor, "hooks.json"), path.join(opencode, "opencode.json"), path.join(qoder, "settings.json"), path.join(kiro, "settings.json"), path.join(claude, "settings.json")]) {
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  if (value.userExtension?.keep !== true) process.exit(2);
  if (!file.endsWith("opencode.json")) {
    const event = file.endsWith("hooks.json") ? "subagentStop" : "SubagentStop";
    const rows = value.hooks?.[event] || [];
    if (!rows.some((row) => typeof row.matcher === "string" && row.matcher.includes("uat-agent"))) process.exit(6);
    const commands = rows.flatMap((row) => row.hooks || [row]).map((hook) => hook.command);
    if (!commands.includes("node /opt/user/foreign-hook.js")) process.exit(7);
  }
}
const oc = JSON.parse(fs.readFileSync(path.join(opencode, "opencode.json"), "utf8"));
if (oc.providers?.user?.models?.custom?.name !== "keep") process.exit(3);
if (!oc.permissions?.some((row) => row.action === "user.extension")) process.exit(4);
if (fs.readFileSync(path.join(codex, "agents", "user-custom.toml"), "utf8") !== "foreign = true\n") process.exit(5);
NODE
then
  ok "all six hosts refresh stale hooks and preserve unrelated data on reinstall"
else
  bad "all-host reinstall changed user-owned data"
fi
for host in cursor opencode qoder kiro claude codex; do
  expect_check "$host" 0 "$host preserves unrelated user file"
done
matrix_before="$(snapshot_tree)"
for host in cursor opencode qoder kiro claude codex; do expect_check "$host" 0 "$host repeated read-only check"; done
if CHECK_OUT="$(timeout 60 bash "$INSTALL" --all --check 2>&1)"; then CHECK_RC=0; else CHECK_RC=$?; fi
[[ "$CHECK_RC" -eq 0 ]] && ok "repeated all-host aggregate check passes" || bad "repeated all-host aggregate check failed: $CHECK_OUT"
[[ "$matrix_before" == "$(snapshot_tree)" ]] && ok "host-matrix checks make zero HOME mutations" || bad "host-matrix checks mutated HOME"
[[ "$FOREIGN_HASH_BEFORE" == "$(foreign_hash)" ]] \
  && ok "repeated all-host checks preserve foreign agents byte-identically" \
  || bad "repeated all-host checks changed a foreign OpenCode agent"

# The ownership manifest does not weaken no-follow safety for managed paths.
OUTSIDE_MANAGED="$WORK/outside-managed-agent.md"
printf 'outside must not be read or changed\n' > "$OUTSIDE_MANAGED"
OUTSIDE_HASH="$(sha256sum "$OUTSIDE_MANAGED")"
rm "$MANAGED_PLANNER"
ln -s "$OUTSIDE_MANAGED" "$MANAGED_PLANNER"
if OPENCODE_CONFIG_DIR="$OPENCODE_CONFIG_DIR" node "$ROOT/scripts/orchestra-context-diet.js" --check >"$WORK/context-diet-symlink.log" 2>&1; then
  bad "context diet accepted a managed agent symlink"
else
  ok "context diet rejects managed agent symlinks"
fi
[[ "$OUTSIDE_HASH" == "$(sha256sum "$OUTSIDE_MANAGED")" ]] \
  && ok "context diet rejects managed symlink before outside mutation" \
  || bad "context diet changed a managed symlink target"
rm "$MANAGED_PLANNER"
cp "$ROOT/bundle/opencode/agents/orchestra-planner.md" "$MANAGED_PLANNER"
[[ "$FOREIGN_HASH_BEFORE" == "$(foreign_hash)" ]] \
  && ok "managed symlink rejection leaves foreign agents byte-identical" \
  || bad "managed symlink rejection changed a foreign OpenCode agent"

if bash "$INSTALL" --opencode --uninstall >"$WORK/opencode-uninstall.log" 2>&1; then
  ok "hermetic OpenCode uninstall succeeds"
else
  bad "hermetic OpenCode uninstall failed: $(cat "$WORK/opencode-uninstall.log")"
fi
[[ "$FOREIGN_HASH_BEFORE" == "$(foreign_hash)" ]] \
  && ok "OpenCode uninstall preserves root and nested foreign agents byte-identically" \
  || bad "OpenCode uninstall changed a foreign agent"
[[ ! -e "$MANAGED_PLANNER" ]] \
  && ok "OpenCode uninstall removes manifest-owned agents" \
  || bad "OpenCode uninstall left a manifest-owned agent"

echo ""
echo "install.sh --check test: ${GREEN}$PASS passed${NC}, ${RED}$FAIL failed${NC}"
[[ "$FAIL" -eq 0 ]] || exit 1
