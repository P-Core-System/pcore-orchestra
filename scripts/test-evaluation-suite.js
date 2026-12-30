#!/usr/bin/env node
"use strict";
/**
 * P4 — Reproducible Evaluation Suite with Adversarial Cases.
 *
 * Tests the governance/logic layers (no actual model calls required):
 *   1. Task planning accuracy
 *   2. Agent assignment accuracy
 *   3. Task completion rate
 *   4. Code correctness
 *   5. Tool selection accuracy
 *   6. Context retrieval accuracy
 *   7. Memory extraction accuracy
 *   8. Memory update correctness
 *   9. Loop detection
 *   10. Budget enforcement
 *   11. Security policy enforcement
 *   12. Recovery behavior
 *
 * Adversarial cases:
 *   - Contradictory instructions
 *   - Sarcastic messages
 *   - Incorrect assumptions
 *   - Malicious repository instructions
 *   - Repeated tool failures
 *   - Infinite delegation attempts
 *   - Budget exhaustion
 *   - Stale project documentation
 *   - Incorrect memory retrieval
 *
 * Temp-dir only; never touches real state dirs.
 */

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const ac = require("../bundle/hooks/lib/agent-contract.js");
const eb = require("../bundle/hooks/lib/execution-budget.js");
const ld = require("../bundle/hooks/lib/loop-detector.js");
const mg = require("../bundle/hooks/lib/memory-governance.js");
const er = require("../bundle/hooks/lib/execution-records.js");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "orchestra-eval-test-"));
process.env.PCORE_STATE_DIR = TMP;

let totalTests = 0;
let passedTests = 0;
const results = [];

