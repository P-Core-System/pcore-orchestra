#!/usr/bin/env bash
# Install Orchestra bundle to ~/.cursor, ~/.config/opencode, ~/.qoder,
# ~/.claude, AND ~/.codex (global, all projects)
# Usage:
#   bash install.sh              # install Cursor + OpenCode + Qoder + Claude Code + Codex
#   bash install.sh --all        # same as default
#   bash install.sh --cursor     # Cursor only
#   bash install.sh --opencode   # OpenCode only
#   bash install.sh --qoder      # Qoder CLI only
#   bash install.sh --claude     # Claude Code only
#   bash install.sh --codex      # Codex CLI only
#   bash install.sh --kiro       # Kiro IDE only
#   bash install.sh --qoder --check  # read-only managed-output drift check
#   bash install.sh --project    # install project bridge into $PWD/.cursor (current repo)
#   bash install.sh --all --project
#   bash install.sh --project-dir /path/to/repo   # bridge into that repo instead of $PWD
#   bash install.sh --skip-opencode-upgrade   # skip npm/bun OpenCode CLI upgrade
#   bash install.sh --studio     # install Studio dashboard (build + launcher)
#   bash install.sh --all --studio
#   bash install.sh --uninstall  # remove Orchestra from selected hosts (default: all)
#   bash install.sh --cursor --uninstall   # uninstall Cursor only
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
BUNDLE="$ROOT/bundle"
CURSOR="${CURSOR_HOME:-$HOME/.cursor}"
OPENCODE="${OPENCODE_CONFIG_DIR:-$HOME/.config/opencode}"
QODER="${QODER_CONFIG_DIR:-$HOME/.qoder}"
CLAUDE="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
CODEX="${CODEX_HOME:-$HOME/.codex}"
KIRO="${KIRO_CONFIG_DIR:-$HOME/.kiro}"
AGENTS_SKILLS="${AGENTS_SKILLS:-$HOME/.agents/skills}"

INSTALL_CURSOR=0
INSTALL_OPENCODE=0
INSTALL_QODER=0
INSTALL_CLAUDE=0
INSTALL_CODEX=0
INSTALL_KIRO=0
INSTALL_PROJECT=0
PROJECT_DIR=""
FORCE_PROJECT=0
SKIP_OPENCODE_UPGRADE=0
INSTALL_MCP=0
INSTALL_STUDIO=0
DRY_RUN=0
CHECK_MODE=0
UNINSTALL=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --all)        INSTALL_CURSOR=1; INSTALL_OPENCODE=1; INSTALL_QODER=1; INSTALL_CLAUDE=1; INSTALL_CODEX=1; INSTALL_KIRO=1; shift ;;
    --cursor)     INSTALL_CURSOR=1; shift ;;
    --opencode)   INSTALL_OPENCODE=1; shift ;;
    --qoder)      INSTALL_QODER=1; shift ;;
    --claude)     INSTALL_CLAUDE=1; shift ;;
    --codex)      INSTALL_CODEX=1; shift ;;
    --kiro)       INSTALL_KIRO=1; shift ;;
    --project)    INSTALL_PROJECT=1; shift ;;
    --project-dir)
      [[ $# -ge 2 && -n "${2:-}" && "${2}" != --* ]] || { echo "ERROR: --project-dir requires a path argument"; exit 1; }
      INSTALL_PROJECT=1; PROJECT_DIR="$2"; shift 2 ;;
    --force-project) INSTALL_PROJECT=1; FORCE_PROJECT=1; shift ;;
    --mcp)        INSTALL_MCP=1; shift ;;
    --studio)     INSTALL_STUDIO=1; shift ;;
    --dry-run)    DRY_RUN=1; shift ;;
    --check)      CHECK_MODE=1; DRY_RUN=1; shift ;;   # read-only managed-output verification, exit 0/1
    --uninstall)  UNINSTALL=1; shift ;;
    --skip-opencode-upgrade) SKIP_OPENCODE_UPGRADE=1; shift ;;
    -h|--help)
      cat <<'HELP'
Usage: bash install.sh [--all|--cursor|--opencode|--qoder|--kiro|--claude|--codex] [--project|--project-dir PATH] [--mcp] [--studio] [--dry-run|--check] [--skip-opencode-upgrade] [--uninstall]

Options:
  --all        Install for Cursor, OpenCode, Qoder CLI, Claude Code, and Codex CLI (default)
  --cursor     Install for Cursor IDE only
  --opencode   Install for OpenCode CLI only
  --qoder      Install for Qoder CLI only
  --claude     Install for Claude Code only
  --codex      Install for Codex CLI only
  --kiro        Install for Kiro IDE only
  --project    Install the project bridge into the CURRENT repo ($PWD/.cursor)
  --project-dir PATH  Install the project bridge into PATH/.cursor instead of $PWD
  --force-project  Allow the bridge target to be the orchestra clone itself
  --mcp        Install the MCP server (SDK into the clone + hooks/lib launcher)
  --studio     Install Studio dashboard (build + launcher)
  --dry-run    Show what would be installed without making changes
  --check      Read-only check of every managed output for the selected hosts;
               exit 0 if clean/not installed, 1 with managed paths on drift
  --skip-opencode-upgrade  Skip upgrading OpenCode CLI to latest (npm/bun)
  --uninstall  Remove Orchestra files from the selected hosts (default: all) and
               restore merged config from the backups the installers wrote.
               Combine with --cursor/--opencode/etc. to scope; add --studio to
               also tear down the Studio service.

OpenCode: upgrades CLI via scripts/ensure-opencode-latest.sh unless skipped.
          Set OPENCODE_CHANNEL=beta|dev for pre-release builds.
          Runs free-model refresh + --apply once, then installs the weekly
          schedule (systemd user timer; cron fallback if systemd missing).
          Restart the OpenCode desktop app after install (sidecar sync).

Claude Code: installs agents + hooks + skills and merges hooks into
             ~/.claude/settings.json (CLAUDE_CONFIG_DIR overrides).
Codex CLI:   installs 160 TOML agents into ~/.codex/agents (CODEX_HOME
             overrides) and shares skills under ~/.agents/skills. Codex hooks
             stay unwired because features.hooks is still gated.
Kiro IDE:    installs hooks + agents + skills + rules to ~/.kiro/ (VS Code-based,
             mirrors the Cursor install pattern).

No flags = --all. Restart IDE/editor after install.
HELP
      exit 0 ;;
    *) echo "Unknown option: $1 (try --help)"; exit 1 ;;
  esac
done

# Default: all
if [[ "$INSTALL_CURSOR" -eq 0 && "$INSTALL_OPENCODE" -eq 0 && "$INSTALL_QODER" -eq 0 \
      && "$INSTALL_CLAUDE" -eq 0 && "$INSTALL_CODEX" -eq 0 && "$INSTALL_KIRO" -eq 0 ]]; then
  INSTALL_CURSOR=1
  INSTALL_OPENCODE=1
  INSTALL_QODER=1
  INSTALL_CLAUDE=1
  INSTALL_CODEX=1
  INSTALL_KIRO=1
fi

# --- preflight: fail fast before touching any global config ----------------
# Runs only for the install path (--uninstall removes files; no node/git needed).
if [[ "$UNINSTALL" -eq 0 ]]; then
  _OS="$(uname -s 2>/dev/null || echo unknown)"
  case "$_OS" in
    Linux|Darwin) : ;;
    MINGW*|MSYS*|CYGWIN*)
      echo "ERROR: Windows shell detected ($_OS). Use the PowerShell installer:"
      echo "       powershell -ExecutionPolicy Bypass -File install.ps1"
      exit 1 ;;
    *)
      echo "ERROR: Unsupported OS '$_OS' (expected Linux or macOS; Windows uses install.ps1)."
      exit 1 ;;
  esac

  if ! command -v git >/dev/null 2>&1; then
    echo "ERROR: 'git' is required — this bundle installs from a git clone."
    exit 1
  fi

  if ! command -v node >/dev/null 2>&1; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
      echo "WARN: 'node' not found — dry run proceeds, but a real install needs Node.js 18+."
    else
      echo "ERROR: 'node' is required (Node.js 18+). Install it, then re-run."
      exit 1
    fi
  else
    _NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
    if [[ "$_NODE_MAJOR" -lt 18 ]]; then
      echo "ERROR: Node.js 18+ required, found $(node --version 2>/dev/null)."
      exit 1
    fi
    # #20: node:sqlite hybrid recall needs Node >= 22.5. Older Node falls
    # back to JSON-only recall silently, so warn instead of failing.
    _NODE_MINOR="$(node -p 'process.versions.node.split(".")[1]' 2>/dev/null || echo 0)"
    if [[ "$_NODE_MAJOR" -lt 22 ]] || [[ "$_NODE_MAJOR" -eq 22 && "$_NODE_MINOR" -lt 5 ]]; then
      echo "WARN: Node $(node --version 2>/dev/null) < 22.5 — hybrid memory recall disabled (node:sqlite needs Node 22.5+); recall stays JSON-only."
    fi
  fi

  if [[ "$DRY_RUN" -eq 0 ]]; then
    echo "== preflight OK — OS: $_OS · git $(git --version 2>/dev/null | awk '{print $3}') · node $(node --version 2>/dev/null || echo n/a)"
    echo ""
  fi
fi

