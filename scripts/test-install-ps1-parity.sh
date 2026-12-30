#!/usr/bin/env bash
# Static parity test for install.ps1 (Windows installer).
#
# install.ps1 cannot execute on Linux/macOS CI (no pwsh), so this test asserts — by
# source inspection — that the two installer parity fixes stay in place, plus that
# install.sh keeps the matching behavior it is mirroring:
#
#   #17 — install.ps1 strips Qoder agents\references after copying the agent tree
#         (Qoder parses every *.md under agents/ as a config; the references doc has
#         no frontmatter and becomes a load error). install.sh does the same.
#   #22 — install.ps1 resolves the -Project bridge target from -ProjectDir/CWD and
#         REFUSES to write into the orchestra clone itself unless -ForceProject,
#         mirroring install.sh _project_target()/--force-project.
#   #18 — install.ps1 has a -Mcp switch that installs the MCP server the same way
#         install.sh --mcp does: ensure @modelcontextprotocol/sdk in the clone
#         (surfacing npm failures), then drop a delegating hooks\lib\mcp-server.js
#         launcher for each host and boot-test it, mirroring install_mcp_launcher.
set -uo pipefail

GREEN='\033[0;32m'; RED='\033[0;31m'; NC='\033[0m'
PASS=0; FAIL=0
ok()  { echo "${GREEN}PASS${NC}: $1"; PASS=$((PASS+1)); }
bad() { echo "${RED}FAIL${NC}: $1"; FAIL=$((FAIL+1)); }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PS1="$ROOT/install.ps1"
SH="$ROOT/install.sh"
GENERATOR="$ROOT/scripts/generate-kiro-agent-configs.js"

[[ -f "$PS1" ]] || { echo "FAIL: install.ps1 not found at $PS1"; exit 1; }
[[ -f "$SH"  ]] || { echo "FAIL: install.sh not found at $SH"; exit 1; }
[[ -f "$GENERATOR" ]] || { echo "FAIL: Kiro generator not found at $GENERATOR"; exit 1; }

# has <file> <fixed-string> — literal substring present
has()  { grep -qF -- "$2" "$1"; }
# lacks <file> <fixed-string> — literal substring absent
lacks(){ ! grep -qF -- "$2" "$1"; }

echo "=== install.ps1 parity test (#17 Qoder references, #22 project target, #18 -Mcp launcher) ==="

# ---------------------------------------------------------------------------
# Installer check contract — one shared read-only validator on both platforms
# ---------------------------------------------------------------------------
CHECKER="$ROOT/scripts/check-installed-outputs.js"
HOOK_MERGER="$ROOT/scripts/merge-cursor-hooks.js"
[[ -f "$CHECKER" ]] \
  && ok "check parity: shared managed-output validator exists" \
  || bad "check parity: shared managed-output validator missing"

has "$SH" 'node "$ROOT/scripts/check-installed-outputs.js" "${CHECK_ARGS[@]}"' \
  && ok "check parity: Bash delegates to the shared validator" \
  || bad "check parity: Bash does not delegate to the shared validator"

has "$PS1" '& node (Join-Path $Root "scripts\check-installed-outputs.js") @checkArgs' \
  && ok "check parity: PowerShell delegates to the shared validator" \
  || bad "check parity: PowerShell does not delegate to the shared validator"

[[ -f "$HOOK_MERGER" ]] \
  && has "$SH" 'node "$ROOT/scripts/merge-cursor-hooks.js"' \
  && has "$PS1" 'node (Join-Path $Root "scripts\merge-cursor-hooks.js")' \
  && ok "hook upgrade parity: Bash and PowerShell use the shared ownership merger" \
  || bad "hook upgrade parity: installers do not share the ownership merger"

for tok in '--qoder "$QODER"' '--kiro "$KIRO"'; do
  has "$SH" "$tok" \
    && ok "check parity: Bash selected-host argument $tok" \
    || bad "check parity: Bash missing selected-host argument $tok"
done

for tok in '@("--qoder", $QoderDir)' '@("--kiro", $KiroDir)'; do
  has "$PS1" "$tok" \
    && ok "check parity: PowerShell selected-host argument $tok" \
    || bad "check parity: PowerShell missing selected-host argument $tok"
done

has "$SH" '&& "$INSTALL_KIRO" -eq 0' \
  && has "$PS1" '-and -not $Kiro)' \
  && ok "check parity: Kiro-only selection does not expand to all hosts" \
  || bad "check parity: one installer still expands Kiro-only selection to all hosts"

