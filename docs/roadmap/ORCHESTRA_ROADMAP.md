# P-Core Orchestra — Roadmap

**Version:** 3.10.1+
**Status:** P0-P2 implemented; P3-P5 planned
**Owner:** Platform Engineering

This document outlines the implementation roadmap for improving P-Core
Orchestra into a reliable, cost-aware, observable, secure, and extensible
AI coding-agent orchestration platform.

---

## Priorities

| Priority | Focus | Timeframe |
|----------|-------|-----------|
| **P0** | Security, execution limits, loop prevention, safe cancellation | Complete |
| **P1** | Reliable orchestration lifecycle and task contracts | Complete |
| **P2** | Memory governance and context isolation | Complete |
| **P3** | Model routing and cost optimization | In progress |
| **P4** | Observability and evaluation | Planned |
| **P5** | Developer experience and advanced capabilities | Planned |

---

## P0 — Security, Execution Limits, Loop Prevention, Safe Cancellation ✅ Complete

| Item | Status | Evidence |
|------|--------|----------|
| Safe-write everywhere (atomic writes, quarantine) | Already in codebase | `bundle/hooks/lib/safe-write.js`, all state writers migrated |
| Security gate in core loop | Already in codebase | `security` in `CORE_REQUIRED_GATES` (`evidence-runner.js:14`) |
| Security scanner scope (workspace root, extensionless, dot-dirs) | Already in codebase | `security-scanner.js:169-178` |
| Execution budget system | **Implemented** | `bundle/hooks/lib/execution-budget.js` + tests |
| Enhanced loop prevention (ping-pong, no-progress, cancellation) | **Implemented** | `bundle/hooks/lib/loop-detector.js` + tests |
| Safe cancellation (cancelLoop/uncancel, spawn blocking) | **Implemented** | `loop-detector.js` + `spawn-adapter.js` wiring |
| Budget + loop wired into spawn adapter | **Implemented** | `spawn-adapter.js` spawn() checks budget + cancellation |
| All changes byte-identical mirrored to OpenCode | **Verified** | `test-mirror-sync.js` passes |

---

## P1 — Reliable Orchestration Lifecycle and Task Contracts ✅ Complete

| Item | Status | Evidence |
|------|--------|----------|
| Agent contract schema (permissions, tools, limits, failure handling, completion criteria) | **Implemented** | `bundle/hooks/lib/agent-contract.js` + tests |
| Execution lifecycle (REQUEST→COMPLETION) | Already exists | `bundle/hooks/lib/phase-engine.js`, `bundle/ORCHESTRA.md` |
| Agent classification (prompt classifier) | Already exists | `bundle/hooks/lib/prompt-classifier.js` |
| End-token contracts (advance/fix/block) | Already exists | `bundle/hooks/lib/phase-outcome.js` |
| Quality gates (14 gates, fail-closed) | Already exists | `bundle/hooks/lib/quality-gate.js` |
| Phase commit gate (git clean before advance) | Already exists | `bundle/hooks/lib/phase-commit-gate.js` |

---

## P2 — Memory Governance and Context Isolation ✅ Complete

| Item | Status | Evidence |
|------|--------|----------|
| Memory lifecycle (CANDIDATE→INVALIDATION) | **Implemented** | `bundle/hooks/lib/memory-governance.js` + tests |
| Memory categories (working/episodic/semantic/procedural/external) | **Implemented** | `memory-governance.js` constants |
| Memory record schema (id, category, source, provenance, confidence, validity, version, relationships) | **Implemented** | `memory-governance.js` record structure |
| Evidence-based confidence scoring (never AI score alone) | **Implemented** | `scoreConfidence()` |
| Source attribution and provenance | **Implemented** | `source`, `sourceDetail`, `provenance` fields |
| Conflict detection and recording | **Implemented** | `detectConflict()`, `recordConflict()` |
| Invalidation/retraction with audit trail | **Implemented** | `invalidateMemory()`, `retractMemory()` |
| Secret protection in memory | **Implemented** | `containsSecret()`, `scanForSecrets()` |
| Existing short-term + long-term memory | Already exists | `memory-manager.js`, `memory-index.js`, `memory-fts.js` |

---

## P3 — Model Routing and Cost Optimization (In Progress)