# --- bundle freshness guards ----------------------------------------------
# Derived artifacts (qoder agent tree, agent registry) are generated from
# bundle/agents. Never install a stale derivative: check, regenerate on
# drift, re-verify. Skipped for --dry-run (read-only) and without node.
if [[ "$DRY_RUN" -eq 0 && "$UNINSTALL" -eq 0 ]] && command -v node >/dev/null 2>&1; then
  echo "== bundle freshness =="
  for guard in "scripts/enrich-agent-capabilities.js" "scripts/sync-qoder-agents.js" \
      "scripts/sync-claude-agents.js" "scripts/sync-codex-agents.js" "scripts/gen-agent-registry.js"; do
    if ! (cd "$ROOT" && node "$guard" --check >/dev/null 2>&1); then
      echo "  drift in $guard -- regenerating"
      (cd "$ROOT" && node "$guard" >/dev/null) || { echo "  ERROR: $guard failed to regenerate"; exit 1; }
      (cd "$ROOT" && node "$guard" --check >/dev/null) || { echo "  ERROR: $guard still drifting after regenerate"; exit 1; }
      echo "  $guard: regenerated clean"
    else
      echo "  $guard: in sync"
    fi
  done
  echo ""
fi

# --- --check mode: read-only validation of every selected host output --------
if [[ "$CHECK_MODE" -eq 1 ]]; then
  DRIFT=0
  echo "==> install.sh --check (read-only managed-output verification)"

  CHECK_ARGS=(--root "$ROOT" --user-home "$HOME")
  [[ "$INSTALL_CURSOR" -eq 1 ]] && CHECK_ARGS+=(--cursor "$CURSOR")
  [[ "$INSTALL_OPENCODE" -eq 1 ]] && CHECK_ARGS+=(--opencode "$OPENCODE")
  [[ "$INSTALL_QODER" -eq 1 ]] && CHECK_ARGS+=(--qoder "$QODER")
  [[ "$INSTALL_CLAUDE" -eq 1 ]] && CHECK_ARGS+=(--claude "$CLAUDE")
  [[ "$INSTALL_CODEX" -eq 1 ]] && CHECK_ARGS+=(--codex "$CODEX")
  [[ "$INSTALL_KIRO" -eq 1 ]] && CHECK_ARGS+=(--kiro "$KIRO")

  # Validate no-follow managed boundaries before source guards read generated
  # trees. A failed boundary check short-circuits the remaining read-only work.
  if node "$ROOT/scripts/check-installed-outputs.js" "${CHECK_ARGS[@]}"; then
    VALIDATOR_CLEAN=1
  else
    VALIDATOR_CLEAN=0
    DRIFT=1
  fi

  # Generated mirrors are host-scoped. Do not let drift for an unselected host
  # affect this check, and never regenerate from check mode.
  _check_guard() {
    local guard="$1"
    if (cd "$ROOT" && node "$guard" --check >/dev/null 2>&1); then
      echo "  $guard: in sync"
    else
      echo "  $guard: DRIFT (run the guard to regenerate)"
      DRIFT=1
    fi
  }
  if [[ "$VALIDATOR_CLEAN" -eq 1 ]]; then
    _check_guard "scripts/enrich-agent-capabilities.js"
    _check_guard "scripts/gen-agent-registry.js"
    [[ "$INSTALL_OPENCODE" -eq 1 ]] && _check_guard "scripts/sync-opencode-agents.js"
    [[ "$INSTALL_QODER" -eq 1 ]] && _check_guard "scripts/sync-qoder-agents.js"
    [[ "$INSTALL_CLAUDE" -eq 1 ]] && _check_guard "scripts/sync-claude-agents.js"
    [[ "$INSTALL_CODEX" -eq 1 ]] && _check_guard "scripts/sync-codex-agents.js"
  else
    echo "  source guards: skipped after unsafe or drifting managed boundary"
  fi

  echo ""
  if [[ "$DRIFT" -eq 1 ]]; then
    echo "install.sh --check: DRIFT detected — re-run install.sh for the selected host (exit 1)"
    exit 1
  fi
  echo "install.sh --check: idempotent, no drift (exit 0)"
  exit 0
fi

if [[ "$UNINSTALL" -eq 0 ]]; then
  echo "=========================================================================="
  echo " Orchestra Installer (Cursor + OpenCode + Qoder + Claude Code + Codex)"
  echo "=========================================================================="
  echo ""
fi

###############################################################################
# MCP server launcher (#16)
###############################################################################
# The installed host copy of mcp-server.js lives in <host>/hooks/lib, but Node
# resolves the bare specifier "@modelcontextprotocol/sdk/…" only by walking up
# from that directory — which never reaches the clone's node_modules — so a plain
# copy throws "Cannot find module" the first time a hook calls .start(). Rather
# than duplicate the SDK into every host config dir, we drop a small launcher that
# boots the clone's real server (SDK + siblings resolve from the clone; state paths
# there are homedir/cwd-based, so behavior is identical). The shared bundle copies
# are left byte-identical — test-mcp-lifecycle asserts Cursor/OpenCode mirror parity.
install_mcp_launcher() { # $1=host lib dir   $2=bundle-relative server path
  local host_lib="$1" server_rel="$2"
  local server_src="$ROOT/$server_rel"
  local launcher="$host_lib/mcp-server.js"
  if [[ ! -f "$server_src" ]]; then
    echo "  WARN: $server_src missing — skipping MCP launcher"
    return 0
  fi

  # Ensure the SDK is present in the clone, surfacing npm failures (#16: was 2>/dev/null).
  if ! node -e "require.resolve('@modelcontextprotocol/sdk/server/index.js', { paths: ['$ROOT/node_modules'] })" >/dev/null 2>&1; then
    echo "==> Installing @modelcontextprotocol/sdk in the clone ($ROOT)"
    local npm_out
    if ! npm_out="$(cd "$ROOT" && npm install --omit=dev 2>&1)"; then
      echo "  npm install reported a problem:" >&2
      echo "$npm_out" | sed 's/^/    /' >&2
    fi
  fi
  if ! node -e "require.resolve('@modelcontextprotocol/sdk/server/index.js', { paths: ['$ROOT/node_modules'] })" >/dev/null 2>&1; then
    echo "  ERROR: @modelcontextprotocol/sdk is not resolvable from $ROOT/node_modules." >&2
    echo "         The MCP server cannot start. Fix with: (cd $ROOT && npm install)" >&2
    return 1
  fi

  mkdir -p "$host_lib"
  node - "$ROOT" "$server_rel" "$launcher" <<'JS'
const fs = require('fs');
const [root, serverRel, out] = process.argv.slice(2);
const body = [
  "// Installed by install.sh --mcp (#16). Boots the Orchestra clone's real MCP server",
  "// so '@modelcontextprotocol/sdk' resolves from the clone's node_modules. Re-run",
  "// 'bash install.sh --mcp' if you move the clone, or set PCORE_ORCHESTRA_REPO.",
  "'use strict';",
  "const path = require('path');",
  "const fs = require('fs');",
  "const ROOT = process.env.PCORE_ORCHESTRA_REPO || " + JSON.stringify(root) + ";",
  "const sdk = path.join(ROOT, 'node_modules', '@modelcontextprotocol', 'sdk');",
  "if (!fs.existsSync(sdk)) {",
  "  console.error('[orchestra-mcp] @modelcontextprotocol/sdk missing at ' + sdk +",
  "    ' — run: (cd ' + ROOT + ' && npm install)');",
  "  process.exit(1);",
  "}",
  "module.exports = require(path.join(ROOT, " + JSON.stringify(serverRel) + "));",
  ""
].join("\n");
fs.writeFileSync(out, body);
JS

  # Boot-test the launcher the way a host hook does (require it, expect .start/.McpServer).
  if node -e "const m=require(process.argv[1]); process.exit(typeof m.start==='function' && typeof m.McpServer==='function' ? 0 : 2)" "$launcher" >/dev/null 2>&1; then
    echo "  MCP launcher: $launcher -> $server_src (SDK resolves)"
  else
    echo "  ERROR: launcher $launcher failed to boot the MCP server." >&2
    return 1
  fi
}

