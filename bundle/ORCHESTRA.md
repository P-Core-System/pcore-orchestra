# Global Orchestra Loop (7-Stage SDLC)

Machine-wide agent orchestration — **runs automatically** in **Cursor IDE**, **OpenCode CLI**, and **Qoder CLI**. No `/orchestra` required.

## How it works

### Cursor IDE (hooks-driven)

```
You: "fix the signal bot import error"
        ↓
beforeSubmitPrompt hook → auto-starts orchestra
        ↓
Agent → orchestra (conductor) → PLAN → DESIGN → BUILD → TEST → REVIEW → DEPLOY → OPERATE
        ↓
hooks chain each phase (subagentStop)
```

### OpenCode CLI (conductor-driven)

```
You: "fix the signal bot import error"
        ↓
default_agent: orchestra (conductor)
        ↓
orchestra → subagent(orchestra-planner) → subagent(architect) → subagent(implementer) → subagent(qa-agent) → subagent(reviewer) → subagent(release-agent) → subagent(sre-agent)
        ↓
Conductor waits for each phase marker (no Cursor hooks)
```

### Qoder CLI (hooks-driven)

```
You: "fix the signal bot import error"
        ↓
UserPromptSubmit hook (settings.json) → auto-starts orchestra
        ↓
Agent → orchestra (conductor) → PLAN → DESIGN → BUILD → TEST → REVIEW → DEPLOY → OPERATE
        ↓
hooks chain each phase (SubagentStop)
```

> **Spawn syntax:** Cursor uses **Task** + `subagent_type`. OpenCode uses **task** + agent name. Qoder uses **Agent** + `subagent_type`. See `docs/orchestra-cross-platform.md`.

## 7-Stage SDLC Pipeline

| Stage | Agent(s) | Entry Token | Exit Token | Approval Gate |
|-------|----------|-------------|------------|---------------|
| **1. PLAN** | `orchestra-planner` (AI trigger), `product-owner`, `architect` | — | `PLAN_READY` | `SCOPE_APPROVED` + `ISSUE_READY` + `SPEC_DRAFTED` |
| **2. DESIGN** | `architect`, `tech-lead` | `PLAN_READY` | `DESIGN_SIGNED_OFF` | `DESIGN_SIGNED_OFF` |
| **3. BUILD** | `orchestra-implementer` (coding agent), `engineer` | `DESIGN_SIGNED_OFF` | `BUILD_COMPLETE` | `CODE_READY` + `PR_APPROVED` |
| **4. TEST** | `qa-agent`, `auto-retry` | `BUILD_COMPLETE` | `TESTS_PASS` | `TESTS_PASS` + `TESTS_PASSING` (max 3 loops) |
| **5. REVIEW** | `orchestra-reviewer` (review agent) | `TESTS_PASS` | `REVIEW_APPROVED` | `REVIEW_APPROVED` |
| **6. DEPLOY** | `release-agent`, `release-manager` | `REVIEW_APPROVED` | `DEPLOY_COMPLETE` | `ROLLOUT_COMPLETE` + `RELEASE_APPROVED` |
| **7. OPERATE** | `sre-agent`, `sre-agent-2`, `on-call-engineer` | `DEPLOY_COMPLETE` | `OPERATE_STEADY_STATE` | `SLO_HEALTHY` + `INCIDENT_CLOSED` |

## Specialized Agents by Stage

### Stage 1: PLAN (Idea → Scope)
| Agent | Role |
|-------|------|
| `orchestra-planner` | Research codebase, produce implementation plan |
| `product-owner` | Scope approval, prioritize features |
| `architect` | Spec drafting, technical architecture |
| `business-analyst` (01-idea) | Requirements analysis, user stories |
| `stakeholder-advocate` (01-idea) | Stakeholder alignment, acceptance criteria |
| `market-researcher` (01-idea) | Competitive analysis, market fit |
| `ai-trigger` | Issue readiness scoring |

### Stage 2: DESIGN (Architecture → Sign-off)
| Agent | Role |
|-------|------|
| `architect` | Spec refinement, ADRs, component interfaces |
| `tech-lead` | Design sign-off, technical review |
| `adr-archivist` (03-architecture) | Architecture decision records |
| `scrum-master` (04-planning) | Sprint planning, task breakdown |
| `team-supervisor-hod` (04-planning) | Team coordination, capacity planning |
| `project-manager` (04-planning) | Timeline, dependencies, risk register |

### Stage 3: BUILD (Implementation)
| Agent | Role |
|-------|------|
| `orchestra-implementer` | Code implementation per plan |
| `engineer` | PR approval, code quality gate |
| `appsec-engineer` (07-green-team) | Security by design |
| `devsecops-engineer` (07-green-team) | CI/CD security integration |
| `shift-left-engineer` (07-green-team) | Early security testing |
| `secure-code-reviewer` (07-green-team) | Security-focused code review |

