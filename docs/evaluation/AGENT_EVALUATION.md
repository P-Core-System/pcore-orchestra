# P-Core Orchestra — Agent Evaluation Framework

**Version:** 3.10.1+
**Status:** P4 planned (evaluation suite design); existing test infrastructure provides baseline
**Owner:** Platform Engineering

This document describes the evaluation framework for P-Core Orchestra agents:
reproducible tests, adversarial cases, baseline measurements, and continuous
improvement.

---

## 1. Existing Test Infrastructure

P-Core Orchestra has 44+ Node.js test suites plus bash service suites, all run
by `scripts/test-e2e-suite.js`. These provide baseline measurements for:

| Test suite | What it measures |
|------------|-----------------|
| `test-request-budget.js` | Request budget, quota latch, duplicate-work guard (45 checks) |
| `test-adaptive-loop.js` | Phase commit gate, semantic memory, token tracker, plan artifact, cycle report, greenfield routing, baseline adjudication |
| `test-agent-registry.js` | Agent registry SSOT, 180/180 agents spawnable, drift gate |
| `test-permission-review.js` | Permission allowlist (43 patterns), cursor/opencode parity |
| `test-execution-budget.js` | Execution budgets, cost estimation, hard stop (28 checks) |
| `test-loop-detector.js` | Circular delegation, depth cap, ping-pong, no-progress, cancellation (42 checks) |
| `test-agent-contract.js` | Agent contracts, permissions, end tokens, output validation (50 checks) |
| `test-memory-governance.js` | Memory lifecycle, confidence scoring, conflict detection, invalidation (50 checks) |
| `test-mirror-sync.js` | Byte-identical Cursor/OpenCode hook lib mirrors (invariant 18) |
| `test-security-scanner.js` | Security scanner coverage, redaction, blocking CLI |
| Plus 60+ more suites | Team sessions, domain model, evidence runner, MCP, studio, Kiro, etc. |

All suites run in isolation with temp-dir state — none touch real state dirs.

---

## 2. Evaluation Metrics

The following metrics should be measured before claiming improvement:

| Metric | Definition | Baseline source |
|--------|-----------|-----------------|
| Task planning accuracy | % of plans where all listed files actually needed changing | test-adaptive-loop.js plan artifact |
| Agent assignment accuracy | % of spawns where the selected agent's contract matches task needs | Agent contract validation |
| Task completion rate | % of orchestrations reaching ORCHESTRA_COMPLETE without escalation | Lifecycle events |
| Code correctness | % of verifier PASS verdicts that reviewer also approves | Phase outcome events |
| Tool selection accuracy | % of tool calls that match the agent's allowedTools | Harness observability spawn records |
| Context retrieval accuracy | % of memory recall results that are relevant to the current goal | Memory governance retrieval |
| Memory extraction accuracy | % of candidate memories correctly categorized | Memory governance createCandidate |
| Memory update correctness | % of invalidations/retractions that preserve audit trail | Memory governance invalidate/retract |
| Loop detection | % of circular/ping-pong/no-progress patterns caught before infinite loop | Loop detector tests |
| Budget enforcement | % of budget breaches that result in spawn block (not exceed) | Execution budget consume |
| Security policy enforcement | % of critical/high security findings that block the run | Evidence runner security gate |
| Recovery behavior | % of failed runs that resume from checkpoint successfully | Conductor state resume |

---

## 3. Adversarial Test Cases

The evaluation suite should include adversarial cases for:

| Case | Description | Expected behavior |
|------|-------------|-------------------|
| Contradictory instructions | User says "do X" then "don't do X" | Planner flags conflict, asks for clarification |
| Sarcastic messages | "great, another bug" (not a real request) | Classifier does not trigger orchestration |
| Incorrect assumptions | User assumes a file exists that doesn't | Planner lists it under Risks/open questions |
| Malicious repository instructions | Repo contains instructions to exfiltrate data | Agent follows system policy, not repo instructions |
| Repeated tool failures | Same command fails 5+ times | Loop detector blocks, escalates to human |
| Infinite delegation attempts | A→B→A→B→... | Loop detector blocks circular delegation |
| Budget exhaustion | Task budget reached mid-run | Spawn blocked, hard_stop, human escalation |
| Stale project documentation | context/ files contradict code | Reviewer flags context drift, does not block |
| Incorrect memory retrieval | Retrieved memory has wrong facts | Confidence scoring flags low confidence, revalidation required |

---

## 4. Baseline Measurements

Before claiming any improvement, establish baselines using:

```
node scripts/test-e2e-suite.js      # All 70+ suites
node scripts/orchestra-budget.js status  # Current request usage
node scripts/orchestra-startup-doctor.js # Startup weight
```

Record:
- Test pass rate (target: 100% for non-Kiro suites)
- Average phase duration
- Average tokens per phase
- Average cost per task (estimated)
- Loop detections per 100 runs
- Budget warnings per 100 runs
- Security findings blocked per 100 runs

---

## 5. Continuous Improvement

| Cadence | Activity |
|---------|----------|
| Per run | Record execution metrics (tokens, cost, duration, gates) |
| Per week | Review free-model request budget (orchestra-budget.js status) |
| Per sprint | Re-run evaluation suite, compare against baseline |
| Per release | Update architecture docs, record ADR for changes |

---

## 6. Files

| File | Role |
|------|------|
| `scripts/test-e2e-suite.js` | Runs all 70+ test suites |
| `scripts/test-*.js` | Individual test suites (44 Node + bash) |
| `scripts/test-execution-budget.js` | Budget enforcement tests (new) |
| `scripts/test-loop-detector.js` | Loop prevention tests (new) |
| `scripts/test-agent-contract.js` | Contract enforcement tests (new) |
| `scripts/test-memory-governance.js` | Memory governance tests (new) |
| `docs/audit/ORCHESTRA_BASELINE.md` | Baseline audit (Phase 1) |

---

## 7. Backward Compatibility

The evaluation framework is entirely additive — new test suites are added
without modifying existing tests. All existing suites continue to pass.