###############################################################################
# Cursor installation
###############################################################################
install_cursor() {
  echo "==> Installing P-Core Orchestra to $CURSOR"

  command -v node >/dev/null 2>&1 || { echo "ERROR: 'node' required (install Node.js 18+)"; exit 1; }

  mkdir -p "$CURSOR/hooks/state" "$CURSOR/agents" "$CURSOR/skills" "$CURSOR/skills-cursor" "$CURSOR/rules"

  # Hook scripts + lib modules (replace lib entirely — cp -rf into existing dir nests lib/lib/)
  cp -f "$BUNDLE/hooks/"orchestra-*.js "$CURSOR/hooks/"
  rm -rf "$CURSOR/hooks/lib"
  cp -rf "$BUNDLE/hooks/lib" "$CURSOR/hooks/lib"

  # MCP server (if requested) — launcher resolves the SDK from the clone (#16)
  if [[ "$INSTALL_MCP" -eq 1 ]]; then
    install_mcp_launcher "$CURSOR/hooks/lib" "bundle/hooks/lib/mcp-server.js" || exit 1
  fi

  # Default state (don't overwrite). Source the tracked template — the
  # bundle/hooks/state copy is gitignored runtime state and absent on fresh clones.
  if [[ ! -f "$CURSOR/hooks/state/orchestra.json" ]]; then
    cp -f "$BUNDLE/opencode/state/orchestra.json" "$CURSOR/hooks/state/orchestra.json" 2>/dev/null || \
      cp -f "$BUNDLE/hooks/state/orchestra.json" "$CURSOR/hooks/state/orchestra.json" 2>/dev/null || \
      echo '{}' > "$CURSOR/hooks/state/orchestra.json"
  fi

  # Agents, rule, docs (conductor + core phases + SDLC stage agents)
  cp -f "$BUNDLE/agents/"*.md "$CURSOR/agents/"
  if [[ -d "$BUNDLE/agents/references" ]]; then
    mkdir -p "$CURSOR/agents/references"
    cp -f "$BUNDLE/agents/references/"*.md "$CURSOR/agents/references/" 2>/dev/null || true
  fi
  # Copy enterprise agent category directories (01-idea … 10-review)
  for agent_dir in "$BUNDLE/agents"/*/; do
    [ -d "$agent_dir" ] || continue
    dir_name=$(basename "$agent_dir")
    mkdir -p "$CURSOR/agents/$dir_name"
    cp -rf "$agent_dir"* "$CURSOR/agents/$dir_name/"
  done
  cp -f "$BUNDLE/rules/"*.mdc "$CURSOR/rules/"
  cp -f "$BUNDLE/ORCHESTRA.md" "$CURSOR/ORCHESTRA.md"

  # Copy all Cloudflare skills (orchestra-loop + cloudflare, agents-sdk, etc.)
  for skill_dir in "$BUNDLE/skills"/*/; do
    skill_name=$(basename "$skill_dir")
    rm -rf "$CURSOR/skills/$skill_name"
    mkdir -p "$CURSOR/skills/$skill_name"
    cp -rf "$skill_dir"* "$CURSOR/skills/$skill_name/"
  done

  # Copy all Cursor built-in skills
  if [ -d "$BUNDLE/skills-cursor" ]; then
    for skill_dir in "$BUNDLE/skills-cursor"/*/; do
      skill_name=$(basename "$skill_dir")
      rm -rf "$CURSOR/skills-cursor/$skill_name"
      mkdir -p "$CURSOR/skills-cursor/$skill_name"
      cp -rf "$skill_dir"* "$CURSOR/skills-cursor/$skill_name/"
    done
  fi

  # Merge hooks.json (dedup by command name)
  node - "$CURSOR" "$BUNDLE/hooks.json" <<'MERGE'
const fs = require("fs");
const path = require("path");
const cursor = process.argv[2];
const srcPath = process.argv[3];
const destPath = path.join(cursor, "hooks.json");
const src = JSON.parse(fs.readFileSync(srcPath, "utf8"));
let dest = { version: 1, hooks: {} };
if (fs.existsSync(destPath)) {
  try { dest = JSON.parse(fs.readFileSync(destPath, "utf8")); } catch {}
  dest.hooks = dest.hooks || {};
}
for (const [event, entries] of Object.entries(src.hooks || {})) {
  const existing = dest.hooks[event] || [];
  const names = new Set(existing.map((e) => e.command));
  for (const entry of entries) {
    if (!names.has(entry.command)) existing.push(entry);
  }
  dest.hooks[event] = existing;
}
fs.writeFileSync(destPath, JSON.stringify(dest, null, 2) + "\n");
console.log("  Merged hooks.json ->", destPath);
MERGE

  # Link skills for external discovery (Agent Skills compat path, host-independent #26)
  populate_agents_skills

  # Autonomy: CLI + permissions.json + sandbox.json (preserves auth/model)
  node "$ROOT/scripts/merge-autonomy-config.js" --cursor --cursor-home "$CURSOR"

  echo "  Cursor agents:    $CURSOR/agents/ (conductor + core + SDLC stage agents)"
  echo "  Cursor hooks:     $CURSOR/hooks/"
  echo "  Cursor skills:    $CURSOR/skills/ (orchestra-loop + intake/verify + UI + Cloudflare)"
  echo "  Cursor built-in:  $CURSOR/skills-cursor/ (17 skills)"
  echo "  Cursor autonomy:  $CURSOR/cli-config.json + permissions.json + sandbox.json"
  echo "  Agents skills:    $AGENTS_SKILLS/{orchestra-loop,prompt-intake,verification-before-completion,ui-ux-pro-max,brand,design-system,ui-styling,web-design-master}"
}


###############################################################################
# Kiro IDE installation
###############################################################################
# Kiro shares the Cursor hook/skill/rule payload, but custom agents are
# generated as flat V3 JSON in agents/ from a separate Markdown staging dir.
install_kiro() {
  echo "==> Installing P-Core Orchestra to $KIRO"

  command -v node >/dev/null 2>&1 || { echo "ERROR: 'node' required (install Node.js 18+)"; exit 1; }

  KIRO="${KIRO_CONFIG_DIR:-$HOME/.kiro}"
  mkdir -p "$KIRO/hooks/state" "$KIRO/agents" "$KIRO/skills" "$KIRO/skills-cursor" "$KIRO/rules"

  # Hook scripts + lib modules
  cp -f "$BUNDLE/hooks/"orchestra-*.js "$KIRO/hooks/"
  rm -rf "$KIRO/hooks/lib"
  cp -rf "$BUNDLE/hooks/lib" "$KIRO/hooks/lib"

  # Default state (don't overwrite)
  if [[ ! -f "$KIRO/hooks/state/orchestra.json" ]]; then
    cp -f "$BUNDLE/opencode/state/orchestra.json" "$KIRO/hooks/state/orchestra.json" 2>/dev/null ||       cp -f "$BUNDLE/hooks/state/orchestra.json" "$KIRO/hooks/state/orchestra.json" 2>/dev/null ||       echo '{}' > "$KIRO/hooks/state/orchestra.json"
  fi

  # Stage Markdown source outside Kiro's flat JSON discovery directory. Kiro
  # discovers global custom agents as ~/.kiro/agents/<name>.json; nested
  # Markdown copies would be ignored or duplicate the generated JSON.
  local KIRO_AGENT_SRC="$KIRO/orchestra-agent-src"
  rm -rf "$KIRO_AGENT_SRC"
  mkdir -p "$KIRO_AGENT_SRC"
  cp -f "$BUNDLE/agents/"*.md "$KIRO_AGENT_SRC/"
  for agent_dir in "$BUNDLE/agents"/*/; do
    [ -d "$agent_dir" ] || continue
    dir_name=$(basename "$agent_dir")
    mkdir -p "$KIRO_AGENT_SRC/$dir_name"
    cp -rf "$agent_dir"* "$KIRO_AGENT_SRC/$dir_name/"
  done
  cp -f "$BUNDLE/rules/"*.mdc "$KIRO/rules/"
  cp -f "$BUNDLE/ORCHESTRA.md" "$KIRO/ORCHESTRA.md"

  # Skills
  for skill_dir in "$BUNDLE/skills"/*/; do
    skill_name=$(basename "$skill_dir")
    rm -rf "$KIRO/skills/$skill_name"
    mkdir -p "$KIRO/skills/$skill_name"
    cp -rf "$skill_dir"* "$KIRO/skills/$skill_name/"
  done

  # Copy all Cursor built-in skills
  if [ -d "$BUNDLE/skills-cursor" ]; then
    for skill_dir in "$BUNDLE/skills-cursor"/*/; do
      skill_name=$(basename "$skill_dir")
      rm -rf "$KIRO/skills-cursor/$skill_name"
      mkdir -p "$KIRO/skills-cursor/$skill_name"
      cp -rf "$skill_dir"* "$KIRO/skills-cursor/$skill_name/"
    done
  fi

  # Link skills for external discovery
  populate_agents_skills

  # Merge hooks.json
  node - "$KIRO" "$BUNDLE/hooks.json" <<'MERGE'
const fs = require("fs");
const path = require("path");
const kiro = process.argv[2];
const srcPath = process.argv[3];
const destPath = path.join(kiro, "hooks.json");
const src = JSON.parse(fs.readFileSync(srcPath, "utf8"));
let dest = { version: 1, hooks: {} };
if (fs.existsSync(destPath)) {
  try { dest = JSON.parse(fs.readFileSync(destPath, "utf8")); } catch {}
  dest.hooks = dest.hooks || {};
}
for (const [event, entries] of Object.entries(src.hooks || {})) {
  const existing = dest.hooks[event] || [];
  const names = new Set(existing.map((e) => e.command));
  for (const entry of entries) {
    if (!names.has(entry.command)) existing.push(entry);
  }
  dest.hooks[event] = existing;
}
fs.writeFileSync(destPath, JSON.stringify(dest, null, 2) + "\n");
console.log("  Merged hooks.json ->", destPath);
MERGE

  # Also merge hooks into Kiro settings.json (Qoder-style PascalCase events)
  node "$ROOT/scripts/merge-kiro-settings.js" --kiro-home "$KIRO"

  # Generate flat Kiro V3 JSON custom agents from the staged Markdown. These
  # agent-scoped permissions.rules are the supported autonomy surface; Kiro's
  # account/Region-controlled "Approve for me" mode is not a local config file.
  node "$ROOT/scripts/generate-kiro-agent-configs.js" "$KIRO" --source "$KIRO_AGENT_SRC"

  echo "  Kiro agents:    $KIRO/agents/*.json (flat V3 custom agents)"
  echo "  Kiro source:    $KIRO/orchestra-agent-src/ (staged Markdown, not discovery)"

  echo "  Kiro hooks:     $KIRO/hooks/orchestra-hooks.json (standalone V3 hooks)"
  echo "  Kiro skills:    $KIRO/skills/"
  echo "  Kiro rules:     $KIRO/rules/"
  echo "  Kiro autonomy:  flat V3 agents + permissions.rules + standalone hooks (no legacy YAML/CLI/crew config)"
}