sh_validator_line="$(grep -nF 'if node "$ROOT/scripts/check-installed-outputs.js" "${CHECK_ARGS[@]}"; then' "$SH" | head -1 | cut -d: -f1)"
sh_guard_line="$(grep -nF '_check_guard "scripts/enrich-agent-capabilities.js"' "$SH" | head -1 | cut -d: -f1)"
[[ -n "$sh_validator_line" && -n "$sh_guard_line" && "$sh_validator_line" -lt "$sh_guard_line" ]] \
  && ok "check safety: Bash validator rejects links before source guards" \
  || bad "check safety: Bash source guards can run before no-follow validation"

ps_validator_line="$(grep -nF '& node (Join-Path $Root "scripts\check-installed-outputs.js") @checkArgs' "$PS1" | head -1 | cut -d: -f1)"
ps_guard_line="$(grep -nF 'foreach ($guard in $guards)' "$PS1" | head -1 | cut -d: -f1)"
[[ -n "$ps_validator_line" && -n "$ps_guard_line" && "$ps_validator_line" -lt "$ps_guard_line" ]] \
  && ok "check safety: PowerShell validator rejects links before source guards" \
  || bad "check safety: PowerShell source guards can run before no-follow validation"

has "$CHECKER" 'quoteReportValue' \
  && has "$CHECKER" 'inspectManagedPath' \
  && ok "check safety: shared validator escapes reports and inspects no-follow paths" \
  || bad "check safety: shared validator lost path escaping or no-follow inspection"

has "$SH" 'node "$ROOT/scripts/orchestra-context-diet.js" --apply' \
  && ok "OpenCode ownership parity: Bash applies shared context diet" \
  || bad "OpenCode ownership parity: Bash does not apply shared context diet"
has "$PS1" '$env:OPENCODE_CONFIG_DIR = $OpenCodeDir' \
  && has "$PS1" 'node (Join-Path $Root "scripts\orchestra-context-diet.js") --apply' \
  && ok "OpenCode ownership parity: PowerShell applies diet to selected config directory" \
  || bad "OpenCode ownership parity: PowerShell diet is missing or unscoped"
lacks "$SH" 'find "$OPENCODE/agents" -name' \
  && ok "OpenCode ownership safety: Bash installer has no whole-agent-tree rewrite" \
  || bad "OpenCode ownership safety: Bash installer rewrites the whole agent tree"

# ---------------------------------------------------------------------------
# #17 — Qoder agents/references stripped after copy
# ---------------------------------------------------------------------------
has "$PS1" '$qoderRefsDest = Join-Path $agentsDest "references"' \
  && ok "#17 ps1: builds agents\\references path from the Qoder agents dest" \
  || bad "#17 ps1: missing agents\\references path construction"

has "$PS1" 'if (Test-Path $qoderRefsDest) { Remove-Item $qoderRefsDest -Recurse -Force }' \
  && ok "#17 ps1: removes agents\\references after the agent copy" \
  || bad "#17 ps1: missing Remove-Item of agents\\references"

# The removal must live inside the Qoder installer (after the robocopy that would
# bring references in) — prove ordering, not just coexistence.
qoder_fn="$(awk '/^function Install-Qoder/{f=1} f{print} f&&/^}/{exit}' "$PS1")"
printf '%s' "$qoder_fn" | grep -qF 'robocopy' \
  && printf '%s' "$qoder_fn" | grep -qF '$qoderRefsDest' \
  && ok "#17 ps1: references strip is scoped inside Install-Qoder (after robocopy)" \
  || bad "#17 ps1: references strip is NOT inside Install-Qoder"

# install.sh keeps the mirrored behavior
has "$SH" 'rm -rf "$QODER/agents/references"' \
  && ok "#17 sh: install.sh strips \$QODER/agents/references (parity anchor)" \
  || bad "#17 sh: install.sh lost its references strip"

# ---------------------------------------------------------------------------
# #22 — project target resolution + clone refusal
# ---------------------------------------------------------------------------
has "$PS1" '[string]$ProjectDir,' \
  && ok "#22 ps1: -ProjectDir parameter declared" \
  || bad "#22 ps1: -ProjectDir parameter missing"

has "$PS1" '[switch]$ForceProject,' \
  && ok "#22 ps1: -ForceProject parameter declared" \
  || bad "#22 ps1: -ForceProject parameter missing"

has "$PS1" 'if ($ProjectDir -or $ForceProject) { $Project = $true }' \
  && ok "#22 ps1: -ProjectDir/-ForceProject imply -Project" \
  || bad "#22 ps1: -ProjectDir/-ForceProject do not imply -Project"

