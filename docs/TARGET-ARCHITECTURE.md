# P-Core Orchestra — Target Architecture (Mission #5)

**Status:** Design  
**Based on:** Complete architecture audit (read-only evidence from actual repo)  
**Version:** 3.11.0 (next minor)  
**Date:** 2026-12-15

---

## 1. Current State Summary (from audit)

| Aspect | Current | Gap |
|--------|---------|-----|
| Core loop | plan→implement→verify→review (4 phases) | Working, backward compatible |
| SDLC 7-stage | PLAN→DESIGN→BUILD→TEST→REVIEW→DEPLOY→OPERATE | Fully defined, all 14 stage/approval agents exist |
| Enterprise | 31-phase Full Delivery + Corporate tier | Defined but not fully wired |
| Host integration | Cursor, OpenCode, Qoder, Kiro (full) | Claude Code, Codex missing |
| State writes | Mostly atomic via safe-write.js | 2 direct writeFileSync remain (minor) |
| Parallel execution | Prompt-only (no actual parallelism) | **Missing** |
| MCP server | Not present (roadmap only) | **Missing** |
| Model routing | Static config only, delegated to host | **Missing** |
| Observability | Metrics unwired, no structured logging | **Missing** |
| Security gate | Enterprise-only, core loop never scans | **Gap** |
| CI security | No secret-scan/SAST, shellcheck ignored | **Gap** |

---

## 2. Target Architecture (7 Modules + Integration Layer)

The MASTER PROMPT target model is **partially realized**. The redesign converges the three overlapping pipelines (core, enterprise, SDLC 7-stage) into a single configurable phase registry, adds the missing modules, and fixes security/reliability gaps.

```
P-CORE ORCHESTRA (target)
|
+-- 01. ORCHESTRATION CORE
|   +-- Task Coordinator (phase chain, state machine)
|   +-- Agent Scheduler (sequential + parallel dispatch)
|   +-- Workflow Manager (core/enterprise/sdlc-7stage modes)
|   +-- Dependency Manager (file ownership, conflict detection)
|   +-- Execution Manager (budget, timeout, retry, cancellation)
|
+-- 02. AGENT MANAGEMENT
|   +-- Agent Registry (SSOT: bundle/agent-registry.json)
|   +-- Agent Profiles (frontmatter + capabilities)
|   +-- Agent Capabilities (tool allowlists, permission rules)
|   +-- Agent Selection (route-based, project-type inserts)
|   +-- Agent Delegation (controlled, budget-aware)
|
+-- 03. ENGINEERING INTELLIGENCE
|   +-- Repository Analyzer (structure, dependencies, debt)
|   +-- Architecture Analyst (boundaries, invariants)
|   +-- Code Understanding (context injection, six-file)
|   +-- Technical Planning (spec drafting, task breakdown)
|   +-- Context Engineering (memory, FTS, summarization)
|
+-- 04. DEVELOPMENT EXECUTION
|   +-- Coding (implementer, coding-agent)
|   +-- Refactoring (safe, evidence-based)
|   +-- Debugging (systematic, root-cause)
|   +-- Testing (qa-agent, auto-retry, contract validation)
|   +-- Documentation (documentation-writer)
|   +-- Git Operations (commit gate, worktree isolation)
|
+-- 05. QUALITY ENGINE
|   +-- Code Review (review-agent, code-reviewer)
|   +-- Security Review (security-scanner, OWASP, core+enterprise)
|   +-- Test Validation (evidence runner, quality gates)
|   +-- Architecture Validation (invariant checking)
|   +-- Release Readiness (release-manager, rollback plan)
|
+-- 06. GOVERNANCE
|   +-- Execution Budgets (tokens, cost, iterations, time)
|   +-- Iteration Limits (max 8 core, max 16 enterprise)
|   +-- Loop Detection (circular delegation, no-progress)
|   +-- Permission Control (deny-first, least privilege)
|   +-- Human Approval (workflow, escalation, postmortem)
|
+-- 07. OBSERVABILITY
|   +-- Execution Events (lifecycle, phase outcomes)
|   +-- Agent Activity (utilization, model calls, tool usage)
|   +-- Cost Tracking (token accounting, provider pricing)
|   +-- Error Reporting (structured logging, aggregation)
|   +-- Performance Metrics (latency, throughput, SLO)
|
+-- 08. INTEGRATION LAYER (new)
|   +-- MCP Server (tools, resources, prompts, transport)
|   +-- Model Router (provider abstraction, cost-aware routing)
|   +-- Host Adapters (Cursor, OpenCode, Qoder, Kiro, Claude, Codex)
|   +-- Webhook/API Bridge (HTTP server for remote connectors)
```

---

## 3. Converged Phase Model (replaces 3 overlapping pipelines)

**Problem:** Three pipelines with phase ID collisions (`plan`, `review` exist in all three).

**Solution:** Single phase registry with mode-based filtering:

```
Phase Registry (SSOT in constants.js):
  id, category, agent, readonly, exitToken, requiredTokens, approvalAgents, parallelSafe

Modes:
  core       → plan, implement, verify, review (4 phases, sequential)
  sdlc-7stage → plan, design, build, test, review, deploy, operate (7 stages)
  enterprise → 31 phases (idea → continuous-improvement)
  corporate  → per-track SDLC loops + governance committee

Phase ID uniqueness: each phase has a globally unique id (no collisions).
```

---

## 4. Incremental Implementation Plan (autonomous execution)

### Phase A — Critical Security & Reliability (immediate)
- [ ] Fix `context-detector.js:125` → atomic write
- [ ] Fix `project-identity.js:624` → atomic write
- [ ] Security gate: enable OWASP scanning in core loop (not enterprise-only)
- [ ] Add structured logging (levels, timestamps, JSON)
- [ ] Wire up observability metrics pipeline (recordMetric, defineSlo, recordIncident)

### Phase B — Parallel Execution & Dependencies
- [ ] Implement actual parallel phase dispatch (Promise.all for parallelSafe phases)
- [ ] File ownership + conflict detection (SCOPE_CONFLICT already exists in team layer)
- [ ] Worktree isolation for parallel agents

### Phase C — Integration Layer
- [ ] Implement MCP server (tools, resources, prompts, stdio + HTTP)
- [ ] Add model router (provider abstraction, cost-aware routing, fallback)
- [ ] Claude Code installer (.claude/ agents + hooks)
- [ ] Codex installer (.codex/ agents + hooks wiring)

### Phase D — Quality & Cleanup
- [ ] Unify G1-G8 doc taxonomy with 14-name code QUALITY_GATES list
- [ ] Fix end-token mismatches (TEAM_SELECTED vs AGENTS_SELECTED)
- [ ] Remove dead modules (devops.js, self-improvement.js, orchestra-lib.js barrel)
- [ ] CI: add secret-scan job, enforce shellcheck (remove `|| true`)

---

## 4a. Phase A Implementation — Starting Now

Beginning with atomic write fixes and security gate enablement.
