# P-Core Orchestra — Cost Governance

**Version:** 3.10.1+
**Status:** P0/P3 implemented (execution budget system, cost estimation, request budget)
**Owner:** Platform Engineering

This document describes the cost-control and autonomy governance system for
P-Core Orchestra: execution budgets, cost estimation, model routing, request
quotas, and hard-stop enforcement.

---

## 1. Execution Budget System

`bundle/hooks/lib/execution-budget.js` enforces hierarchical budgets across six
levels. Every orchestration run consumes from all applicable levels; a breach at
any level stops execution. Each consumption uses one advisory-locked
read → mutate → evaluate → atomic-write transaction, so concurrent hook
processes cannot overwrite one another's increments. Lock or write failure is
fail-open and does not block the host.

| Level | Dimensions | Default Limits |
|-------|-----------|----------------|
| **Task** | duration, iterations, tool calls, model calls, tokens, est cost, parallel agents, retries | 30 min, 8 iters, 200 tools, 60 models, 200K tokens, $5.00, 4 agents, 3 retries |
| **Agent** | duration, iterations, tool calls, model calls, tokens, est cost, retries | 15 min, 3 iters, 50 tools, 20 models, 50K tokens, $2.00, 1 agent, 2 retries |
| **Model** | calls/hour, tokens/hour, est cost/hour | 120 calls/hr, 500K tokens/hr, $10.00/hr |
| **Project** | cost/day, cost/month, tool calls/day, model calls/day | $50/day, $500/month, 2000 tools/day, 600 models/day |
| **Daily** | aggregate across projects | Same as project (per UTC day) |
| **Monthly** | aggregate across projects | Same as project (per calendar month) |

### Budget actions

| Action | Trigger | Behavior |
|--------|---------|----------|
| `continue` | Under 85% of all budgets | Spawn allowed |
| `warn` | 85%–100% of any budget | Spawn allowed, warning logged |
| `stop` | At or over 100% of task or per-run agent budget | Spawn blocked, task stops |
| `hard_stop` | At or over 100% of model-hour, project-day, daily, or monthly budget | All spawns blocked, escalate to human |

Warnings use the same 85% threshold at every level. Task, agent, model, and
project limits from `project.yaml` are applied to their corresponding records.
An explicit task limit passed by a caller can tighten the project or persisted
task limit. Persisted task, per-run agent, and model-hour limits use the same
tightening-only rule, so an omitted root or looser later config cannot weaken
them. Project monthly cost is tracked independently from the global monthly
aggregate. Global daily and monthly guards retain their defaults, so a project
config cannot weaken account-wide limits.

Persisted counters use canonical dimension names such as
`modelCallsThisHour`, `toolCallsToday`, `estCostUsdToday`, and
`estCostUsdThisMonth`. Legacy `callsThisHour`, `callsToday`, and `costToday`
fields are loaded and dual-written without deleting existing data.

### Cost estimation

Provider cost rates are clearly marked as **estimated** — actual provider
pricing is not available in the hook process. Update `MODEL_COST_RATES` from
provider billing pages when exact rates are available.

| Model | Input (per 1K) | Output (per 1K) | Status |
|-------|---------------|-----------------|--------|
| opencode/big-pickle | $0.000 | $0.000 | Free |
| opencode/big-pickle#fast | $0.000 | $0.000 | Free |
| composer-2.5 | $0.000 | $0.000 | Free (Cursor included) |
| grok-4.6 | $0.0003 | $0.0006 | Estimated |
| default (unknown) | $0.001 | $0.002 | Conservative estimate |

`estimateCostUsd(modelId, inputTokens, outputTokens)` returns `{ costUsd, estimated: true }`.

---

## 2. Request Budget (Free-Model Quota)

`bundle/hooks/lib/request-budget.js` protects against free-model per-day
request exhaustion (the binding constraint on OpenCode free pools).

| Feature | Behavior |
|---------|----------|
| Per-pool daily cap | 600 calls per UTC day per free pool |
| Account-wide cap | 1200 calls per UTC day across all free pools |
| Non-free providers | Usage is observed but has no generic 600-call ceiling; provider-specific limits apply |
| Warn tier | 70% of cap |
| Exhausted | 100% of cap |
| Latch | Pool latched for rest of day on real quota error (not transient 429) |
| Duplicate-work guard | 3rd identical task signature refused within a day |
| Fail-open | Corrupt/unreadable ledger never blocks work |