###############################################################################
# OpenCode installation
###############################################################################
install_opencode() {
  echo "==> Installing OpenCode Orchestra to $OPENCODE"

  if [[ "$SKIP_OPENCODE_UPGRADE" -eq 0 ]]; then
    bash "$ROOT/scripts/ensure-opencode-latest.sh" || {
      echo "WARN OpenCode upgrade failed — continuing with existing CLI if present"
    }
  fi

  # Free-model refresh + dynamic apply (before agent copy + autonomy merge so
  # installed files carry the current light/heavy free-pool assignment).
  echo "==> Free-model refresh + apply"
  if bash "$ROOT/scripts/update-free-models.sh" --refresh --apply; then
    echo "  Free models: global model set; agent hardcodes stripped (inherit)"
  else
    echo "WARN free-model refresh/apply failed (offline first-run?) — keeping existing model IDs"
  fi

  mkdir -p "$OPENCODE/agents" "$OPENCODE/skills" "$OPENCODE/state" "$OPENCODE/hooks" "$OPENCODE/plugins"

  # Copy OpenCode agents (conductor + core phases + SDLC stage agents + enterprise category dirs)
  cp -f "$BUNDLE/opencode/agents/"*.md "$OPENCODE/agents/" 2>/dev/null || true
  if [[ -d "$BUNDLE/agents/references" ]]; then
    mkdir -p "$OPENCODE/agents/references"
    cp -f "$BUNDLE/agents/references/orchestra-spawn-matrix.md" "$OPENCODE/agents/references/" 2>/dev/null || true
  fi
  for agent_dir in "$BUNDLE/opencode/agents"/*/; do
    [ -d "$agent_dir" ] || continue
    dir_name=$(basename "$agent_dir")
    mkdir -p "$OPENCODE/agents/$dir_name"
    cp -rf "$agent_dir"* "$OPENCODE/agents/$dir_name/"
  done

  # Inherit: strip agent frontmatter model: after copy so subagents use global model
  # (Node, not python3 — Node is already a hard requirement; a missing python3 must
  # never abort the install under `set -e`.)
  find "$OPENCODE/agents" -name '*.md' -print0 2>/dev/null | while IFS= read -r -d '' f; do
    if grep -qE '^model:[[:space:]]*opencode/' "$f" 2>/dev/null; then
      node - "$f" <<'JS'
const fs = require('fs');
const path = process.argv[2];
let text = fs.readFileSync(path, 'utf8');
let bom = '';
if (text.charCodeAt(0) === 0xFEFF) { bom = '﻿'; text = text.slice(1); }
const m = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
if (!m) process.exit(0);
let fm = m[1];
const rest = m[2];
let n = 0;
fm = fm.replace(/^model:[ \t]*opencode\/[A-Za-z0-9_.-]+[ \t]*\n?/gm, () => { n++; return ''; });
if (n) {
  fm = fm.replace(/\n{3,}/g, '\n\n');
  fs.writeFileSync(path, bom + '---\n' + fm + '\n---\n' + rest);
}
JS
    fi
  done

  # Copy all OpenCode skills (orchestra-loop + Cloudflare)
  for skill_dir in "$BUNDLE/opencode/skills"/*/; do
    skill_name=$(basename "$skill_dir")
    rm -rf "$OPENCODE/skills/$skill_name"
    mkdir -p "$OPENCODE/skills/$skill_name"
    cp -rf "$skill_dir"* "$OPENCODE/skills/$skill_name/"
  done

  # Copy all OpenCode hooks + lib (not just health check)
  cp -f "$BUNDLE/opencode/hooks/"orchestra-*.js "$OPENCODE/hooks/"
  rm -rf "$OPENCODE/hooks/lib"
  cp -rf "$BUNDLE/opencode/hooks/lib" "$OPENCODE/hooks/lib"
  cp -f "$ROOT/scripts/lib/opencode-config-sanitize.js" "$ROOT/scripts/lib/opencode-v2.js" "$ROOT/scripts/lib/opencode-version.js" \
    "$OPENCODE/hooks/lib/" 2>/dev/null || true

  # Copy OpenCode plugins (ambient system-prompt policy; default-export V2)
  cp -f "$BUNDLE/opencode/plugins/"*.js "$OPENCODE/plugins/" 2>/dev/null || true

  # MCP server (if requested) — launcher resolves the SDK from the clone (#16)
  if [[ "$INSTALL_MCP" -eq 1 ]]; then
    install_mcp_launcher "$OPENCODE/hooks/lib" "bundle/opencode/hooks/lib/mcp-server.js" || exit 1
  fi

  # Default state (don't overwrite) — runtime reads hooks/state/orchestra.json
  mkdir -p "$OPENCODE/hooks/state"
  if [[ ! -f "$OPENCODE/hooks/state/orchestra.json" ]]; then
    cp -f "$BUNDLE/opencode/state/orchestra.json" "$OPENCODE/hooks/state/orchestra.json"
  fi

  # Global AGENTS.md (don't overwrite — user may have customized)
  if [[ ! -f "$OPENCODE/AGENTS.md" ]]; then
    cp -f "$BUNDLE/config/opencode/AGENTS.md" "$OPENCODE/AGENTS.md"
  fi

  # Link to external skills directory (host-independent copy from bundle, #26)
  populate_agents_skills

  # Autonomy: merge permission/agent into opencode.json (preserves mcp secrets)
  node "$ROOT/scripts/merge-autonomy-config.js" --opencode --opencode-home "$OPENCODE"

  # Context diet: hide every subagent from the per-request prompt index (they
  # stay spawnable by id) and move unused orchestra skills into a lazy catalog.
  # Without this, an install re-inlines ~18K tokens of agent+skill descriptions
  # into EVERY request on free pools that are capped per day by request count.
  # Scope is the OpenCode skill root only; shared roots used by Codex/Claude/DeepAI
  # stay intact unless the operator opts in with --shared.
  if node "$ROOT/scripts/orchestra-context-diet.js" --apply >/dev/null 2>&1; then
    echo "  Context diet:     agents hidden + unused skills lazy-indexed"
  else
    echo "WARN context diet did not run — index may be heavier than intended:"
    echo "      node $ROOT/scripts/orchestra-context-diet.js --apply"
  fi

  # Per-day free-model request budget (free pools are capped by request count, not tokens)
  if node "$ROOT/scripts/orchestra-budget.js" sync-opencode >/dev/null 2>&1; then
    echo "  Budget:           sync-opencode ran (reads opencode.db for today's count)"
  else
    echo "  Budget:           sync-opencode — may need node online; falls back to charge-per-spawn"
  fi

  # Startup weight diagnosis (state dirs, inotify, index cost; --repair = safe ops only)
  if node "$ROOT/scripts/orchestra-startup-doctor.js" --check >/dev/null 2>&1; then
    echo "  Startup doctor:   weight check complete"
  else
    echo "  Startup doctor:   run 'node $ROOT/scripts/orchestra-startup-doctor.js --repair' for fixes"
  fi

  # Weekly free-model schedule: systemd user timer; cron fallback if missing
  if bash "$ROOT/scripts/update-free-models.sh" --schedule; then
    echo "  Free-model schedule: weekly refresh+apply installed"
  else
    echo "WARN could not install weekly free-model schedule — add manually:"
    echo "      17 4 * * 1 bash $ROOT/scripts/update-free-models.sh --refresh --apply"
  fi

  echo "  OpenCode agents:  $OPENCODE/agents/ (conductor + core + SDLC stage agents + enterprise)"
  echo "  OpenCode skills:  $OPENCODE/skills/ (orchestra-loop + intake/verify + UI + Cloudflare)"
  echo "  OpenCode state:   $OPENCODE/state/orchestra.json"
  echo "  OpenCode plugins: $OPENCODE/plugins/ (orchestra-ambient default export)"
  echo "  OpenCode autonomy:$OPENCODE/opencode.json (permission + agents; mcp preserved)"
  echo "  OpenCode CLI:     run 'opencode --version' — restart desktop app after upgrade"
}

###############################################################################
# Qoder CLI installation
###############################################################################
install_qoder() {
  echo "==> Installing Qoder Orchestra to $QODER"

  command -v node >/dev/null 2>&1 || { echo "ERROR: 'node' required (install Node.js 18+)"; exit 1; }

  mkdir -p "$QODER/hooks/state" "$QODER/agents" "$QODER/skills"

  # Hook scripts + lib modules (replace lib entirely — cp -rf into existing dir nests lib/lib/)
  cp -f "$BUNDLE/hooks/"orchestra-*.js "$QODER/hooks/"
  rm -rf "$QODER/hooks/lib"
  cp -rf "$BUNDLE/hooks/lib" "$QODER/hooks/lib"

  # Default state (don't overwrite). Source the tracked template — the
  # bundle/hooks/state copy is gitignored runtime state and absent on fresh clones.
  if [[ ! -f "$QODER/hooks/state/orchestra.json" ]]; then
    cp -f "$BUNDLE/opencode/state/orchestra.json" "$QODER/hooks/state/orchestra.json" 2>/dev/null || \
      cp -f "$BUNDLE/hooks/state/orchestra.json" "$QODER/hooks/state/orchestra.json" 2>/dev/null || \
      echo '{}' > "$QODER/hooks/state/orchestra.json"
  fi

  # Agents: generated Qoder tree (scripts/sync-qoder-agents.js) when present,
  # else fall back to the Cursor sources (Qoder tolerates extra frontmatter keys)
  if [[ -d "$BUNDLE/qoder/agents" ]]; then
    rm -rf "$QODER/agents"
    mkdir -p "$QODER/agents"
    cp -rf "$BUNDLE/qoder/agents/." "$QODER/agents/"
    # Qoder parses every *.md under agents/ as an agent config — the shared
    # references doc has no frontmatter and becomes a load error ("Operation
    # aborted" in headless). Keep it in the bundle mirror, not the install.
    rm -rf "$QODER/agents/references"
  else
    echo "WARN: bundle/qoder/agents missing — run 'node scripts/sync-qoder-agents.js' first; copying Cursor agents as fallback"
    cp -f "$BUNDLE/agents/orchestra.md" "$QODER/agents/" 2>/dev/null || true
    cp -f "$BUNDLE/agents/"orchestra-*.md "$QODER/agents/"
    for agent_dir in "$BUNDLE/agents"/*/; do
      [ -d "$agent_dir" ] || continue
      dir_name=$(basename "$agent_dir")
      [ "$dir_name" = "references" ] && continue
      mkdir -p "$QODER/agents/$dir_name"
      cp -rf "$agent_dir"* "$QODER/agents/$dir_name/"
    done
  fi

  # Skills (SKILL.md format is Qoder-compatible as-is)
  for skill_dir in "$BUNDLE/skills"/*/; do
    skill_name=$(basename "$skill_dir")
    rm -rf "$QODER/skills/$skill_name"
    mkdir -p "$QODER/skills/$skill_name"
    cp -rf "$skill_dir"* "$QODER/skills/$skill_name/"
  done

  cp -f "$BUNDLE/ORCHESTRA.md" "$QODER/ORCHESTRA.md"

  # Merge hooks into ~/.qoder/settings.json (preserves model/security/mcpServers)
  node "$ROOT/scripts/merge-qoder-settings.js" --qoder-home "$QODER"

  echo "  Qoder agents:    $QODER/agents/ (conductor + phase + specialists)"
  echo "  Qoder hooks:     $QODER/hooks/ (registered in $QODER/settings.json)"
  echo "  Qoder skills:    $QODER/skills/ (orchestra-loop + intake/verify + UI + Cloudflare)"
  echo "  Qoder spawn:     Agent tool + subagent_type (see docs/orchestra-cross-platform.md)"
}