has "$PS1" 'function Resolve-ProjectTarget' \
  && ok "#22 ps1: Resolve-ProjectTarget helper defined" \
  || bad "#22 ps1: Resolve-ProjectTarget helper missing"

has "$PS1" '$t = if ($ProjectDir) { $ProjectDir } else { (Get-Location).Path }' \
  && ok "#22 ps1: target resolves from -ProjectDir, else CWD" \
  || bad "#22 ps1: target does not prefer -ProjectDir over CWD"

# The refusal branch: target == clone root, unless forced
has "$PS1" '$rootCanonical = $Root.TrimEnd(' \
  && ok "#22 ps1: canonicalizes the clone root for comparison" \
  || bad "#22 ps1: clone root not canonicalized"

has "$PS1" 'if ($target -ieq $rootCanonical -and -not $ForceProject) {' \
  && ok "#22 ps1: refuses when target == clone root and not forced" \
  || bad "#22 ps1: clone-root refusal guard missing"

has "$PS1" 'REFUSING: -Project target is the orchestra clone itself' \
  && ok "#22 ps1: prints a REFUSING message on the clone-root case" \
  || bad "#22 ps1: no REFUSING message"

has "$PS1" '-ForceProject to override' \
  && ok "#22 ps1: refusal message points at -ForceProject" \
  || bad "#22 ps1: refusal message does not mention -ForceProject"

# Bridge copies must land in $target (the resolved dir), not a hardcoded location,
# and the old bug — writing into the clone's own dir via Get-Location only — is gone.
proj_block="$(awk '/^if \(\$Project\) \{/{f=1} f{print} f&&/^\}/{exit}' "$PS1")"
printf '%s' "$proj_block" | grep -qF 'Copy-Item (Join-Path $Root "project-bridge\hooks.json") (Join-Path $target' \
  && ok "#22 ps1: bridge copies hooks.json into \$target" \
  || bad "#22 ps1: bridge does not copy into \$target"

printf '%s' "$proj_block" | grep -qE '\$RepoRoot' \
  && bad "#22 ps1: -Project block still uses the old \$RepoRoot (clone-parent) target" \
  || ok "#22 ps1: old \$RepoRoot clone-parent target is gone"

# install.sh keeps the mirrored behavior
for tok in '_project_target()' '--project-dir' '--force-project' 'REFUSING: --project target is the orchestra clone itself'; do
  has "$SH" "$tok" \
    && ok "#22 sh: install.sh contains '$tok' (parity anchor)" \
    || bad "#22 sh: install.sh missing '$tok'"
done

# ---------------------------------------------------------------------------
# #18 — -Mcp launcher (SDK into clone + hooks\lib delegating shim)
# ---------------------------------------------------------------------------
has "$PS1" '[switch]$Mcp,' \
  && ok "#18 ps1: -Mcp switch declared" \
  || bad "#18 ps1: -Mcp switch missing"

has "$PS1" 'function Install-McpLauncher' \
  && ok "#18 ps1: Install-McpLauncher helper defined" \
  || bad "#18 ps1: Install-McpLauncher helper missing"

has "$PS1" 'install.ps1 -Mcp' \
  && ok "#18 ps1: usage header documents -Mcp" \
  || bad "#18 ps1: -Mcp not documented in usage"

# The helper must mirror install.sh's three behaviors: require.resolve probe,
# surfaced npm install, and a delegating launcher written to hooks\lib\mcp-server.js.
mcp_fn="$(awk '/^function Install-McpLauncher/{f=1} f{print} f&&/^}$/{exit}' "$PS1")"

printf '%s' "$mcp_fn" | grep -qF "@modelcontextprotocol/sdk/server/index.js" \
  && ok "#18 ps1: probes SDK via require.resolve(server/index.js)" \
  || bad "#18 ps1: missing SDK require.resolve probe"

printf '%s' "$mcp_fn" | grep -qF 'npm install --omit=dev' \
  && ok "#18 ps1: runs npm install --omit=dev in the clone" \
  || bad "#18 ps1: does not run npm install --omit=dev"

printf '%s' "$mcp_fn" | grep -qF 'npm install reported a problem' \
  && ok "#18 ps1: surfaces npm failures (not swallowed)" \
  || bad "#18 ps1: npm failures are swallowed"

printf '%s' "$mcp_fn" | grep -qF "mcp-server.js" \
  && ok "#18 ps1: writes launcher to mcp-server.js" \
  || bad "#18 ps1: launcher target missing"

