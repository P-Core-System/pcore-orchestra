# P-Core Orchestra — Agent Orchestration

**Version:** 3.10.1+
**Status:** P1 implemented (agent contract schema), P0-P2 code changes deployed
**Owner:** Platform Engineering

This document describes the agent orchestration engine: the execution lifecycle,
agent contracts, classification, assignment, and governance. It is the
authoritative specification for how agents are selected, spawned, validated, and
retired within P-Core Orchestra.

---

## 1. Execution Lifecycle

The orchestra follows a strict, ordered lifecycle. Every orchestration run
passes through these stages in order:

```
REQUEST → CLASSIFICATION → PLANNING → TASK DECOMPOSITION → AGENT ASSIGNMENT
  → EXECUTION → VALIDATION → REVIEW → COMPLETION
```

| Stage | What happens | Owner | Gate |
|-------|-------------|-------|------|
| REQUEST | User prompt or trigger event received | Conductor | Prompt ≥ 8 chars |
| CLASSIFICATION | Prompt classified as implement/explain/ambient-skip | Prompt classifier | Implementation verbs detected |
| PLANNING | Goal scoped, acceptance criteria written | Planner + Product Owner | PLAN_READY |
| TASK DECOMPOSITION | Plan broken into files, steps, commit strategy | Planner | Files listed, done-when defined |
| AGENT ASSIGNMENT | Best agent selected per contract + budget | Conductor + Agent Selector | Contract allows tools/permissions |
| EXECUTION | Agent implements per plan, budget enforced | Assigned agent | End token emitted |
| VALIDATION | Tests, lint, typecheck, security scan | Verifier | VERIFY_PASS |
| REVIEW | Scope, quality, doc sync, human approval | Reviewer | ORCHESTRA_COMPLETE |
| COMPLETION | Run recorded, memory updated, state archived | Conductor | All gates green |

### Loop modes

| Mode | Phases | Use case |
|------|--------|----------|
| **core** (default) | plan → implement → verify → review | Most build/fix/refactor tasks |
| **sdlc-7stage** (opt-in) | plan → design → build → test → review → uat → deploy → post-deploy-verify → operate | Full SDLC with role-based gates |
| **enterprise** (opt-in) | 31 phases across discovery→operations | Large/complex projects |
| **corporate** (multi-team) | agent-selector → classifier → workflow-orchestrator → per-track → governance | Enterprise programs/portfolios |

---

## 2. Agent Contracts

Every agent has a formal, machine-readable contract (`bundle/hooks/lib/agent-contract.js`).
A contract specifies:

- **responsibility** — what the agent owns
- **input** — expected input fields
- **output** — expected output fields + end tokens
- **allowedTools** — subset of host capabilities the agent may use
- **permissionBoundaries** — READ/WRITE/EXECUTE/DEPLOY/ADMIN classification
- **executionLimits** — max steps, duration, tool calls, model calls, tokens, retries
- **failureHandling** — retry/escalate/abort policy
- **completionCriteria** — how the agent knows it's done

### Permission levels

| Level | Meaning |
|-------|---------|
| READ | Read files, network reads, no writes |
| WRITE | Create/modify/delete files |
| EXECUTE | Run commands, spawn processes |
| DEPLOY | Deploy to production/staging |
| ADMIN | Administrative/system changes |

### Contract enforcement

- Unknown agents get a **restrictive default contract** (READ only, no tools, no deploy/admin)
- `canUseTool(agent, tool)` — checked before spawn
- `hasPermission(agent, permission)` — checked before high-impact ops
- `canDeploy(agent)` / `canAdmin(agent)` — explicit approval required for deploy/admin
- `isReadonly(agent)` — true for all analysis/planning/review agents
- `validateOutput(agent, text)` — checks end token presence

### Built-in contracts

Core: `orchestra-planner`, `orchestra-implementer`, `orchestra-verifier`, `orchestra-reviewer`

SDLC 7-stage: `ai-trigger`, `product-owner`, `architect`, `tech-lead`, `coding-agent`, `engineer`, `qa-agent`, `auto-retry`, `review-agent`, `release-agent`, `release-manager`, `sre-agent`, `sre-agent-2`, `on-call-engineer`

Corporate: `agent-selector`, `project-type-classifier`, `workflow-orchestrator`

---