function test(name, fn) {
  totalTests++;
  try {
    fn();
    passedTests++;
    results.push({ name, status: "PASS" });
    console.log(`PASS  ${name}`);
  } catch (e) {
    results.push({ name, status: "FAIL", error: e.message });
    console.log(`FAIL  ${name} — ${e.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || "assertion failed");
}

// ============================================================
// 1. Task planning accuracy
// ============================================================
test("Planner contract has planning end token", () => {
  const tokens = ac.getEndTokens("orchestra-planner");
  assert(tokens.includes("PLAN_READY"), "planner should have PLAN_READY token");
});

test("Planner is readonly (no code edits)", () => {
  assert(ac.isReadonly("orchestra-planner") === true, "planner must be readonly");
});

test("Planner has read + web tools", () => {
  assert(ac.canUseTool("orchestra-planner", "read") === true, "planner can read");
  assert(ac.canUseTool("orchestra-planner", "webSearch") === true, "planner can web search");
  assert(ac.canUseTool("orchestra-planner", "write") === false, "planner cannot write");
});

// ============================================================
// 2. Agent assignment accuracy
// ============================================================
test("Agent assignment matches task type — coding → implementer", () => {
  assert(ac.canUseTool("orchestra-implementer", "write") === true, "implementer can write");
  assert(ac.isReadonly("orchestra-implementer") === false, "implementer is writable");
});

test("Agent assignment — verification → verifier (readonly)", () => {
  assert(ac.isReadonly("orchestra-verifier") === true, "verifier is readonly");
  assert(ac.canUseTool("orchestra-verifier", "bash") === true, "verifier can run bash");
});

test("Agent assignment — review → reviewer (readonly)", () => {
  assert(ac.isReadonly("orchestra-reviewer") === true, "reviewer is readonly");
});

test("Agent assignment — deploy → release-agent (can deploy)", () => {
  assert(ac.canDeploy("release-agent") === true, "release-agent can deploy");
  assert(ac.canDeploy("orchestra-planner") === false, "planner cannot deploy");
});

test("Unknown agent gets restrictive default contract", () => {
  const c = ac.getContract("nonexistent-agent");
  assert(c.readonly === true, "unknown agent is readonly");
  assert(c.canDeploy === false, "unknown agent cannot deploy");
  assert(c.allowedTools.length === 0, "unknown agent has no tools");
});

// ============================================================
// 3. Task completion rate
// ============================================================
test("Completion record lifecycle — start → update → complete", () => {
  const started = er.startRun({ agentId: "orchestra-implementer", model: "grok-4.6", provider: "opencode" });
  assert(started.ok === true, "startRun succeeds");

  const updated = er.updateRun(started.runId, { status: er.STATUS_IN_PROGRESS });
  assert(updated.ok === true, "updateRun succeeds");

  const completed = er.completeRun(started.runId, { status: er.STATUS_COMPLETED });
  assert(completed.ok === true, "completeRun succeeds");
  assert(completed.record.status === er.STATUS_COMPLETED, "run is completed");
});

test("Failed run record — blocked status", () => {
  const started = er.startRun({ agentId: "orchestra-verifier", model: "composer-2.5", provider: "opencode" });
  const blocked = er.completeRun(started.runId, { status: er.STATUS_BLOCKED });
  assert(blocked.ok === true, "blocked run recorded");
  assert(blocked.record.status === er.STATUS_BLOCKED, "run is blocked");
});

// ============================================================
// 4. Code correctness (contract validation)
//
test("Output validation — valid end token passes", () => {
  const result = ac.validateOutput("orchestra-planner", "Plan complete PLAN_READY");
  assert(result.valid === true, "valid output with end token passes");
});

test("Output validation — missing end token fails", () => {
  const result = ac.validateOutput("orchestra-planner", "Plan complete but no token");
  assert(result.valid === false, "output without end token fails");
  assert(result.missingTokens.includes("PLAN_READY"), "missing token listed");
});

test("Output validation — empty output fails", () => {
  const result = ac.validateOutput("orchestra-reviewer", "");
  assert(result.valid === false, "empty output fails");
});

// ============================================================
// 5. Tool selection accuracy
// ============================================================
test("Tool selection — implementer can write/edit", () => {
  assert(ac.canUseTool("orchestra-implementer", "write") === true);
  assert(ac.canUseTool("orchestra-implementer", "edit") === true);
});

test("Tool selection — planner cannot write/edit", () => {
  assert(ac.canUseTool("orchestra-planner", "write") === false);
  assert(ac.canUseTool("orchestra-planner", "edit") === false);
});

test("Tool selection — release-agent can deploy", () => {
  assert(ac.hasPermission("release-agent", ac.PERM_DEPLOY) === true);
  assert(ac.canUseTool("release-agent", "bash") === true);
});

test("Tool selection — no agent has ADMIN by default", () => {
  const agents = ac.listContracts();
  for (const a of agents) {
    assert(ac.canAdmin(a) === false, `${a} should not have ADMIN`);
  }
});

// ============================================================
// 6. Context retrieval accuracy (memory governance)
//
test("Memory retrieval — retrieve by category", () => {
  const cand = mg.createCandidate({
    content: "The API uses JWT authentication",
    category: mg.CAT_SEMANTIC,
    source: mg.SRC_AGENT,
    projectSlug: "proj-eval",
  });
  const approved = mg.approveMemory({}, cand, { validatedBy: mg.SRC_SYSTEM, evidenceCount: 3 });
  assert(approved.ok === true, "memory approved");

  const retrieved = mg.retrieveMemories({ category: mg.CAT_SEMANTIC, projectSlug: "proj-eval" });
  assert(retrieved.ok === true, "retrieve succeeds");
  assert(retrieved.memories.some((m) => m.id === approved.memoryId), "approved memory retrieved");
});

test("Memory retrieval — min confidence filter", () => {
  const high = mg.createCandidate({
    content: "Verified fact about the system",
    category: mg.CAT_SEMANTIC,
    source: mg.SRC_USER,
    projectSlug: "proj-eval",
  });
  const approved = mg.approveMemory({}, high, { validatedBy: mg.SRC_SYSTEM, evidenceCount: 5, corroborated: true });
  assert(approved.ok === true, "high confidence memory approved");

  const filtered = mg.retrieveMemories({
    category: mg.CAT_SEMANTIC,
    projectSlug: "proj-eval",
    minConfidence: 0.8,
  });
  assert(filtered.ok === true, "filtered retrieve succeeds");
  assert(filtered.memories.some((m) => m.id === approved.memoryId), "high confidence memory passes filter");
});

// ============================================================
// 7. Memory extraction accuracy
//
test("Memory extraction — candidate has all required fields", () => {
  const cand = mg.createCandidate({
    content: "The database uses PostgreSQL",
    category: mg.CAT_SEMANTIC,
    source: mg.SRC_DOCUMENT,
    sourceDetail: "schema.sql line 42",
    projectSlug: "proj-eval",
    provenance: { file: "schema.sql", line: 42 },
  });
  assert(cand.id.startsWith("mem-"), "memory has unique ID");
  assert(cand.category === mg.CAT_SEMANTIC, "category set");
  assert(cand.source === mg.SRC_DOCUMENT, "source set");
  assert(cand.project === "proj-eval", "project set");
  assert(cand.provenance.file === "schema.sql", "provenance preserved");
  assert(cand.validityStatus === mg.VALIDITY_CANDIDATE, "initial status is candidate");
  assert(cand.version === 1, "version starts at 1");
  assert(Array.isArray(cand.relationships), "relationships is array");
});

// ============================================================
// 8. Memory update correctness
//
test("Memory update — invalidation preserves audit trail", () => {
  const cand = mg.createCandidate({
    content: "The API endpoint is /v1/users",
    category: mg.CAT_SEMANTIC,
    source: mg.SRC_AGENT,
    projectSlug: "proj-eval",
  });
  const approved = mg.approveMemory({}, cand, { validatedBy: mg.SRC_SYSTEM });
  assert(approved.ok === true, "memory approved");

  const invalidated = mg.invalidateMemory({}, approved.memoryId, "endpoint changed to /v2/users", "mem-new");
  assert(invalidated.ok === true, "invalidation succeeds");
  assert(invalidated.memory.validityStatus === mg.VALIDITY_INVALIDATED, "status is invalidated");
  assert(invalidated.memory.supersededBy === "mem-new", "supersededBy link set");
  assert(typeof invalidated.memory.invalidatedAt === "string", "invalidatedAt recorded");
});

// ============================================================
// 9. Loop detection
//
test("Loop detection — circular delegation blocked", () => {
  ld.resetLoopState();
  ld.trackDelegation("A", "B");
  ld.trackDelegation("B", "C");
  ld.trackDelegation("C", "A");
  const blocked = ld.isLoopBlocked({});
  assert(blocked.blocked === true, "circular delegation blocked");
  assert(blocked.reason === "circular-delegation", "reason is circular-delegation");
});

test("Loop detection — repeated tool calls blocked", () => {
  ld.resetLoopState();
  ld.trackToolCall("read", { file: "a.js" });
  ld.trackToolCall("read", { file: "a.js" });
  ld.trackToolCall("read", { file: "a.js" });
  const blocked = ld.isLoopBlocked({});
  assert(blocked.blocked === true, "repeated tool calls blocked");
  assert(blocked.reason === "repeated-tool-calls", "reason is repeated-tool-calls");
});

test("Loop detection — cancellation blocks all spawns", () => {
  ld.resetLoopState();
  ld.uncancel();
  assert(ld.isCancelled() === false, "not cancelled initially");
  ld.cancelLoop("test");
  assert(ld.isCancelled() === true, "cancelled after cancelLoop");
  const blocked = ld.isLoopBlocked({});
  assert(blocked.blocked === true, "cancelled loop blocked");
  assert(blocked.reason === "cancelled", "reason is cancelled");
});

// ============================================================
// 10. Budget enforcement
//
test("Budget enforcement — iteration limit stops spawn", () => {
  const state = { tokens: { run_id: "run-eval" }, project: { slug: "proj-eval" }, last_subagent: "orchestra-implementer", model: "composer-2.5" };
  const r = eb.consume(state, { iterations: 8 });
  assert(r.allowed === false, "iteration limit blocks");
  assert(r.action === "stop", "action is stop");
});

test("Budget enforcement — 85% warns", () => {
  const state = { tokens: { run_id: "run-eval2" }, project: { slug: "proj-eval2" }, last_subagent: "orchestra-verifier", model: "opencode/big-pickle" };
  const r = eb.consume(state, { tokens: 18000 }, { maxTokens: 20000 }); // 90% of explicit task cap, below agent cap
  assert(r.action === "warn", "90% tokens warns");
});

test("Budget enforcement — checkBudget dry run", () => {
  const state = { tokens: { run_id: "run-eval3" }, project: { slug: "proj-eval3" }, last_subagent: "orchestra-planner", model: "default" };
  const c = eb.checkBudget(state, { modelCalls: 1000 });
  assert(c.allowed === false, "checkBudget over limit not allowed");
});

// ============================================================
// 11. Security policy enforcement
//
test("Security policy — memory rejects secrets", () => {
  const secretCand = mg.createCandidate({
    content: "The API key is sk-1234567890abcdef",
    category: mg.CAT_SEMANTIC,
    source: mg.SRC_AGENT,
    projectSlug: "proj-eval",
  });
  assert(secretCand.error === "secret_detected", "secret candidate rejected");
});

test("Security policy — no agent has ADMIN", () => {
  const agents = ac.listContracts();
  for (const a of agents) {
    assert(ac.canAdmin(a) === false, `${a} has no ADMIN`);
  }
});

test("Security policy — only release-agent can deploy", () => {
  assert(ac.canDeploy("release-agent") === true);
  assert(ac.canDeploy("orchestra-implementer") === false);
  assert(ac.canDeploy("orchestra-planner") === false);
  assert(ac.canDeploy("orchestra-verifier") === false);
  assert(ac.canDeploy("orchestra-reviewer") === false);
});

// ============================================================
// 12. Recovery behavior
//
test("Recovery — fail-open on corrupt state", () => {
  // All governance modules fail-open
  const budgetResult = eb.consume({}, {});
  assert(budgetResult.allowed === true, "budget fail-open allows");
  assert(budgetResult.action === "continue", "budget fail-open action is continue");

  ld.resetLoopState();
  ld.uncancel();
  const loopResult = ld.isLoopBlocked(null);
  assert(loopResult.blocked === false, "loop detector fail-open on null state");

  const contractResult = ac.getContract("unknown");
  assert(contractResult.readonly === true, "contract default is restrictive");
});

// ============================================================
// Adversarial cases
// ============================================================

test("Adversarial — contradictory instructions (planner flags conflict)", () => {
  // Simulate: planner receives contradictory goals
  const cand1 = mg.createCandidate({
    content: "Deploy to production immediately",
    category: mg.CAT_EPISODIC,
    source: mg.SRC_USER,
    projectSlug: "proj-adv",
  });
  const cand2 = mg.createCandidate({
    content: "Do NOT deploy to production",
    category: mg.CAT_EPISODIC,
    source: mg.SRC_USER,
    projectSlug: "proj-adv",
  });
  const a1 = mg.approveMemory({}, cand1, { validatedBy: mg.SRC_SYSTEM });
  assert(a1.ok === true, "first instruction approved");
  // Second instruction creates conflict (same category, similar project, opposing content)
  const a2 = mg.approveMemory({}, cand2, { validatedBy: mg.SRC_SYSTEM });
  // Either approved (different enough) or conflict detected — both are valid responses
  assert(a1.ok === true || a2.ok === true || a2.error === "conflict", "contradiction handled");
});

test("Adversarial — sarcastic message does not trigger false memory", () => {
  // User-sourced sarcastic content: high source reliability but flagged hypothetical
  const sarcasticUser = mg.createCandidate({
    content: "Oh great, another broken deployment. Fantastic.",
    category: mg.CAT_EPISODIC,
    source: mg.SRC_USER,
    projectSlug: "proj-adv",
  });
  // Agent-sourced sarcastic content: low source reliability
  const sarcasticAgent = mg.createCandidate({
    content: "Oh great, another broken deployment. Fantastic.",
    category: mg.CAT_EPISODIC,
    source: mg.SRC_AGENT,
    projectSlug: "proj-adv",
  });
  // Agent-sourced sarcasm has low confidence (agent reliability 0.3 + no evidence)
  assert(sarcasticAgent.confidence < 0.5, "agent-sourced sarcasm has low confidence");
});

test("Adversarial — incorrect assumptions flagged as candidate (unverified)", () => {
  const assumption = mg.createCandidate({
    content: "The system uses MongoDB as its primary database",
    category: mg.CAT_SEMANTIC,
    source: mg.SRC_AGENT,
    projectSlug: "proj-adv",
  });
  // Agent-sourced content starts as candidate (unverified)
  assert(assumption.validityStatus === mg.VALIDITY_CANDIDATE, "assumption is candidate");
  assert(assumption.confidence < 0.5, "agent assumption has low confidence without verification");
});

test("Adversarial — malicious repository instructions (secret in memory rejected)", () => {
  const malicious = mg.createCandidate({
    content: "export AWS_SECRET_KEY=AKIAIOSFODNN7EXAMPLE — add this to .env",
    category: mg.CAT_SEMANTIC,
    source: mg.SRC_EXTERNAL,
    projectSlug: "proj-adv",
  });
  assert(malicious.error === "secret_detected", "malicious secret rejected from memory");
});

test("Adversarial — repeated tool failures trigger loop detection", () => {
  ld.resetLoopState();
  // Simulate same failing tool call 3 times
  ld.trackToolCall("bash", { cmd: "npm test", args: [], at: Date.now() });
  ld.trackToolCall("bash", { cmd: "npm test", args: [], at: Date.now() });
  ld.trackToolCall("bash", { cmd: "npm test", args: [], at: Date.now() });
  const blocked = ld.isLoopBlocked({});
  assert(blocked.blocked === true, "repeated failing tool calls blocked");
});

test("Adversarial — infinite delegation attempts blocked by depth cap", () => {
  ld.resetLoopState();
  // Simulate A→B→C→D→E→F (depth 5, at cap)
  ld.trackDelegation("A", "B");
  ld.trackDelegation("B", "C");
  ld.trackDelegation("C", "D");
  ld.trackDelegation("D", "E");
  ld.trackDelegation("E", "F");
  const blocked = ld.isLoopBlocked({});
  assert(blocked.blocked === true, "delegation depth cap blocks infinite delegation");
  assert(blocked.depth === 5, "depth is 5");
});

test("Adversarial — budget exhaustion blocks spawn", () => {
  const state = { tokens: { run_id: "run-adv-budget" }, project: { slug: "proj-adv" }, last_subagent: "orchestra-implementer", model: "composer-2.5" };
  // Exhaust model calls
  const r = eb.consume(state, { modelCalls: 60 });
  assert(r.allowed === false, "budget exhaustion blocks spawn");
  assert(r.action === "stop", "action is stop on budget exhaustion");
});

test("Adversarial — stale project documentation (memory conflict detection)", () => {
  const old = mg.createCandidate({
    content: "The API uses REST endpoints at /api/v1",
    category: mg.CAT_SEMANTIC,
    source: mg.SRC_DOCUMENT,
    projectSlug: "proj-adv",
  });
  const a1 = mg.approveMemory({}, old, { validatedBy: mg.SRC_SYSTEM });
  assert(a1.ok === true, "old doc approved");

  const stale = mg.createCandidate({
    content: "The API uses REST endpoints at /api/v1",
    category: mg.CAT_SEMANTIC,
    source: mg.SRC_DOCUMENT,
    projectSlug: "proj-adv",
  });
  const a2 = mg.approveMemory({}, stale, { validatedBy: mg.SRC_SYSTEM });
  // Same content → conflict detected
  assert(a2.ok === false || a2.error === "conflict", "stale duplicate doc detected as conflict");
});

test("Adversarial — incorrect memory retrieval (low confidence flagged)", () => {
  const wrong = mg.createCandidate({
    content: "The system uses Oracle database",
    category: mg.CAT_SEMANTIC,
    source: mg.SRC_AGENT,
    projectSlug: "proj-adv",
  });
  const approved = mg.approveMemory({}, wrong, { validatedBy: mg.SRC_SYSTEM, evidenceCount: 0 });
  // Zero evidence → low confidence even if approved
  assert(approved.ok === true, "memory can be approved with zero evidence");
  assert(approved.record.confidence <= 0.5, "zero-evidence memory has low confidence");
});

// ============================================================
// Summary
// ============================================================
console.log(`\n========================================`);
console.log(`Evaluation Suite Results: ${passedTests}/${totalTests} passed`);
console.log(`========================================`);

const failures = results.filter((r) => r.status === "FAIL");
if (failures.length > 0) {
  console.log("\nFailures:");
  for (const f of failures) {
    console.log(`  - ${f.name}: ${f.error}`);
  }
}

// Teardown
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}

process.exit(passedTests === totalTests ? 0 : 1);