### Stage 4: TEST (Verification)
| Agent | Role |
|-------|------|
| `qa-agent` | Test writing/running, quality assurance |
| `auto-retry` | Fix loop (max 3 attempts) |
| `automation-engineer` (06-testing) | Test automation framework |
| `chaos-engineer` (06-testing) | Chaos/stress testing |
| `api-contract-validator` (06-testing) | API contract validation |
| `regression-tester` (06-testing) | Regression test suite |
| `performance-engineer` (06-testing) | Performance benchmarks |
| `test-architect` (06-testing) | Test architecture/strategy |
| `accessibility-reviewer` (06-testing) | A11y compliance |

### Stage 5: REVIEW (Quality Gate)
| Agent | Role |
|-------|------|
| `orchestra-reviewer` | Final scope/quality review, doc sync |

### Stage 6: DEPLOY (Release)
| Agent | Role |
|-------|------|
| `release-agent` | Flagged rollout, canary deployment |
| `release-manager` | Production approval, release coordination |
| `platform-engineer` (08-deployment) | Platform/infrastructure deployment |
| `devops-engineer` (08-deployment) | CI/CD pipeline execution |
| `site-reliability-engineer` (08-deployment) | SRE deployment practices |
| `documentation-writer` (08-deployment) | Release notes, runbooks |
| `ops-manager` (08-deployment) | Operations handoff |
| `cloud-engineer` (08-deployment) | Cloud resource provisioning |
| `infrastructure-engineer` (08-deployment) | Infrastructure as Code |

### Stage 7: OPERATE (Production)
| Agent | Role |
|-------|------|
| `sre-agent` | SLO monitoring, alerting |
| `sre-agent-2` | Incident escalation |
| `on-call-engineer` | Incident ownership, resolution |
| `incident-responder` (09-observability) | Real-time incident response |
| `sre` (09-observability) | Site reliability engineering |
| `incident-commander` (07-silver-team) | Major incident command |
| `safety-officer` (07-white-team) | Safety compliance |
| `scenario-designer` (07-white-team) | Incident scenario planning |
| `rule-enforcer` (07-white-team) | Policy enforcement |

## Security Specialists (Cross-Cutting)

| Team | Agents | Stages |
|------|--------|--------|
| **Blue Team** (07-blue-team) | siem-analyst, blue-team-defender, hardening-engineer, detection-engineer, threat-hunter | BUILD, TEST, OPERATE |
| **Red Team** (07-security) | cloud-pentester, security-performance-reviewer, security-engineer, mobile-pentester, web-app-pentester, api-pentester, network-pentester | DESIGN, TEST, REVIEW |
| **Purple Team** | Coordination between red/blue | TEST, REVIEW |
| **Forensics** (07-forensics) | threat-intelligence-analyst, digital-forensics, malware-reverse-engineer, bug-bounty-coordinator | OPERATE |
| **Green Team** (07-green-team) | appsec-engineer, devsecops-engineer, shift-left-engineer, secure-code-reviewer | PLAN, DESIGN, BUILD |

## What triggers auto-orchestration

**Yes:** add, fix, build, create, refactor, deploy, install, setup, configure, migrate, integrate, debug, continue, write tests, ship…

**No:** explain, what is, how does, summarize, hi/thanks, "no orchestra", "just explain"

## Quick commands

| Say / run | Effect |
|-----------|--------|
| *(just code normally)* | Orchestra when appropriate |
| `no orchestra` | Skip for one prompt |
| `disable orchestra` | Turn ambient off |
| `enable orchestra` | Turn ambient on |
| `/orchestra stop` | Stop active loop (Cursor) |
| `/orchestra <goal>` | Force start |
| `pause orchestra` | Pause and save checkpoint |
| `resume orchestra` | Resume from checkpoint |
| `abort orchestra` | Abort and save checkpoint |

### Cursor CLI

```bash
node ~/.cursor/hooks/orchestra-enable.js status
node ~/.cursor/hooks/orchestra-enable.js ambient-off
node ~/.cursor/hooks/orchestra-enable.js ambient-on
node ~/.cursor/hooks/orchestra-enable.js stop
```

### Health check

```bash
# Cursor
node ~/.cursor/hooks/orchestra-health.js

# OpenCode
node ~/.config/opencode/hooks/orchestra-health-opencode.js
```

## Files

### Cursor