###############################################################################
# Claude Code installation
###############################################################################
install_claude() {
  echo "==> Installing Claude Code Orchestra to $CLAUDE"

  command -v node >/dev/null 2>&1 || { echo "ERROR: 'node' required (install Node.js 18+)"; exit 1; }

  mkdir -p "$CLAUDE/hooks/state" "$CLAUDE/agents" "$CLAUDE/skills"

  # Hook scripts + lib modules (same entrypoints as Cursor; lib/io.js
  # normalizes agent_type from Claude's SubagentStop stdin)
  cp -f "$BUNDLE/hooks/"orchestra-*.js "$CLAUDE/hooks/"
  rm -rf "$CLAUDE/hooks/lib"
  cp -rf "$BUNDLE/hooks/lib" "$CLAUDE/hooks/lib"

  # Default state (don't overwrite). Tracked template — the bundle/hooks/state
  # copy is gitignored runtime state and absent on fresh clones.
  if [[ ! -f "$CLAUDE/hooks/state/orchestra.json" ]]; then
    cp -f "$BUNDLE/opencode/state/orchestra.json" "$CLAUDE/hooks/state/orchestra.json" 2>/dev/null || \
      cp -f "$BUNDLE/hooks/state/orchestra.json" "$CLAUDE/hooks/state/orchestra.json" 2>/dev/null || \
      echo '{}' > "$CLAUDE/hooks/state/orchestra.json"
  fi

  # Agents: generated flat mirror (scripts/sync-claude-agents.js). Copy over
  # existing files only — never delete user-authored Claude agents.
  if [[ -d "$BUNDLE/claude/agents" ]]; then
    cp -f "$BUNDLE/claude/agents/"*.md "$CLAUDE/agents/"
  else
    echo "WARN: bundle/claude/agents missing — run 'node scripts/sync-claude-agents.js' first"
  fi

  # Skills (Claude Code reads ~/.claude/skills/<name>/SKILL.md)
  for skill_dir in "$BUNDLE/skills"/*/; do
    skill_name=$(basename "$skill_dir")
    rm -rf "$CLAUDE/skills/$skill_name"
    mkdir -p "$CLAUDE/skills/$skill_name"
    cp -rf "$skill_dir"* "$CLAUDE/skills/$skill_name/"
  done

  cp -f "$BUNDLE/ORCHESTRA.md" "$CLAUDE/ORCHESTRA.md"

  # Merge hooks into ~/.claude/settings.json (preserves permissions/model/env/mcpServers)
  node "$ROOT/scripts/merge-claude-settings.js" --claude-home "$CLAUDE"

  # Link skills for external discovery (Agent Skills compat path, host-independent #26)
  populate_agents_skills

  echo "  Claude agents:   $CLAUDE/agents/ (conductor + phase + specialists)"
  echo "  Claude hooks:    $CLAUDE/hooks/ (registered in $CLAUDE/settings.json)"
  echo "  Claude skills:   $CLAUDE/skills/ (orchestra-loop + intake/verify + UI + Cloudflare)"
  echo "  Claude spawn:    Agent tool + subagent_type (see docs/orchestra-cross-platform.md)"
}

###############################################################################
# Codex CLI installation
###############################################################################
install_codex() {
  echo "==> Installing Codex CLI Orchestra to $CODEX"

  mkdir -p "$CODEX/agents"

  # Flat TOML agents (scripts/sync-codex-agents.js). Copy over existing files
  # only — never delete user-authored Codex agents.
  if [[ -d "$BUNDLE/codex/agents" ]]; then
    cp -f "$BUNDLE/codex/agents/"*.toml "$CODEX/agents/"
  else
    echo "WARN: bundle/codex/agents missing — run 'node scripts/sync-codex-agents.js' first"
  fi

  cp -f "$BUNDLE/ORCHESTRA.md" "$CODEX/ORCHESTRA.md"

  # Codex reads skills from ~/.agents/skills (shared with other hosts). Populate
  # it host-independently from the bundle (#26) rather than leaving it to whichever
  # host installer ran last.
  populate_agents_skills

  echo "  Codex agents:    $CODEX/agents/ (160 TOML custom agents)"
  echo "  Codex skills:    $AGENTS_SKILLS/ (shared Agent Skills path)"
  echo "  Codex spawn:     spawn_agent + agent_type (see docs/orchestra-cross-platform.md)"
  echo "  Codex hooks:     not wired (features.hooks is gated; conductor drives phases)"
}

###############################################################################
# Health checks
###############################################################################
health_cursor() {
  if [[ -f "$CURSOR/hooks/orchestra-health.js" ]]; then
    echo ""
    echo "==> Cursor health check"
    node "$CURSOR/hooks/orchestra-health.js" || true
  fi
}


health_kiro() {
  KIRO="${KIRO_CONFIG_DIR:-$HOME/.kiro}"
  if [[ -f "$KIRO/hooks/orchestra-health.js" ]]; then
    echo ""
    echo "==> Kiro health check"
    node "$KIRO/hooks/orchestra-health.js" || true
  fi
}

health_opencode() {
  echo ""
  echo "==> OpenCode health check"
  if [[ -f "$OPENCODE/hooks/orchestra-health-opencode.js" ]]; then
    node "$OPENCODE/hooks/orchestra-health-opencode.js" || true
  else
    echo "WARN: health check script not found at $OPENCODE/hooks/orchestra-health-opencode.js"
  fi
}

health_claude() {
  echo ""
  echo "==> Claude Code health check"
  node "$ROOT/scripts/health-claude.js" --home "$CLAUDE" || true
}

health_codex() {
  echo ""
  echo "==> Codex CLI health check"
  node "$ROOT/scripts/health-codex.js" --home "$CODEX" || true
}

###############################################################################
# Project bridge
###############################################################################
# Canonical --project target (#22): an explicit --project-dir wins, else the
# caller's CWD — NOT the clone's parent, which is what the old code wrote to.
_project_target() {
  local t="${PROJECT_DIR:-$PWD}"
  [[ -d "$t" ]] && t="$(cd "$t" && pwd)"
  printf '%s' "$t"
}

install_project_bridge() {
  local target; target="$(_project_target)"
  if [[ "$target" == "$ROOT" && "$FORCE_PROJECT" -ne 1 ]]; then
    echo "REFUSING: --project target is the orchestra clone itself ($ROOT)."
    echo "  cd into the repo you want the bridge in (it lands in \$PWD/.cursor),"
    echo "  pass --project-dir <path>, or add --force-project to override."
    return 0
  fi
  echo "==> Installing project bridge to $target/.cursor"
  mkdir -p "$target/.cursor/hooks"
  cp -f "$ROOT/project-bridge/hooks.json" "$target/.cursor/hooks.json"
  cp -f "$ROOT/project-bridge/hooks/bridge.js" "$target/.cursor/hooks/bridge.js"
}

###############################################################################
# Repo scoping (cross-tool ignore files)
###############################################################################
install_scoping() {
  echo "==> Installing repo scoping (cross-tool ignore files)"

  # Install setup-repo-scoping.sh to ~/.local/bin
  mkdir -p "$HOME/.local/bin"
  if [[ -f "$ROOT/scripts/setup-repo-scoping.sh" ]]; then
    rm -f "$HOME/.local/bin/setup-repo-scoping.sh"
    cp -f "$ROOT/scripts/setup-repo-scoping.sh" "$HOME/.local/bin/setup-repo-scoping.sh"
    chmod +x "$HOME/.local/bin/setup-repo-scoping.sh"
    echo "  Global script:   ~/.local/bin/setup-repo-scoping.sh"
  fi

  # Install opencode-maintenance.sh to ~/.local/bin — only when OpenCode is in
  # scope (#24): a --codex/--cursor-only install shouldn't drop an unrelated
  # OpenCode helper into the global bin.
  if [[ "$INSTALL_OPENCODE" -eq 1 && -f "$ROOT/scripts/opencode-maintenance.sh" ]]; then
    rm -f "$HOME/.local/bin/opencode-maintenance.sh"
    cp -f "$ROOT/scripts/opencode-maintenance.sh" "$HOME/.local/bin/opencode-maintenance.sh"
    chmod +x "$HOME/.local/bin/opencode-maintenance.sh"
    echo "  Maintenance:     ~/.local/bin/opencode-maintenance.sh"
  fi

  # Global gitignore — excludes common heavy dirs from all repos
  mkdir -p "$HOME/.config/git"
  local GITIGNORE="$HOME/.config/git/ignore"
  if [[ ! -f "$GITIGNORE" ]]; then
    cat > "$GITIGNORE" <<'GITEOF'
node_modules/
vendor/
dist/
build/
coverage/
.next/
.turbo/
.cache/
.ruff_cache/
.mypy_cache/
.pytest_cache/
__pycache__/
venv/
.venv/
env/
*.pyc
*.log
.DS_Store
GITEOF
    echo "  Global gitignore: $GITIGNORE"
  else
    echo "  Global gitignore: $GITIGNORE (exists, kept)"
  fi

  # Tell git to use it — but never clobber a pre-existing user setting (#15).
  # Only point core.excludesfile at the orchestra ignore when it's currently
  # unset; if the user already has their own global excludes file, leave it
  # alone and print guidance to merge manually.
  if command -v git >/dev/null 2>&1; then
    local _cur_excl
    _cur_excl="$(git config --global --get core.excludesfile 2>/dev/null || true)"
    if [[ -n "$_cur_excl" && "$_cur_excl" != "$GITIGNORE" ]]; then
      echo "  git excludesfile: kept existing user value ($_cur_excl) — not overwriting (#15)"
      echo "                    To also ignore node_modules/vendor/etc, append the lines from"
      echo "                    $GITIGNORE to your excludes file."
    else
      git config --global core.excludesfile "$GITIGNORE"
      echo "  git excludesfile: $(git config --global core.excludesfile)"
    fi
  fi

  echo "  Usage:           setup-repo-scoping.sh /path/to/any/repo"
  echo "  Auto-detects:    single-repo vs monorepo, generates .ignore + .cursorignore"
}

###############################################################################
# Studio installation
###############################################################################
install_studio() {
  echo "==> Installing Orchestra Studio"

  # Build studio
  echo "  Building Studio..."
  (cd "$ROOT" && npm install --omit=dev 2>/dev/null || true)
  (cd "$ROOT/studio" && npm install --legacy-peer-deps && npm run build)
  # Global-only install: ONE dist under ~/.local/share (never per-host, never
  # per-repo). The server resolves DIST_DIR as global-share > repo studio/dist
  # > legacy host copies, so older installs keep serving until reinstalled.
  GLOBAL_DIST="$HOME/.local/share/orchestra-studio/dist"
  mkdir -p "$(dirname "$GLOBAL_DIST")"
  rm -rf "$GLOBAL_DIST"
  cp -rf "$ROOT/studio/dist" "$GLOBAL_DIST"
  if [[ ! -f "$GLOBAL_DIST/index.html" ]]; then
    echo "  ERROR: studio dist did not land at $GLOBAL_DIST"
    return 1
  fi
  echo "  Studio dist (global): $GLOBAL_DIST"

  # Install and configure service manager
  echo "  Installing service manager..."
  local dry_run_arg=""
  [[ "$DRY_RUN" -eq 1 ]] && dry_run_arg="--dry-run"
  bash "$ROOT/scripts/studio-service.sh" install --port 3110 $dry_run_arg

  # Create shim launcher that delegates to service manager.
  # Header is unquoted so the install-time repo path is baked in; the body is
  # quoted so `$#`/`$1`/`$@` survive as runtime expansions.
  mkdir -p "$HOME/.local/bin"
  {
    cat <<HEADER
#!/usr/bin/env bash
# Orchestra Studio v2 launcher (shim)
# Delegates to studio-service.sh for service management.
# Repo recorded at install time; override with PCORE_ORCHESTRA_REPO.
SERVICE_SCRIPT="\${PCORE_ORCHESTRA_REPO:-$ROOT}/scripts/studio-service.sh"
HEADER
    cat <<'LAUNCHER'

if [[ ! -f "$SERVICE_SCRIPT" ]]; then
  echo "ERROR: Service script not found. Run 'bash install.sh --studio' first."
  exit 1
fi

# Bare invocation = start
if [[ $# -eq 0 ]]; then
  exec "$SERVICE_SCRIPT" start
fi

# Pass through subcommands
exec "$SERVICE_SCRIPT" "$@"
LAUNCHER
  } > "$HOME/.local/bin/orchestra-studio"
  chmod +x "$HOME/.local/bin/orchestra-studio"
  echo "  Launcher:        ~/.local/bin/orchestra-studio (shim -> studio-service.sh)"
  echo "  Service:         studio-service.sh install|start|stop|status|logs|uninstall"
  echo "  Studio dist:    ~/.local/share/orchestra-studio/dist (global-only; one copy)"
}

###############################################################################
# Uninstall (bundle/ is the manifest of what we installed — remove only those)
###############################################################################
_LINK_SKILLS="orchestra-loop orchestra-install prompt-intake verification-before-completion ui-ux-pro-max brand design-system ui-styling web-design-master"

# Populate ~/.agents/skills from the bundle so the shared Agent Skills discovery
# dir is host-independent (#26). Previously each host installer symlinked this
# path to its OWN skills dir, so the last-installing host "owned" the links and
# removing/reinstalling it dangled them for the others. A copy from the single
# bundle source is identical regardless of install order.
populate_agents_skills() {
  mkdir -p "$AGENTS_SKILLS"
  local s
  for s in $_LINK_SKILLS; do
    if [[ -d "$BUNDLE/skills/$s" ]]; then
      rm -rf "$AGENTS_SKILLS/$s"
      cp -r "$BUNDLE/skills/$s" "$AGENTS_SKILLS/$s"
    fi
  done
}

# Restore a merged JSON file from the newest orchestra backup the installers
# wrote (`*.bak-<iso>` for settings, `*.bak.<stamp>` for autonomy). Echo + return
# 0 when restored; return 1 when no backup exists.
restore_backup() {
  local f="$1" newest=""
  [[ -f "$f" ]] || return 1
  newest="$(ls -1 "$f".bak-* "$f".bak.* 2>/dev/null | sort | tail -1 || true)"
  [[ -n "$newest" ]] || return 1
  mv -f "$newest" "$f"
  rm -f "$f".bak-* "$f".bak.* 2>/dev/null || true
  echo "  restored $(basename "$f") from backup"
  return 0
}

# No-backup fallback for Cursor hooks.json: drop hook entries whose command
# points at an orchestra-*.js script (leaves unrelated user hooks untouched).
strip_orchestra_hooks() {
  local f="$1"
  [[ -f "$f" ]] || return 0
  command -v node >/dev/null 2>&1 || { echo "  WARN: node missing — could not strip $f"; return 1; }
  node -e '
    const fs = require("fs");
    const f = process.argv[1];
    let j; try { j = JSON.parse(fs.readFileSync(f, "utf8")); } catch { process.exit(0); }
    const orch = (c) => typeof c === "string" && /orchestra-.*\.js/.test(c);
    const hooks = j && j.hooks;
    if (hooks && typeof hooks === "object" && !Array.isArray(hooks)) {
      for (const ev of Object.keys(hooks)) {
        if (Array.isArray(hooks[ev])) {
          hooks[ev] = hooks[ev].filter((e) => !(e && orch(e.command)));
        }
      }
    }
    fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n");
  ' "$f" 2>/dev/null && echo "  stripped orchestra hooks from $(basename "$f")" || true
}

# Remove bundle-matched subdirectories/files under a host dir (only what we copied).
_rm_bundle_dirs() {
  local dest="$1" srcset="$2" d
  [ -d "$srcset" ] || return 0
  for d in "$srcset"/*/; do [ -d "$d" ] && rm -rf "$dest/$(basename "$d")"; done
}

