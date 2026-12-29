# P-Core Orchestra

## Overview

P-Core Orchestra is a portable, ambient multi-agent workflow for **Cursor**, **OpenCode CLI**, **Qoder CLI**, and **Kiro**. It chains four specialized subagents — planner, implementer, verifier, reviewer — on build/fix/refactor prompts. Cursor/Qoder start ambiently through hooks, OpenCode uses its `orchestra` default conductor, and Kiro uses the global `orchestra` V3 custom agent with native `invoke_sub_agent` / `subagent/<name>` dispatch. It integrates the **Six-File Context Methodology** so target projects with a `context/` folder give agents stable product, architecture, and workflow grounding across sessions.

## Goals

1. Auto-run plan → implement → verify → review on implementation prompts (ambient mode ON by default).
2. Adaptive routing: default **core** 4-phase loop; **enterprise** SDLC for `/enterprise` or high-complexity signals; short/informal goals still start **core** with planner context inference (no clarify block).
3. Install globally to `~/.cursor/` from one repo, usable on any machine (Windows, macOS, Linux).
4. Bootstrap six-file `context/` + `AGENTS.md` in any project via `scripts/init-context.sh`.
5. Inject project context into hooks when `context/` exists in the open workspace.
6. Stay opt-out friendly: `no orchestra`, `disable orchestra`, `/orchestra stop`.

## Core User Flow

1. Developer clones `pcore-orchestra` and runs `install.sh` (or `install.ps1`).
2. Developer restarts the host — Cursor, OpenCode desktop/CLI, Qoder session, Kiro IDE/CLI, Claude Code, or Codex — so hooks, plugins, and agent configs load.
3. Developer opens any project; optionally runs `init-context.sh` to add six context files.
4. Developer asks "fix the login bug" — Cursor/Qoder ambient hooks or the OpenCode conductor starts the planner. On Kiro, the developer starts the global `orchestra` custom agent (`kiro-cli chat --agent orchestra "…"`), which invokes `subagent/orchestra-planner` natively. User-facing work follows **Design First**: PRD → Draft UI → visual + flow confirmation → code, with no implementation before the UI draft is signed off.
5. Cursor/Qoder hooks chain implementer → verifier → reviewer on `subagentStop`. OpenCode and Kiro conductors invoke native subagents after each result; Kiro uses `invoke_sub_agent` / `subagent/<name>`, while `SubagentStop` only normalizes/bookkeeps and may return `decision:"block"` + `reason` to continue the same subagent.
6. `FIX_REQUIRED` loops back to implementer on every host. On completion, `progress-tracker.md` in the target project should be updated (implementer responsibility).

## Features

### Orchestration