## 3. Agent Classification

Prompt classification (`bundle/hooks/lib/prompt-classifier.js`) determines whether a
user prompt triggers orchestration:

- **Trigger words:** add, fix, build, create, refactor, deploy, install, setup, configure, migrate, integrate, debug, continue, write tests, ship
- **Non-trigger:** explain, what is, how does, summarize, hi/thanks, "no orchestra", "just explain"
- **Minimum prompt length:** 8 characters
- **Multistep threshold:** 120 characters for complex routing

Classification feeds into agent assignment: the conductor selects the agent
whose contract best matches the task type and complexity.

---

## 4. Agent Assignment

The conductor assigns agents based on:

1. **Task type** (from classification): coding → implementer, analysis → planner, verification → verifier, review → reviewer
2. **Agent contract:** allowedTools must include needed tools; permissionBoundaries must cover needed operations
3. **Execution budget:** `execution-budget.js` checks task/agent/model/project/daily/monthly budgets before each spawn
4. **Loop guard:** `loop-detector.js` blocks circular delegation, ping-pong, repeated tool calls, no-progress, cancellation

Spawn flow:
```
spawn(agentId, payload, worktreePath, host, state)
  → check loop cancelled?
  → track delegation edge (loop detector)
  → check loop blocked? (circular, repeated, ping-pong, depth, no-progress)
  → consume 1 model call from execution budget
  → budget exceeded? → block spawn
  → dispatch to host (Cursor Task / OpenCode subagent / Qoder Agent / etc.)
```

---

## 5. Budget Enforcement (P0)

`bundle/hooks/lib/execution-budget.js` enforces hierarchical budgets:

| Level | Dimensions |
|-------|-----------|
| Task | duration, iterations, tool calls, model calls, tokens, est cost, parallel agents, retries |
| Agent | duration, iterations, tool calls, model calls, tokens, est cost, retries |
| Model | calls/hour, tokens/hour, est cost/hour |
| Project | cost/day, cost/month, tool calls/day, model calls/day |
| Daily/Monthly | aggregate across all projects |

Actions: `continue` / `warn` (at 85%) / `stop` / `hard_stop`

Cost estimation is clearly marked as estimated; actual provider pricing is not
available in the hook process.

---

## 6. Loop Prevention (P0)

`bundle/hooks/lib/loop-detector.js` detects:

| Detection | Threshold | Action |
|-----------|-----------|--------|
| Circular delegation | DFS back-edge in delegation graph | Block |
| Delegation depth | 5 edges | Block |
| Repeated tool calls | 3 identical calls in 5-min window | Block |
| Agent ping-pong | 4+ alternations between same pair | Block (as circular delegation) |
| No progress | 6 iterations without state change | Block |
| Cancellation | `cancelLoop()` called | Block all spawns |

Cancellation: `cancelLoop(reason)` blocks all future delegations until
`uncancel()`. Used for human intervention, budget exhaustion, fatal errors.

---

## 7. Fail-Open Policy

All governance modules fail-open: if a module fails to load, returns corrupt
data, or throws, the system continues working. The guard never blocks real
work. This prevents a misconfigured budget or loop detector from bricking the
orchestra.

---

## 8. Files

| File | Role |
|------|------|
| `bundle/hooks/lib/agent-contract.js` | Agent contract schema + permission enforcement |
| `bundle/hooks/lib/execution-budget.js` | Hierarchical execution budgets + cost estimation |
| `bundle/hooks/lib/loop-detector.js` | Loop/circular/ping-pong/no-progress/cancellation detection |
| `bundle/hooks/lib/spawn-adapter.js` | Host-agnostic spawning with budget + loop guards |
| `bundle/hooks/lib/prompt-classifier.js` | Prompt classification (implement vs explain) |
| `bundle/hooks/lib/phase-engine.js` | Phase chain definition and transitions |
| `bundle/hooks/lib/phase-outcome.js` | End-token gate (advance/fix/block) |
| `bundle/opencode/hooks/lib/` | Byte-identical OpenCode mirrors (invariant 18) |

---

## 9. Backward Compatibility

All existing agents, phase chains, end tokens, and hooks continue to work.
The agent contract schema is additive — agents without contracts get a
restrictive default. The execution budget and loop detector are layered on top
of the existing spawn path without changing the agent frontmatter format.