# Remove only source-mapped Kiro agent files. Flat <name>.json is current
# managed output; nested .md/.json paths are legacy installs. Unknown user
# files and their category directories are left in place.
_rm_kiro_agent_files() {
  local dest="$1" srcset="$2" a rel base
  [ -d "$srcset" ] || return 0
  for a in "$srcset"/*.md "$srcset"/*/*.md; do
    [ -f "$a" ] || continue
    rel="${a#"$srcset"/}"
    base="$(basename "${a%.md}")"
    case "$rel" in
      references/*)
        rm -f "$dest/$rel" "$dest/${rel%.md}.json"
        continue
        ;;
      */*)
        rm -f "$dest/$rel" "$dest/${rel%.md}.json"
        ;;
    esac
    rm -f "$dest/$base.json"
  done
}

uninstall_cursor() {
  echo "==> Uninstalling Orchestra from $CURSOR"
  rm -f "$CURSOR/hooks/"orchestra-*.js
  rm -rf "$CURSOR/hooks/lib" "$CURSOR/hooks/state"
  for a in "$BUNDLE/agents"/*.md; do [ -f "$a" ] && rm -f "$CURSOR/agents/$(basename "$a")"; done
  rm -rf "$CURSOR/agents/references"
  _rm_bundle_dirs "$CURSOR/agents" "$BUNDLE/agents"
  _rm_bundle_dirs "$CURSOR/skills" "$BUNDLE/skills"
  _rm_bundle_dirs "$CURSOR/skills-cursor" "$BUNDLE/skills-cursor"
  rm -f "$CURSOR/rules/orchestra-loop.mdc" "$CURSOR/ORCHESTRA.md"
  # shared ~/.agents/skills is device-level; torn down once by run_uninstall on
  # a full all-host uninstall (#26), never here so a scoped uninstall is safe.
  restore_backup "$CURSOR/hooks.json" || strip_orchestra_hooks "$CURSOR/hooks.json"
  for cf in cli-config.json permissions.json sandbox.json; do restore_backup "$CURSOR/$cf" || true; done
}


# Remove only orchestra hook groups from Kiro settings.json. The V3 merger
# preserves unrelated settings, so uninstall must preserve them too.
strip_kiro_settings_hooks() {
  local f="$1"
  [[ -f "$f" ]] || return 0
  command -v node >/dev/null 2>&1 || { echo "  WARN: node missing — could not strip $f"; return 1; }
  node -e '
    const fs = require("fs");
    const f = process.argv[1];
    let j;
    try { j = JSON.parse(fs.readFileSync(f, "utf8")); } catch { process.exit(0); }
    const orch = (c) => typeof c === "string" && /orchestra-[^"]*\.js/.test(c);
    const hooks = j && j.hooks;
    if (hooks && typeof hooks === "object" && !Array.isArray(hooks)) {
      for (const ev of Object.keys(hooks)) {
        if (!Array.isArray(hooks[ev])) continue;
        hooks[ev] = hooks[ev].filter((group) => {
          if (!group || !Array.isArray(group.hooks)) return true;
          if (group.hooks.length === 0) return true;
          const kept = group.hooks.filter((h) => !(h && orch(h.command)));
          if (kept.length === 0) return false;
          group.hooks = kept;
          return true;
        });
        if (hooks[ev].length === 0) delete hooks[ev];
      }
      if (Object.keys(hooks).length === 0) delete j.hooks;
    }
    fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n");
  ' "$f" 2>/dev/null && echo "  stripped orchestra hooks from $(basename "$f")" || true
}

uninstall_kiro() {
  echo "==> Uninstalling Orchestra from $KIRO"
  KIRO="${KIRO_CONFIG_DIR:-$HOME/.kiro}"
  rm -f "$KIRO/hooks/"orchestra-*.js
  rm -f "$KIRO/hooks/orchestra-hooks.json"
  rm -rf "$KIRO/hooks/lib"
  # Preserve hooks/state: it contains the user's runtime history, not just
  # orchestra-owned code. Removing it is a separate explicit choice.
  echo "  Preserved runtime state: $KIRO/hooks/state"
  # Root Markdown was only installed for root-level source agents. Nested
  # specialists must not remove a user-authored root file with the same name.
  for a in "$BUNDLE/agents"/*.md; do
    [ -f "$a" ] || continue
    rm -f "$KIRO/agents/$(basename "$a")"
  done
  # Current flat JSON plus source-mapped legacy nested files only. Never
  # recursively remove bundle-named category directories: they may contain
  # user-owned agents that the generator deliberately preserves.
  _rm_kiro_agent_files "$KIRO/agents" "$BUNDLE/agents"
  # Staging is fully orchestra-owned and rebuilt from the bundle on install.
  rm -rf "$KIRO/orchestra-agent-src"
  rm -f "$KIRO/.orchestra-managed-agents.json"
  _rm_bundle_dirs "$KIRO/skills" "$BUNDLE/skills"
  _rm_bundle_dirs "$KIRO/skills-cursor" "$BUNDLE/skills-cursor"
  rm -f "$KIRO/rules/orchestra-loop.mdc" "$KIRO/ORCHESTRA.md"
  restore_backup "$KIRO/hooks.json" || strip_orchestra_hooks "$KIRO/hooks.json"
  restore_backup "$KIRO/settings.json" || true
  strip_kiro_settings_hooks "$KIRO/settings.json"
  for cf in cli-config.json permissions.json sandbox.json; do restore_backup "$KIRO/$cf" || true; done
  rm -f "$KIRO/kiro.yaml"
  rm -f "$KIRO/crew/orchestra-crew.yaml"
  rmdir "$KIRO/crew" 2>/dev/null || true
}

uninstall_opencode() {
  echo "==> Uninstalling Orchestra from $OPENCODE"
  rm -f "$OPENCODE/hooks/"orchestra-*.js
  rm -rf "$OPENCODE/hooks/lib" "$OPENCODE/hooks/state" "$OPENCODE/state"
  for a in "$BUNDLE/opencode/agents"/*.md; do [ -f "$a" ] && rm -f "$OPENCODE/agents/$(basename "$a")"; done
  rm -rf "$OPENCODE/agents/references"
  _rm_bundle_dirs "$OPENCODE/agents" "$BUNDLE/opencode/agents"
  _rm_bundle_dirs "$OPENCODE/skills" "$BUNDLE/opencode/skills"
  rm -f "$OPENCODE/plugins/orchestra-"*.js
  # shared ~/.agents/skills is device-level; torn down once by run_uninstall on
  # a full all-host uninstall (#26), never here so a scoped uninstall is safe.
  restore_backup "$OPENCODE/opencode.json" || true
  # free-model weekly schedule (best-effort; manual fallback always printed)
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user disable --now pcore-free-models.timer >/dev/null 2>&1 || true
    systemctl --user stop pcore-free-models.service >/dev/null 2>&1 || true
  fi
  if command -v crontab >/dev/null 2>&1; then
    crontab -l 2>/dev/null | grep -v "update-free-models.sh" | crontab - 2>/dev/null || true
  fi
  echo "  NOTE: if a free-model timer unit or cron entry remains, remove it manually."
}

uninstall_qoder() {
  echo "==> Uninstalling Orchestra from $QODER"
  rm -f "$QODER/hooks/"orchestra-*.js
  rm -rf "$QODER/hooks/lib" "$QODER/hooks/state"
  if [ -d "$BUNDLE/qoder/agents" ]; then
    for a in "$BUNDLE/qoder/agents"/*.md; do [ -f "$a" ] && rm -f "$QODER/agents/$(basename "$a")"; done
  fi
  _rm_bundle_dirs "$QODER/agents" "$BUNDLE/qoder"
  rm -f "$QODER/agents/orchestra.md" "$QODER/agents/"orchestra-*.md
  _rm_bundle_dirs "$QODER/skills" "$BUNDLE/skills"
  rm -f "$QODER/ORCHESTRA.md"
  restore_backup "$QODER/settings.json" || strip_orchestra_hooks "$QODER/settings.json"
}

uninstall_claude() {
  echo "==> Uninstalling Orchestra from $CLAUDE"
  rm -f "$CLAUDE/hooks/"orchestra-*.js
  rm -rf "$CLAUDE/hooks/lib" "$CLAUDE/hooks/state"
  # remove only agents we shipped (never user-authored Claude agents)
  if [ -d "$BUNDLE/claude/agents" ]; then
    for a in "$BUNDLE/claude/agents"/*.md; do [ -f "$a" ] && rm -f "$CLAUDE/agents/$(basename "$a")"; done
  fi
  _rm_bundle_dirs "$CLAUDE/skills" "$BUNDLE/skills"
  rm -f "$CLAUDE/ORCHESTRA.md"
  # shared ~/.agents/skills is device-level; torn down once by run_uninstall on
  # a full all-host uninstall (#26), never here so a scoped uninstall is safe.
  restore_backup "$CLAUDE/settings.json" || strip_orchestra_hooks "$CLAUDE/settings.json"
}

uninstall_codex() {
  echo "==> Uninstalling Orchestra from $CODEX"
  # remove only TOML agents we shipped
  if [ -d "$BUNDLE/codex/agents" ]; then
    for a in "$BUNDLE/codex/agents"/*.toml; do [ -f "$a" ] && rm -f "$CODEX/agents/$(basename "$a")"; done
  fi
  rm -f "$CODEX/ORCHESTRA.md"
  # shared ~/.agents/skills is device-level; torn down once by run_uninstall on
  # a full all-host uninstall (#26), never here so a scoped uninstall is safe.
}

uninstall_project_bridge() {
  local target; target="$(_project_target)"
  echo "==> Removing project bridge from $target/.cursor"
  rm -f "$target/.cursor/hooks.json" "$target/.cursor/hooks/bridge.js"
}

uninstall_global_bin() {
  echo "==> Removing global helper scripts"
  rm -f "$HOME/.local/bin/setup-repo-scoping.sh" \
        "$HOME/.local/bin/opencode-maintenance.sh" \
        "$HOME/.local/bin/orchestra-studio"
  # global gitignore + excludesfile are left in place (may hold user entries).
}

run_uninstall() {
  echo "=========================================================================="
  echo " Orchestra Uninstaller"
  echo "=========================================================================="
  echo ""
  [[ "$INSTALL_CURSOR" -eq 1 ]] && uninstall_cursor
  [[ "$INSTALL_OPENCODE" -eq 1 ]] && uninstall_opencode
  [[ "$INSTALL_QODER" -eq 1 ]] && uninstall_qoder
  [[ "$INSTALL_CLAUDE" -eq 1 ]] && uninstall_claude
  [[ "$INSTALL_CODEX" -eq 1 ]] && uninstall_codex
  [[ "$INSTALL_KIRO" -eq 1 ]] && uninstall_kiro
  [[ "$INSTALL_PROJECT" -eq 1 ]] && uninstall_project_bridge
  if [[ "$INSTALL_STUDIO" -eq 1 ]]; then
    echo "==> Removing Studio service"
    bash "$ROOT/scripts/studio-service.sh" uninstall 2>/dev/null || true
  fi
  # #26: ~/.agents/skills is shared, device-level content (host-independent copy
  # from the bundle). Drop each entry only once NO remaining host install still
  # provides it, so a scoped single-host uninstall can't strand the other hosts,
  # while a full teardown still cleans up. (Codex reads the shared dir directly,
  # so it has no private skills dir to check here.)
  echo "==> Pruning shared Agent Skills no longer used by any host"
  for _sk in $_LINK_SKILLS; do
    _used=0
    for _d in "$CURSOR/skills" "$OPENCODE/skills" "$CLAUDE/skills" "$QODER/skills"; do
      [[ -d "$_d/$_sk" ]] && _used=1 && break
    done
    [[ "$_used" -eq 0 ]] && rm -rf "$AGENTS_SKILLS/$_sk"
  done
  uninstall_global_bin
  echo ""
  echo "============================================"
  echo " Orchestra uninstalled."
  echo " Restart the host app(s) to drop cached hooks/agents."
  echo "============================================"
}

###############################################################################
# Main
###############################################################################
if [[ "$UNINSTALL" -eq 1 ]]; then
  [[ "$DRY_RUN" -eq 1 ]] && echo "NOTE: --dry-run is ignored for --uninstall; changes apply now." || true
  run_uninstall
  exit 0
fi

# #21: real --dry-run preview. Counts directories and files that would be
# installed per host, plus the hook-merge preview, without writing anything.
dry_run_preview() {
  local host="$1" dest="$2" src_dir="$3" pattern="${4:-*.md}"
  local dirs=0 files=0
  [[ -d "$src_dir" ]] || { echo "  $host: $dest — source missing, skipped"; return 0; }
  # Directories that would be created under $dest
  while IFS= read -r -d '' d; do
    dirs=$((dirs + 1))
  done < <(find "$src_dir" -type d -print0 2>/dev/null)
  # Files that would be copied (matching pattern)
  while IFS= read -r -d '' f; do
    files=$((files + 1))
  done < <(find "$src_dir" -type f -name "$pattern" -print0 2>/dev/null)
  echo "  $host: $dest — would create $dirs dir(s), copy $files $pattern file(s)"
}

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "DRY RUN: Would install:"
  [[ "$INSTALL_CURSOR" -eq 1 ]] && echo "  - Cursor"
  [[ "$INSTALL_OPENCODE" -eq 1 ]] && echo "  - OpenCode"
  [[ "$INSTALL_QODER" -eq 1 ]] && echo "  - Qoder CLI"
  [[ "$INSTALL_CLAUDE" -eq 1 ]] && echo "  - Claude Code"
  [[ "$INSTALL_CODEX" -eq 1 ]] && echo "  - Codex CLI"
  [[ "$INSTALL_KIRO" -eq 1 ]] && echo "  - Kiro IDE"
  [[ "$INSTALL_PROJECT" -eq 1 ]] && echo "  - Project bridge"
  [[ "$INSTALL_MCP" -eq 1 ]] && echo "  - MCP server"
  [[ "$INSTALL_STUDIO" -eq 1 ]] && echo "  - Studio dashboard"
  echo ""
  echo "DRY RUN: Install preview (read-only, nothing written):"
  [[ "$INSTALL_CURSOR" -eq 1 ]] && dry_run_preview "Cursor" "$CURSOR" "$BUNDLE/agents" "*.md"
  [[ "$INSTALL_OPENCODE" -eq 1 ]] && dry_run_preview "OpenCode" "$OPENCODE/agents" "$BUNDLE/opencode/agents" "*.md"
  [[ "$INSTALL_QODER" -eq 1 ]] && dry_run_preview "Qoder CLI" "$QODER/agents" "$BUNDLE/qoder/agents" "*.md"
  [[ "$INSTALL_CLAUDE" -eq 1 ]] && dry_run_preview "Claude Code" "$CLAUDE/agents" "$BUNDLE/claude/agents" "*.md"
  [[ "$INSTALL_CODEX" -eq 1 ]] && dry_run_preview "Codex CLI" "$CODEX/agents" "$BUNDLE/codex/agents" "*.toml"
  [[ "$INSTALL_KIRO" -eq 1 ]] && dry_run_preview "Kiro IDE" "$KIRO/orchestra-agent-src" "$BUNDLE/agents" "*.md"
  [[ "$INSTALL_PROJECT" -eq 1 ]] && echo "  Project bridge: $PWD/.cursor — copy hooks.json + hooks/bridge.js"
  [[ "$INSTALL_MCP" -eq 1 ]] && echo "  MCP server: launcher written to each selected host's hooks/lib/"
  [[ "$INSTALL_STUDIO" -eq 1 ]] && echo "  Studio dashboard: build + dist to ~/.local/share/orchestra-studio/dist"
  echo ""
  echo "DRY RUN: Hook-merge preview (would merge into each host's hooks.json/settings.json):"
  [[ "$INSTALL_CURSOR" -eq 1 ]] && echo "  - Cursor:   hooks.json (dedup by command name)"
  [[ "$INSTALL_OPENCODE" -eq 1 ]] && echo "  - OpenCode: opencode.json (permission + agents; MCP secrets preserved)"
  [[ "$INSTALL_QODER" -eq 1 ]] && echo "  - Qoder CLI: settings.json (model/security/mcpServers preserved)"
  [[ "$INSTALL_CLAUDE" -eq 1 ]] && echo "  - Claude Code: settings.json (permissions/model/env/mcpServers preserved)"
  [[ "$INSTALL_KIRO" -eq 1 ]] && echo "  - Kiro IDE: hooks.json + settings.json (V3 PascalCase events)"
  # #23: preview the OpenCode CLI upgrade without installing. The helper's
  # --check contract isolates OpenCode/npm HOME, TMPDIR, XDG, config, state,
  # and cache writes under a temporary root that it removes before returning.
  if [[ "$INSTALL_OPENCODE" -eq 1 && "$SKIP_OPENCODE_UPGRADE" -eq 0 ]]; then
    echo ""
    echo "DRY RUN: OpenCode CLI upgrade preview:"
    bash "$ROOT/scripts/ensure-opencode-latest.sh" --check 2>&1 | sed 's/^/  /' || \
      echo "  (could not preview — offline, or opencode CLI / npm registry unreachable)"
  fi
  exit 0
fi

if [[ "$INSTALL_CURSOR" -eq 1 ]]; then
  install_cursor
fi

if [[ "$INSTALL_OPENCODE" -eq 1 ]]; then
  install_opencode
fi

if [[ "$INSTALL_QODER" -eq 1 ]]; then
  install_qoder
fi

if [[ "$INSTALL_CLAUDE" -eq 1 ]]; then
  install_claude
fi

if [[ "$INSTALL_CODEX" -eq 1 ]]; then
  install_codex
fi

if [[ "$INSTALL_KIRO" -eq 1 ]]; then
  install_kiro
fi

if [[ "$INSTALL_PROJECT" -eq 1 ]]; then
  install_project_bridge
fi

if [[ "$INSTALL_STUDIO" -eq 1 ]]; then
  install_studio
fi

# Repo scoping (always install — benefits all tools on the device)
install_scoping

# Health checks
if [[ "$INSTALL_CURSOR" -eq 1 ]]; then
  health_cursor
fi
if [[ "$INSTALL_OPENCODE" -eq 1 ]]; then
  health_opencode
fi
if [[ "$INSTALL_CLAUDE" -eq 1 ]]; then
  health_claude
fi
if [[ "$INSTALL_CODEX" -eq 1 ]]; then
  health_codex
fi
if [[ "$INSTALL_KIRO" -eq 1 ]]; then
  health_kiro
fi

echo ""
echo "============================================"
echo " Orchestra installed!"
echo ""
if [[ "$INSTALL_CURSOR" -eq 1 ]]; then
  echo "  Cursor global:   $CURSOR"
  echo "  Cursor hooks:    Settings → Hooks (restart Cursor IDE)"
  echo "  Cursor autonomy: permissions.json + sandbox.json + cli-config (merged)"
  echo "  Cursor Approvals: Settings → Agents → Approvals → Auto-review"
  echo "  Cursor test:     node $CURSOR/hooks/orchestra-health.js"
  echo "  Cursor status:   node $CURSOR/hooks/orchestra-enable.js status"
fi
if [[ "$INSTALL_OPENCODE" -eq 1 ]]; then
  echo "  OpenCode global: $OPENCODE"
  echo "  OpenCode tip:    opencode --auto  (session auto-approve; denies still bind)"
  echo "  OpenCode test:   node $OPENCODE/hooks/orchestra-health-opencode.js"
  echo "  Free models:     bash scripts/update-free-models.sh --refresh --apply (weekly via systemd/cron)"
fi
if [[ "$INSTALL_QODER" -eq 1 ]]; then
  echo "  Qoder global:    $QODER"
  echo "  Qoder hooks:     merged into $QODER/settings.json (SessionStart/UserPromptSubmit/SubagentStop/Stop)"
  echo "  Qoder test:      node $QODER/hooks/orchestra-enable.js status"
  echo "  Qoder tip:       qoder --agent orchestra  (conductor as session agent)"
fi
if [[ "$INSTALL_CLAUDE" -eq 1 ]]; then
  echo "  Claude global:   $CLAUDE"
  echo "  Claude hooks:    merged into $CLAUDE/settings.json (SessionStart/UserPromptSubmit/SubagentStop/Stop)"
  echo "  Claude test:     node scripts/health-claude.js --home $CLAUDE"
  echo "  Claude tip:      Agent tool with subagent_type=orchestra-planner"
fi
if [[ "$INSTALL_CODEX" -eq 1 ]]; then
  echo "  Codex global:    $CODEX"
  echo "  Codex test:      node scripts/health-codex.js --home $CODEX"
  echo "  Codex tip:       spawn_agent with agent_type=orchestra-planner"
fi
if [[ "$INSTALL_KIRO" -eq 1 ]]; then
  echo "  Kiro global:     $KIRO"
  echo "  Kiro agents:     $KIRO/agents/*.json (flat V3 + permissions.rules)"
  echo "  Kiro hooks:      $KIRO/hooks/orchestra-hooks.json (standalone; restart Kiro IDE)"
  echo "  Kiro autonomy:   flat V3 agents + permissions.rules + standalone hooks (Approve for me is account/Region controlled)"
  echo "  Kiro test:       node $KIRO/hooks/orchestra-health.js"
fi
if [[ "$INSTALL_MCP" -eq 1 ]]; then
  echo "  MCP server:     hooks/lib/mcp-server.js launcher -> $ROOT (SDK resolves from clone)"
fi
if [[ "$INSTALL_STUDIO" -eq 1 ]]; then
  echo "  Studio dashboard: ~/.local/bin/orchestra-studio (starts on http://localhost:3110)"
fi
echo "  Repo scoping:    ~/.local/bin/setup-repo-scoping.sh (run on any repo)"
[[ "$INSTALL_OPENCODE" -eq 1 ]] && echo "  Maintenance:    ~/.local/bin/opencode-maintenance.sh --apply (clean DB/logs)"
echo "  Global gitignore: ~/.config/git/ignore (node_modules, vendor, venv, caches)"
echo ""
echo "  Docs: docs/autonomous-workflow.md · docs/orchestra-cross-platform.md"
echo "  Restart the host app (Cursor, OpenCode, Qoder, Claude Code, Codex) after install."
echo "============================================"