| Item | Status | Evidence |
|------|--------|----------|
| Task-based model selection | Already exists | `bundle/hooks/lib/model-router.js` |
| Free-model per-day request quota | Already exists | `bundle/hooks/lib/request-budget.js` |
| Execution budget with cost estimation | **Implemented** | `execution-budget.js` + `estimateCostUsd()` |
| Per-task/agent/model/project/daily/monthly budgets | **Implemented** | `execution-budget.js` budget hierarchy |
| Hard stop on budget breach | **Implemented** | `execution-budget.js` stop/hard_stop actions |
| Model rate table (marked estimated) | **Implemented** | `MODEL_COST_RATES` |
| Cost-aware routing policy | Partially implemented | Model router + budget enforcement |
| Actual provider pricing integration | Not started | Requires provider API access |
| Monthly budget tracking | Partially implemented | `execution-budget.js` monthly level |

---

## P4 — Observability and Evaluation (Planned)

| Item | Status | Evidence |
|------|--------|----------|
| Lifecycle events | Already exists | `bundle/hooks/lib/lifecycle-recorder.js` |
| Metrics, SLOs, incidents | Already exists | `bundle/hooks/lib/observability.js` |
| Harness observability (spawn/permission audit) | Already exists | `bundle/hooks/lib/harness-observability.js` |
| MCP knowledge server (read-only) | Already exists | `bundle/hooks/lib/mcp-server.js` |
| Studio dashboard (read-only) | Already exists | `studio/`, `server/` |
| Structured execution records (run ID, task ID, agent ID, model, provider, timing, tokens, cost, retries, errors, validation, human approvals) | Not started | Requires new module |
| Reproducible evaluation suite with adversarial cases | Not started | `docs/evaluation/AGENT_EVALUATION.md` defines framework |
| Baseline measurements | Partially done | `docs/audit/ORCHESTRA_BASELINE.md` + test suite results |
| Dashboards/reporting interfaces | Already exists | Studio dashboard (read-only) |

---

## P5 — Developer Experience and Advanced Capabilities (Partially Complete)

| Item | Status | Notes |
|------|--------|-------|
| Documentation sync (update dated audit artifacts) | ✅ Complete | Deprecation notices added to all 5 dated audit artifacts; docs/index.md references ORCHESTRA_BASELINE.md |
| Consolidate duplicate abstractions (team-claims/discussions, session-claims/conductor-state) | 📋 Analyzed | team-discussions.js/team-discussion.js and team-claims.js/session-claims.js are already layered (SQLite primary + JSON fallback) — intentional design, not accidental duplication. session-claims.js and conductor-state.js have different domains. Not consolidatable without breaking changes. |
| Five host merge scripts consolidation | 📋 Analyzed | ~1600 lines across 6 scripts with host-specific adapters (Kiro flat V3 JSON, Codex TOML, Claude/Qoder settings.json merge, OpenCode autonomy.json). Consolidation would be a significant refactor — documented as future opportunity. |
| Advanced UI for Studio | Not started | |
| API for external orchestration control | Not started | |

---

## Implementation Principles

1. **Inspect before editing** — Never modify code without reading it first
2. **Preserve backward compatibility** — Existing agents, hooks, phase chains unchanged
3. **Follow existing coding standards** — Node.js, "use strict", fail-open, safe-write
4. **Do not fabricate test results** — All tests are real, self-checking, temp-dir only
5. **Do not silently remove existing features** — Additive changes only
6. **Never expose secrets** — Secret detection, redaction, no logging of credentials
7. **Do not deploy to production without authorization** — Deploy requires explicit approval
8. **Keep architectural decisions documented** — ADRs in docs/architecture/
9. **Prefer simple, testable components** — Pure functions, no hidden state
10. **Make decisions based on repository evidence** — Every change references inspected files

---

## Next Recommended Tasks

1. **P3:** Integrate actual provider pricing into `MODEL_COST_RATES` (requires provider API access)
2. **P3:** Add per-project budget configuration via `project.yaml`
3. **P4:** Create structured execution records module (run ID, task ID, agent ID, model, provider, timing, tokens, cost, retries, errors, validation, human approvals)
4. **P4:** Implement reproducible evaluation suite with adversarial cases
5. **P5:** Consolidate duplicate abstractions (team-claims/discussions, session-claims/conductor-state)
6. **P5:** Documentation sync for dated audit artifacts