| Path | Role |
|------|------|
| `~/.cursor/hooks.json` | sessionStart + **beforeSubmitPrompt** + subagentStop + stop |
| `~/.cursor/hooks/orchestra-prompt.js` | Auto-detect implement prompts |
| `~/.cursor/hooks/state/orchestra.json` | `ambient: true` by default |
| `~/.cursor/agents/orchestra-*.md` | 7 subagents (proactive descriptions) |
| `~/.cursor/rules/orchestra-loop.mdc` | Always-on agent instructions |
| `~/.cursor/skills/orchestra-loop/` | Full skill reference |

### OpenCode

| Path | Role |
|------|------|
| `~/.config/opencode/agents/orchestra-*.md` | 7 subagents (`mode: subagent`) |
| `~/.config/opencode/skills/orchestra-loop/SKILL.md` | Orchestration skill |
| `~/.config/opencode/state/orchestra.json` | Shared state (same as Cursor) |
| `~/.config/opencode/hooks/orchestra-health-opencode.js` | Health check |
| `~/.agents/skills/orchestra-loop` | Symlink for external discovery |

## After update

**Restart Cursor** so hooks load (global + project).
**Restart OpenCode** so agents and skill reload.

```bash
# Cursor
node ~/.cursor/hooks/orchestra-health.js

# OpenCode
node ~/.config/opencode/hooks/orchestra-health-opencode.js
```

## Project bridge

The project bridge (`.cursor/hooks.json` → `bridge.js`) delegates to global `~/.cursor/hooks/`. Same ambient orchestra when the project is open (also helps cloud agents that load **project** hooks).

Install with: `bash install.sh --project`

## Heartbeat

Orchestra monitors orchestration health via heartbeat timestamps written to state on every hook execution. If a phase runs longer than 5 minutes (configurable via `heartbeat.stall_threshold_ms`), the heartbeat system detects the stall and emits recovery nudges. After 2 stall detections, orchestration aborts automatically.

External tools can check if orchestra is alive by reading `state.orchestra.json` and checking `heartbeat.last_beat`.

## Memory

### Short-term memory
During each orchestration run, Orchestra tracks:
- Phases completed and their outcomes
- Files changed by the implementer
- Errors encountered
- Decisions made

This context is available to subagents during the run and injected into follow-up messages.

### Long-term memory
On completion, short-term memory is flushed to `~/.cursor/hooks/state/orchestra-memory.json`. This persists across sessions:
- Completed goals with outcomes and duration (last 100)
- Frequently modified files (top 50)
- Recurring error patterns (last 50)

The planner reads long-term memory to avoid repeating past mistakes. The reviewer writes lessons learned.

```bash
# View long-term memory
node ~/.cursor/hooks/orchestra-enable.js memory

# Clear long-term memory
node ~/.cursor/hooks/orchestra-enable.js memory clear
```

## Resumable Tasks

### Crash recovery
If Cursor restarts mid-orchestration, `sessionStart` detects the stale active state and offers to resume from the last phase. Say **"resume orchestra"** or **"continue orchestra"** to pick up where you left off. Say **"stop orchestra"** to discard.

### Manual pause/resume
```bash
# Pause and save checkpoint
node ~/.cursor/hooks/orchestra-enable.js pause "reason"

# Resume from checkpoint
node ~/.cursor/hooks/orchestra-enable.js resume
```

Or say **"pause orchestra"** / **"resume orchestra"** in chat.

### Checkpoint
Save a checkpoint without pausing:
```bash
node ~/.cursor/hooks/orchestra-enable.js checkpoint
```

## Lifecycle Events

Every phase transition, subagent completion, error, and fix-required event is recorded to `state.orchestra.json` under `lifecycle.events`. The last 200 events are retained. Phase history with durations is tracked under `lifecycle.phase_history`.

## Full CLI Reference

```bash
node ~/.cursor/hooks/orchestra-enable.js status          # Show state + memory summary
node ~/.cursor/hooks/orchestra-enable.js start "goal"    # Manual start
node ~/.cursor/hooks/orchestra-enable.js stop            # Stop active loop
node ~/.cursor/hooks/orchestra-enable.js pause [reason]  # Pause with checkpoint
node ~/.cursor/hooks/orchestra-enable.js resume          # Resume from checkpoint
node ~/.cursor/hooks/orchestra-enable.js abort [reason]  # Abort with checkpoint
node ~/.cursor/hooks/orchestra-enable.js checkpoint      # Save checkpoint (no pause)
node ~/.cursor/hooks/orchestra-enable.js ambient-on      # Enable ambient mode
node ~/.cursor/hooks/orchestra-enable.js ambient-off     # Disable ambient mode
node ~/.cursor/hooks/orchestra-enable.js memory          # Show long-term memory
node ~/.cursor/hooks/orchestra-enable.js memory clear    # Clear long-term memory
node ~/.cursor/hooks/orchestra-enable.js history         # Show orchestration history
```