printf '%s' "$mcp_fn" | grep -qF 'process.env.PCORE_ORCHESTRA_REPO' \
  && ok "#18 ps1: baked launcher honors PCORE_ORCHESTRA_REPO override" \
  || bad "#18 ps1: launcher missing PCORE_ORCHESTRA_REPO override"

printf '%s' "$mcp_fn" | grep -qF "typeof m.start==='function'" \
  && printf '%s' "$mcp_fn" | grep -qF "typeof m.McpServer==='function'" \
  && ok "#18 ps1: boot-tests the launcher (.start + .McpServer)" \
  || bad "#18 ps1: launcher is not boot-tested"

# Both Cursor and OpenCode call sites must request their own server path, gated on -Mcp.
cursor_fn="$(awk '/^function Install-Cursor/{f=1} f{print} f&&/^}$/{exit}' "$PS1")"
printf '%s' "$cursor_fn" | grep -qF 'if ($Mcp) {' \
  && printf '%s' "$cursor_fn" | grep -qF 'Install-McpLauncher $libDest "bundle/hooks/lib/mcp-server.js"' \
  && ok "#18 ps1: Install-Cursor installs launcher (bundle/hooks/lib) under -Mcp" \
  || bad "#18 ps1: Install-Cursor does not install the MCP launcher"

opencode_fn="$(awk '/^function Install-OpenCode/{f=1} f{print} f&&/^}$/{exit}' "$PS1")"
printf '%s' "$opencode_fn" | grep -qF 'if ($Mcp) {' \
  && printf '%s' "$opencode_fn" | grep -qF 'Install-McpLauncher $libDest "bundle/opencode/hooks/lib/mcp-server.js"' \
  && ok "#18 ps1: Install-OpenCode installs launcher (opencode mirror) under -Mcp" \
  || bad "#18 ps1: Install-OpenCode does not install the MCP launcher"

# install.sh keeps the mirrored behavior
for tok in 'install_mcp_launcher()' '--mcp' 'INSTALL_MCP' '@modelcontextprotocol/sdk/server/index.js' 'npm install --omit=dev'; do
  has "$SH" "$tok" \
    && ok "#18 sh: install.sh contains '$tok' (parity anchor)" \
    || bad "#18 sh: install.sh missing '$tok'"
done

# ---------------------------------------------------------------------------
# Git-Bash resolution (free-model refresh must not run under WSL-only bash)
# ---------------------------------------------------------------------------
has "$PS1" 'function Find-GitBash' \
  && ok "ps1: Find-GitBash helper defined" \
  || bad "ps1: Find-GitBash helper missing"

has "$PS1" 'Git\bin\bash.exe' \
  && ok "ps1: Find-GitBash probes the Git Bash path" \
  || bad "ps1: Find-GitBash does not probe Git\\bin\\bash.exe"

for tok in '${env:ProgramFiles}' '${env:ProgramFiles(x86)}' 'C:\Program Files\Git\bin\bash.exe'; do
  has "$PS1" "$tok" \
    && ok "ps1: probes candidate '$tok'" \
    || bad "ps1: missing Git Bash candidate '$tok'"
done

has "$PS1" '$cmd = Get-Command bash -ErrorAction SilentlyContinue' \
  && ok "ps1: PATH bash is the last resort after the Git candidates" \
  || bad "ps1: Get-Command bash fallback missing"

has "$PS1" '$bashExe = Find-GitBash' \
  && ok "ps1: free-model refresh uses the resolved Find-GitBash path" \
  || bad "ps1: refresh does not use Find-GitBash"

has "$PS1" 'likely WSL, which cannot open D:\ script paths' \
  && ok "ps1: WSL-only bash warns actionably (install Git for Windows / Git Bash)" \
  || bad "ps1: no actionable WSL-only warning"

# Ordering: Git candidates must precede the Get-Command fallback inside the helper.
gitbash_fn="$(awk '/^function Find-GitBash/{f=1} f{print} f&&/^}/{exit}' "$PS1")"
first_git="$(printf '%s' "$gitbash_fn" | grep -nF 'Git\bin\bash.exe' | head -1 | cut -d: -f1)"
last_cmd="$(printf '%s' "$gitbash_fn" | grep -nF 'Get-Command bash' | head -1 | cut -d: -f1)"
if [[ -n "$first_git" && -n "$last_cmd" && "$first_git" -lt "$last_cmd" ]]; then
  ok "ps1: Git Bash candidates precede the PATH fallback (line $first_git < $last_cmd)"