- Ambient prompt classification (implement verbs, multistep, explicit `/orchestra`).
- Phase state in `<host-hooks>/state/orchestra.json` (`~/.cursor/`, `~/.config/opencode/`, or `~/.qoder/`; `PCORE_STATE_DIR` overrides).
- Subagent chaining via the host's native contract: Cursor/Qoder `subagentStop` follow-ups; OpenCode `subagent`; Kiro conductor `invoke_sub_agent` / per-agent `subagent/<name>` with hooks limited to normalization, bookkeeping, and block/resume.
- Kiro permission and autonomy boundaries: generated flat V3 agents use scoped `permissions.rules` with no `all`/`allow` baseline or injected `evaluate`; explicit workspace reads, writer/conductor-bridge writes, local shell allows, approval-gated installs/network/push/deploy/system changes, secret/destructive-command denies, web research allows, and MCP ask. Source `readonly`/`edit: deny` (no `write` selector + `fs_write` deny), subagent permission `match` values are bare names, and SubagentStop matchers cover all 7-stage entry/approval agents. Fresh installs no longer write legacy Kiro YAML/CLI/permissions/sandbox/crew config. Kiro alone controls **Approve for me** availability by account/Region; the supported local path is the generated `orchestra` agent with **Accept file changes** (formerly Autopilot) or **Supervised**, with generated `permissions.rules` retaining tool restrictions. Install/uninstall/generate do not create workspace symlinks or delete user settings, custom crew files, runtime state, or nested-only root Markdown.
- Max iteration guard (default 8).
- **Project-type specialist routing**: medium/complex core loops auto-insert the type's missing specialists (product-owner, product-manager, ui-ux-designer, project-manager, architect, type engineers/testers/reviewers) into the plan→implement→verify→review spine based on `project.yaml` `type`. The `ai-agent` type routes design to product-owner → prompt-engineer, planning to project-manager, implement to ml-engineer + backend-engineer, verify to qa-engineer + model-evaluator, and review to code-reviewer + ai-safety-engineer; its SDLC template is `templates/architectures/29-ai-agent-sdlc.md`.
- **Corporate tier**: large org / multi-team / program / portfolio signals escalate to coordination + governance agents (agent-selector, project-type-classifier, workflow-orchestrator, per-track scrum-master/project-manager, governance committee, corporate close).
- **Hard production checklist gate**: `ORCHESTRA_COMPLETE` is blocked until all production-readiness items pass — required quality gates green (build/tests/lint/security/reviewer-approval/docs-updated/memory-updated), security scan clean, progress-tracker referenced/updated, six-file context present. Enforced by `evaluateProductionChecklist` in `orchestra-quality-gate.js`, recorded as the `production-checklist` quality gate (invariant 24, fail closed).
- **Registry-gate tool-surface access control**: tool access restrictions are enforced by a descriptor flag (`saleOnly`) on tool registration + a single-preset gate key in `checkPermissions`, keyed by slug with no role escape. The dispatch layer (`executeTools`, `getJsonSchemas`) is never edited for access control; the system prompt is aligned to the actual tool surface. Reference: a sibling project's product-search tools marked `saleOnly: true`, removed from general context (absent, not refusal-guarded).
- **Studio dashboard**: Separate read-only React/Vite app (`studio/`) that visualizes WorkItems, conductor runs, gate evidence, human reviews, and token usage. Discovers global and worktree-partitioned state directories. Installs via `install.sh --studio`, launches via `orchestra-studio` (serves on http://localhost:3110).

### Team sessions

- Named cross-CLI slots (`team/member/slug/sessionId`) with discussion, wake, and done-report channels.
- **Auto-activation**: claiming with `--server-url` / `PCORE_OPENCODE_SERVER_URL` makes durable posts and wakes activate each eligible recipient's OpenCode session once via synthetic input (sender excluded, stale/URL-less skipped, at-most-once dedupe, audit trail, fail-open). `PCORE_TEAM_ACTIVATE=0` disables it; the WS watch client remains the manual fallback. See `docs/team-auto-activation.md`.

### Context integration

- Detect `context/` six files in workspace roots at session start.
- Inject read order into agent context (matches AGENTS.md entry point).
- Planner/implementer/verifier/reviewer agents mandate context reads when present.
- Blank templates from JavaScript Mastery Six-File Context Methodology in `templates/context/`.
- **Hybrid memory recall**: completed goals are indexed twice — a JSON inverted index and a SQLite FTS5 mirror (`node:sqlite`, no native deps) — and fused by reciprocal rank fusion. The FTS side is best-effort: absent `node:sqlite`, an unwritable state dir, or `PCORE_FTS_DISABLE=1` degrades silently to JSON-only.

### Distribution

- `install.sh` / `install.ps1` — global install (Cursor, OpenCode, Qoder, **Kiro**, Claude Code, Codex), optional `--project` bridge. Kiro stages Markdown under `~/.kiro/orchestra-agent-src/`, generates flat V3 `~/.kiro/agents/<name>.json` with `permissions.rules`, and writes `~/.kiro/hooks/orchestra-hooks.json` plus the legacy `settings.json` compatibility merge. It does not install the obsolete Kiro YAML/CLI/permissions/sandbox/crew files; **Approve for me** is a Kiro account/Region service entitlement, not an Orchestra-controlled setting.
- `project-bridge/` — repo-local `.cursor/hooks.json` delegating to global hooks.
- `scripts/init-context.sh` / `init-context.ps1` — scaffold context in target repos.

### Cross-tool repo scoping

- `scripts/setup-repo-scoping.sh` — auto-detects single-repo vs monorepo, generates `.ignore` + `.cursorignore`.
- `install.sh` auto-installs scoping to `~/.local/bin/` + global gitignore on any device.
- Prevents AI tools (OpenCode, Cursor, ripgrep, fd, ag) from scanning `node_modules/`, `vendor/`, `venv/`, caches.
- `scripts/opencode-maintenance.sh` — DB/log/snapshot housekeeping (dry-run/apply/vacuum).

## Scope

### In Scope

- Hooks, subagents, skills, and rules for Cursor, OpenCode CLI, Qoder CLI, and Kiro IDE.
- Node.js hook scripts and Kiro agent generation (no Python runtime dependency). Python 3 remains optional only for unrelated UI/design skill scripts such as `ui-ux-pro-max` `search.py`.
- Six-file context templates and bootstrap scripts.
- Local read-only Studio dashboard (`server/` + `studio/`).
- Documentation for install, usage, uninstall.

### Out of Scope

- Cursor product internals or undocumented APIs.
- Hosting a multi-tenant web service (Studio runs on localhost and only reads hook state).
- Replacing project-specific CI/CD or test runners.
- Bundling LLM API keys or cloud agent infrastructure.

## Success Criteria

1. `node ~/.cursor/hooks/orchestra-health.js` passes on a fresh install.
2. User-facing orchestrations follow Design First: PRD approved, UI draft drawn and confirmed visually, then code — verified by the reviewer before ORCHESTRA_COMPLETE.
2. A build/fix prompt auto-launches `orchestra-planner` without `/orchestra` in Cursor, OpenCode, and Qoder. In Kiro, starting the global `orchestra` custom agent invokes `subagent/orchestra-planner` and then the native implementer → verifier → reviewer chain; hooks do not synthesize Cursor Task/Qoder Agent JSON.
3. `init-context.sh <dir>` creates six files + `AGENTS.md` without overwriting existing files.
4. Opening a project with `context/` injects six-file read instructions at session start.
5. Standalone git repo installs independently of any sibling project.

---

## Agent Tool Access

All agents in this repo have **full tool access** (not readonly):
- Read, Write, Shell/Bash, Web Search, Web Fetch, Subagent — all ✅ Full
- Core orchestra agents: planner, implementer, verifier, reviewer — all have full tool access
- No agent is limited to readonly

---

## 7-Phase SDLC — Full Agent Tool Access

All SDLC agents have **full tool access** (not readonly):

| Phase | Agents |
|-------|--------|
| PLAN | ai-trigger, product-owner, architect |
| DESIGN (Design First) | PRD → Draft UI → confirm → code; architect, tech-lead |
| BUILD | coding-agent, engineer |
| TEST | qa-agent, auto-retry |
| REVIEW | review-agent |
| DEPLOY | release-agent, release-manager |
| OPERATE | sre-agent, sre-agent-2, on-call-engineer |

No agent is limited to readonly. All 14 SDLC agents can read, write, execute, search, and fetch autonomously.

---

## NVIDIA Provider Proxy

Orchestra agents route through the shared NVIDIA NIM proxy at `127.0.0.1:4310`:
- Multi-key rotation, 429 cooldown, 5xx patient retry
- Keys hot-reloaded every 15s
- OpenCode `providers.nvidia.settings.baseURL` → `http://127.0.0.1:4310/v1`