## Dynamic Step Allocation

The conductor manages a step budget of **500 steps** across ALL stages. Each stage gets a calculated allocation based on plan complexity.

### Stage Weights (7-Stage SDLC)

| Stage | Weight | Base (of 500) |
|-------|--------|---------------|
| plan | 0.10 | 50 |
| design | 0.10 | 50 |
| build | 0.25 | 125 |
| test | 0.20 | 100 |
| review | 0.10 | 50 |
| deploy | 0.15 | 75 |
| operate | 0.10 | 50 |

### Allocation Formula

```
base_allocation = step_budget × stage_weight
complexity_multiplier = 1.0 + (files_to_touch × 0.05) + (components_involved × 0.1)
allocated_steps = min(base_allocation × complexity_multiplier, remaining_steps × 0.8)
```

## Auto-Continue on Max Steps (Every Stage)

When a subagent returns WITHOUT its expected ending token, it hit max steps. The conductor MUST auto-continue:

| Stage | Expected Token | If Missing → |
|-------|---------------|-------------|
| plan | `PLAN_READY` | Resume with task_id, pass incomplete plan |
| design | `DESIGN_SIGNED_OFF` | Resume with task_id, pass design so far |
| build | `BUILD_COMPLETE` | Resume with task_id, pass what was built |
| test | `TESTS_PASS` | Resume with task_id, pass what was tested |
| review | `REVIEW_APPROVED` | Resume with task_id, pass what was reviewed |
| deploy | `DEPLOY_COMPLETE` | Resume with task_id, pass what was deployed |
| operate | `OPERATE_STEADY_STATE` | Resume with task_id, pass operating state |

**Max 5 resume attempts per stage, then escalate to user.**

## State Persistence

Each loop = an isolated, atomic run keyed by (workspace + session + task).

```bash
# Begin new orchestration
bash scripts/conductor-state.sh begin --goal "<goal>" --phase plan

# Save progress
bash scripts/conductor-state.sh save --phase <stage> --summary "<progress>" --status in_progress

# Resume from checkpoint
bash scripts/conductor-state.sh resume --session "$OPENCODE_SESSION_ID"

# Check current state
bash scripts/conductor-state.sh who

# Complete stage
bash scripts/conductor-state.sh complete --summary "<stage> passed"

# Escalate failure
bash scripts/conductor-state.sh fail --reason "<summary>"
```

## Ordered Improvement Algorithm (All Routes)

Every route — core loop and 7-stage SDLC — applies these in order before build and confirms them at review. They do not add a stage or replace gates.

1. **Question requirements** — name the accountable person and cite source/evidence. An unknown owner is a clarification item, never invented authority.
2. **Delete unnecessary parts or processes** — require caller/dependency analysis, tests and rollback before removal. The 10% add-back idea is a retrospective heuristic, **not a deletion quota**.
3. **Simplify and optimize** — only what remains, measured against a baseline and reusing existing components.
4. **Accelerate cycle time** — shorten feedback loops only after steps 1–3, without skipping verification or approvals.
5. **Automate last** — only a proven, reversible process, with bounded authority, audit trail and rollback.

PLAN records the decisions; BUILD keeps them in order and reports evidence; REVIEW checks actual execution, not just the stated plan. Never trade safety, security, legal duties, human approval or required gates for speed.

## Context & Quota Discipline

Free model pools are capped **per day by request count**, and every hidden agent/skill description is no longer paid per request. Keep it that way:

- Do NOT list or enumerate specialists. Specialists are `hidden: true` and stay spawnable **by path-qualified id** (`07-red-team/red-team-operator`). When one is genuinely needed, read `~/.config/opencode/lazy/agent-index.md` once.
- Skills work the same: only the allowlisted four are indexed. For anything else, read `~/.config/opencode/lazy/skill-index.json` and open the one SKILL.md the task actually needs.
- One spawn per unit of work. Before re-spawning an ended phase, run `node scripts/orchestra-budget.js check --agent <A> --task "<same brief>"`; exit 2 means that exact work already ran today — integrate the prior result, do not repeat it.
- If a turn reports `QUOTA_LATCHED` or `QUOTA_EXHAUSTED`, stop spawning: finish in this context and report. Retrying a closed quota wastes the day.
- Prefer fewer, larger steps over many small ones; a step is a model request.
- Report status honestly when the loop stops early; never claim a pass you did not observe.

## Final Report

When done, summarize: goal, stages + verdicts, files changed, commits, test results, open risks.