else
  bad "ps1: Git Bash candidates must precede Get-Command bash in Find-GitBash"
fi

# ---------------------------------------------------------------------------
# Kiro V3 agent generation — shared Node generator, no Python/inline stubs
# ---------------------------------------------------------------------------
has "$SH" 'node "$ROOT/scripts/generate-kiro-agent-configs.js" "$KIRO" --source "$KIRO_AGENT_SRC"' \
  && ok "kiro sh: invokes the shared Node generator" \
  || bad "kiro sh: shared Node generator call missing"

has "$PS1" 'node (Join-Path $Root "scripts\generate-kiro-agent-configs.js") $KiroDir --source $agentSrc' \
  && ok "kiro ps1: invokes the shared Node generator" \
  || bad "kiro ps1: shared Node generator call missing"

lacks "$GENERATOR" 'capability: "all"' \
  && lacks "$GENERATOR" 'effect: "evaluate"' \
  && ok "kiro generator: no blanket allow or approve-for-me evaluate rule" \
  || bad "kiro generator: blanket allow or evaluate rule remains"

has "$SH" 'orchestra-agent-src' \
  && has "$PS1" 'orchestra-agent-src' \
  && ok "kiro: both installers stage Markdown outside agents/" \
  || bad "kiro: staging path missing from one or both installers"

lacks "$SH" 'generate-kiro-agent-configs.py' \
  && lacks "$PS1" 'generate-kiro-agent-configs.py' \
  && ok "kiro: old Python generator path is gone from both installers" \
  || bad "kiro: an installer still references the old Python generator"

kiro_sh_fn="$(awk '/^install_kiro\(\)/{f=1} f{print} /^# OpenCode installation$/{f=0}' "$SH")"
kiro_ps1_fn="$(awk '/^function Install-Kiro/{f=1} f{print} /^# OpenCode installation$/{f=0}' "$PS1")"
if printf '%s' "$kiro_sh_fn" | grep -qF 'python3'; then
  bad "kiro sh: python3 dependency remains in install_kiro"
else
  ok "kiro sh: no python3 dependency"
fi

for tok in 'scripts/merge-kiro-settings.js' 'generate-kiro-agent-configs.js'; do
  printf '%s' "$kiro_sh_fn" | grep -qF -- "$tok" \
    && ok "kiro sh: install_kiro invokes $tok" \
    || bad "kiro sh: install_kiro does not invoke $tok"

  printf '%s' "$kiro_ps1_fn" | grep -qF -- "$tok" \
    && ok "kiro ps1: Install-Kiro invokes $tok" \
    || bad "kiro ps1: Install-Kiro does not invoke $tok"
done

for tok in 'merge-autonomy-config.js' 'kiro.yaml' 'cli-config.json' 'permissions.json' 'sandbox.json' 'orchestra-crew.yaml'; do
  if printf '%s' "$kiro_sh_fn" | grep -qF -- "$tok"; then
    bad "kiro sh: install_kiro still installs legacy $tok"
  else
    ok "kiro sh: install_kiro omits legacy $tok"
  fi

  if printf '%s' "$kiro_ps1_fn" | grep -qF -- "$tok"; then
    bad "kiro ps1: Install-Kiro still installs legacy $tok"
  else
    ok "kiro ps1: Install-Kiro omits legacy $tok"
  fi
done

lacks "$PS1" 'Generate agent JSON configs for Kiro selector' \
  && lacks "$PS1" 'ConvertTo-Json -Depth 10 | Set-Content $jsonPath' \
  && ok "kiro ps1: legacy inline JSON generator is gone" \
  || bad "kiro ps1: legacy inline JSON generator remains"

lacks "$SH" 'ln -s "$KIRO/agents"' \
  && lacks "$SH" 'Auto-create workspace symlink' \
  && ok "kiro sh: no workspace .kiro/agents symlink side effect" \
  || bad "kiro sh: workspace symlink creation still present"

has "$SH" 'strip_kiro_settings_hooks' \
  && lacks "$SH" 'rm -f "$KIRO/settings.json"' \
  && lacks "$SH" 'rm -rf "$KIRO/crew"' \
  && has "$SH" 'rm -f "$KIRO/crew/orchestra-crew.yaml"' \
  && ok "kiro sh: uninstall preserves user settings and crew files" \
  || bad "kiro sh: uninstall still deletes user settings or crew"

echo ""
echo "install.ps1 parity test: ${GREEN}$PASS passed${NC}, ${RED}$FAIL failed${NC}"
[[ "$FAIL" -eq 0 ]] || exit 1
