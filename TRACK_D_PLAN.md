# Track D PLAN_READY — budget/quota/registry hardening

## Goal
Harden budget/quota/registry (request-budget ledger, orchestra-budget CLI, context-budget SSOT, context-diet, enrich-agent-capabilities, agent-registry) for cross-repo consistency + e2e gate tests, without duplicating Track A.

## Context alignment
- architecture.md invariant 18 (bundle/hooks/lib === bundle/opencode/hooks/lib byte-identical), invariant 38/39 (registry SSOT 162/162 coverage, permission.task generated from registry).
- progress-tracker.md: Track A (steps 1-7) shipped core budget/quota/registry; Track D hardens + cross-repo consistency.
- Budget: 75 steps (PLAN), complexity ~1.3, ~25 files, 4 components (budget CLI, request-budget ledger, context-budget SSOT, registry/diet/enrich).

## Track A already did (DO NOT duplicate)
- request-budget.js (+ byte-identical OpenCode mirror): per-day ledger, quota latch, duplicate-work guard, `canDispatch()`, empty-when-healthy line.
- orchestra-budget.js: status/charge/observe/check/sync-opencode; exit 3 latched/exhausted, exit 2 duplicate.
- context-budget.js: VISIBLE_SUBAGENTS allowlist, INDEXED_SKILLS, step caps 80/40/20, clampSteps.
- orchestra-context-diet.js: hide agents, lazy-index skills, --check CI gate (MAX_INDEX_TOKENS=4000).
- enrich-agent-capabilities.js: tools allowlists from readonly policy, --check drift gate, step-ceiling guard.
- agent-registry.json SSOT v2 via gen-agent-registry.js.
- CI: gen-agent-registry --check, test-mirror-sync, test-request-budget, context-diet --check.

## Track D adds (hardening)
- enrich-agent-capabilities --check extended to qoder/claude/codex mirrors (tools + steps ceiling).
- request-budget ledger: atomic write verification + corruption recovery; `orchestra-budget --verify` (read-only).
- Diet: verify --bundle output lean at install time; CI budget gate job.
- Registry: coverage assertion 162/162; conductor permission.task generated from registry.
- E2e test: scripts/test-budget-hardening.js (duplicate block exit 2, quota block exit 3, sync-opencode ground truth).
- CI: track-d-hardening job (budget verify + mirror-sync budget files + enrich --check all hosts).

## Phase plan (75 steps)
PLAN architect ~12: owners, gap analysis vs Track A, design, acceptance criteria. Files: context/progress-tracker.md*, this plan.
DESIGN architect ~10: hardening design doc, test contract, CI job spec. Files: docs/track-d-hardening.md*, scripts/test-budget-hardening.js* (contract).
BUILD coding-agent+automation-engineer ~20: scripts/orchestra-budget.js, scripts/lib/context-budget.js, bundle/hooks/lib/request-budget.js (+ opencode mirror), scripts/enrich-agent-capabilities.js, scripts/orchestra-context-diet.js, scripts/gen-agent-registry.js, bundle/agent-registry.json (regen), budget mirrors.
TEST test-architect ~12: scripts/test-budget-hardening.js*, test-request-budget.js extend, test-mirror-sync.js extend budget files, .github/workflows/ci.yml add job.
REVIEW model-monitor ~8: scope/quality review, doc sync, progress-tracker update. Files: context/progress-tracker.md, docs/.
DEPLOY devops-engineer ~8: install.sh/install.ps1 wire diet at install, CI job land. Files: install.sh, install.ps1, .github/workflows/ci.yml.
OPERATE model-monitor ~5: runbook + monitoring. Files: docs/*.md*.
* = new file

## Git commit strategy
- `build(track-d): harden budget/quota/registry surface` — one implement commit (BUILD), before verify.
- `chore(ci): add track-d hardening gate` — CI job (DEPLOY).
- `docs(track-d): record hardening runbook` — post-review (OPERATE).
- Progress-tracker updated each phase; never advance with uncommitted code.

## Risks / open questions
- Accountable person for cross-repo consistency: owner unknown — confirm with TEAM_SELECTED lead before BUILD.
- `orchestra-budget --verify`: propose read-only (fail-open) so a gate never mutates state.
- E2e test needs writable PCORE_STATE_DIR sandbox — confirm no host state touched.
- CI budget gate flakes if opencode.db unavailable — design fail-open, soft-fail first cycle.

## Done when
- `node scripts/test-budget-hardening.js` exit 0 (dup exit 2, quota exit 3, sync ground truth).
- `node scripts/enrich-agent-capabilities.js --check` clean on bundle + qoder/claude/codex mirrors.
- `node scripts/orchestra-context-diet.js --check` exit 0; `--bundle` lean mirrors.
- `node scripts/gen-agent-registry.js --check` exit 0; coverage 162/162.
- `node scripts/test-mirror-sync.js` exit 0 incl. budget files.
- Code committed; progress-tracker.md updated.

PLAN_READY