Usage: `node scripts/orchestra-budget.js status | charge | observe | check --agent X --task Y | sync-opencode`

`status()`, `worstStatus()`, and `canDispatch()` enforce the 600/1200 limits
only for pools that `isFreePool()` classifies as free. Classification combines
the free-name suffix patterns with an explicit list for genuine pools whose IDs
do not say free, currently `opencode/big-pickle`. OpenCode `#variant` suffixes
normalize to the base pool before charging, per-pool/account enforcement, and
quota latching. Keep the explicit list aligned with `KNOWN_FREE` in
`scripts/update-free-models.sh`. Non-free NVIDIA and Kiro pools, including
their variants, still show observed call counts, but report `uncapped/ok` and
cannot exhaust the free-pool account bucket.
Use `check --pool <provider/model>` when dispatching to a known pool. Duplicate
work, task/agent/cost/retry and loop guards still apply regardless of provider.

---

## 3. Model Routing

`bundle/hooks/lib/model-router.js` provides task-based model selection:

- **Capability profiles:** reasoning, coding, writing, analysis, cost, speed (1–10 scale)
- **Task-type weights:** exploration, coding, architecture, security, review, documentation, refactoring
- **Complexity adjustment:** >7 complexity boosts reasoning; >4 uses medium effort
- **Cost sensitivity:** boosts cheap models when costSensitive=true
- **Fallback chain:** primary → fallback providers → default provider
- **Health tracking:** providers with 3+ consecutive failures are skipped

### Cost-aware policy

1. Use cheaper/free models for classification and simple tasks (planner, verifier, reviewer default to composer-2.5 / big-pickle)
2. Use stronger models for architecture and difficult reasoning (implementer can escalate to grok-4.6)
3. Avoid unnecessary model switching — agents inherit the host model unless explicitly overridden
4. Cache reusable results when safe (pattern learning, memory recall)
5. Stop duplicate tool calls (loop detector + request budget signature guard)
6. Detect repetitive reasoning (loop detector no-progress + ping-pong)
7. Detect circular agent communication (loop detector delegation cycles)
8. Detect tasks without meaningful progress (loop detector no-progress)
9. Require approval before exceeding budgets (hard_stop → human escalation)
10. Stop execution safely when a hard limit is reached (spawn blocked)

**Never implement unlimited autonomous execution.**

---

## 4. Budget Enforcement in Spawn

`bundle/hooks/lib/spawn-adapter.js` wires the execution budget into every spawn:

```
spawn(agentId, payload, worktreePath, host, state)
  → resolve budget root: worktree first, validated project identity next,
    then workspace/root signals, with generic cwd last
  → executionBudget.consume(state, { modelCalls: 1 }, {}, budgetRoot)
  → if !allowed → throw budget_exceeded error
  → proceed with dispatch
```

Each spawn consumes one model call. If the task, agent, model, project, or
daily/monthly budget is exceeded, the spawn is blocked before dispatch.
The phase hook forwards orchestra state into the adapter and does not use its
raw-host fallback for budget or loop denials. Therefore `project.yaml`
task/agent/model/project overrides apply on the runtime spawn path, not only
through direct library calls.
`checkBudget()` evaluates the same projected hierarchy while holding the same
read lock, but does not write the state document.

---

## 5. Files

| File | Role |
|------|------|
| `bundle/hooks/lib/execution-budget.js` | Hierarchical budgets, cost estimation, hard-stop |
| `bundle/hooks/lib/request-budget.js` | Free-pool per-day request quota + duplicate-work guard |
| `bundle/hooks/lib/model-router.js` | Task-based model selection, capability scoring, fallback |
| `bundle/hooks/lib/token-tracker.js` | Per-agent token estimates + cycle budget |
| `bundle/hooks/lib/spawn-adapter.js` | Budget-checked spawning |
| `scripts/orchestra-budget.js` | Budget CLI (status/charge/observe/check/sync-opencode) |
| `scripts/update-free-models.sh` | Free-model catalog refresh + weekly schedule |
| `bundle/opencode/hooks/lib/` | Byte-identical OpenCode mirrors |

---

## 6. Backward Compatibility

All existing token budgets (planner 10K, implementer 30K, verifier 15K,
reviewer 8K, cycle 63K from `project.yaml` and `token-tracker.js`) continue to
work. The execution budget system is additive — it runs alongside token
tracking and provides hard cost enforcement where token estimates were
previously advisory only.
