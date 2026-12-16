"use strict";

/**
 * Agent Contract Schema — P1 reliable orchestration lifecycle and task contracts.
 *
 * Defines a formal, machine-readable contract for every agent that can be
 * spawned by the orchestra. A contract specifies:
 *   - responsibility: human-readable statement of what the agent owns
 *   - input: expected input fields (names + descriptions)
 *   - output: expected output fields + end tokens
 *   - allowedTools: tools the agent may use (subset of host capabilities)
 *   - permissionBoundaries: READ/WRITE/EXECUTE/DEPLOY/ADMIN classification
 *   - executionLimits: max steps, duration, retries, model calls, tokens
 *   - failureHandling: what to do on failure (retry, escalate, abort)
 *   - completionCriteria: how the agent knows it's done
 *
 * Contracts are used by the conductor to validate agent selection, by the
 * spawn adapter to enforce tool/permission boundaries, and by the verifier
 * to check that an agent's output matches its contract.
 *
 * All functions are pure/safe — never throw. Unknown agents get a default
 * restrictive contract (readonly, no tools, no deploy/admin).
 */

const fs = require("node:fs");
const path = require("node:path");

// --- Permission levels ---
const PERM_READ = "READ";
const PERM_WRITE = "WRITE";
const PERM_EXECUTE = "EXECUTE";
const PERM_DEPLOY = "DEPLOY";
const PERM_ADMIN = "ADMIN";

// --- Default contract (restrictive: agents must opt into capabilities) ---
const DEFAULT_CONTRACT = {
  name: "unknown",
  responsibility: "No contract defined — agent must not be used autonomously",
  input: [],
  output: [],
  endTokens: [],
  allowedTools: [],
  permissionBoundaries: [PERM_READ],
  executionLimits: {
    maxSteps: 20,
    maxDurationMs: 10 * 60 * 1000,
    maxToolCalls: 10,
    maxModelCalls: 5,
    maxTokens: 20000,
    maxRetryAttempts: 1,
  },
  failureHandling: {
    onFailure: "escalate", // escalate | retry | abort | continue
    maxRetries: 1,
    escalateTo: "human",
  },
  completionCriteria: "No completion criteria defined",
  readonly: true,
  canDeploy: false,
  canAdmin: false,
};

// --- Built-in agent contracts ---
// These formalize the existing agent frontmatter into machine-readable contracts.
const AGENT_CONTRACTS = new Map();

// Core loop agents
AGENT_CONTRACTS.set("orchestra-planner", {
  name: "orchestra-planner",
  responsibility: "Research codebase and produce a short implementation plan. No code edits.",
  input: ["goal", "projectContext", "memoryContext"],
  output: ["plan", "filesToTouch", "gitCommitStrategy", "risks", "doneWhen"],
  endTokens: ["PLAN_READY"],
  allowedTools: ["read", "grep", "glob", "webFetch", "webSearch"],
  permissionBoundaries: [PERM_READ],
  executionLimits: {
    maxSteps: 40,
    maxDurationMs: 15 * 60 * 1000,
    maxToolCalls: 30,
    maxModelCalls: 10,
    maxTokens: 10000,
    maxRetryAttempts: 1,
  },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "human" },
  completionCriteria: "Plan is actionable, under 100 lines, ends with PLAN_READY",
  readonly: true,
  canDeploy: false,
  canAdmin: false,
});

AGENT_CONTRACTS.set("orchestra-implementer", {
  name: "orchestra-implementer",
  responsibility: "Implement the approved plan with minimal scope. Only the implementer writes code.",
  input: ["plan", "filesToTouch", "gitCommitStrategy"],
  output: ["implemented", "filesChanged", "validationRun", "orderedStepEvidence", "gitCommit"],
  endTokens: ["IMPLEMENT_DONE"],
  allowedTools: ["bash", "read", "write", "edit", "glob", "grep", "webFetch", "webSearch"],
  permissionBoundaries: [PERM_READ, PERM_WRITE, PERM_EXECUTE],
  executionLimits: {
    maxSteps: 200,
    maxDurationMs: 30 * 60 * 1000,
    maxToolCalls: 100,
    maxModelCalls: 30,
    maxTokens: 30000,
    maxRetryAttempts: 2,
  },
  failureHandling: { onFailure: "retry", maxRetries: 2, escalateTo: "human" },
  completionCriteria: "All plan items implemented, code committed, ends with IMPLEMENT_DONE",
  readonly: false,
  canDeploy: false,
  canAdmin: false,
});

AGENT_CONTRACTS.set("orchestra-verifier", {
  name: "orchestra-verifier",
  responsibility: "Run tests, linters, and smoke checks. Read-only — does not fix code.",
  input: ["plan", "doneWhen", "aiWorkflowRules"],
  output: ["checksRun", "gitStatus", "diffReview", "gaps", "verdict"],
  endTokens: ["VERIFY_PASS", "VERIFY_FAIL"],
  allowedTools: ["bash", "read", "grep", "glob", "webFetch", "webSearch"],
  permissionBoundaries: [PERM_READ, PERM_EXECUTE],
  executionLimits: {
    maxSteps: 60,
    maxDurationMs: 20 * 60 * 1000,
    maxToolCalls: 40,
    maxModelCalls: 10,
    maxTokens: 15000,
    maxRetryAttempts: 1,
  },
  failureHandling: { onFailure: "report", maxRetries: 0, escalateTo: "implementer" },
  completionCriteria: "All required checks run, each with PASS/FAIL, ends with VERIFY_PASS or VERIFY_FAIL",
  readonly: true,
  canDeploy: false,
  canAdmin: false,
});

AGENT_CONTRACTS.set("orchestra-reviewer", {
  name: "orchestra-reviewer",
  responsibility: "Final review for scope, quality, and doc sync. Read-only.",
  input: ["plan", "implementationDiff", "verdict"],
  output: ["reviewSummary", "findings", "contextDrift", "gitReview", "verdict"],
  endTokens: ["ORCHESTRA_COMPLETE", "FIX_REQUIRED"],
  allowedTools: ["bash", "read", "grep", "glob", "webFetch", "webSearch"],
  permissionBoundaries: [PERM_READ],
  executionLimits: {
    maxSteps: 30,
    maxDurationMs: 10 * 60 * 1000,
    maxToolCalls: 20,
    maxModelCalls: 5,
    maxTokens: 8000,
    maxRetryAttempts: 1,
  },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "human" },
  completionCriteria: "All quality gates green, ends with ORCHESTRA_COMPLETE or FIX_REQUIRED",
  readonly: true,
  canDeploy: false,
  canAdmin: false,
});

// SDLC 7-stage agents
AGENT_CONTRACTS.set("ai-trigger", {
  name: "ai-trigger",
  responsibility: "Issue readiness scoring — determines if an issue is ready for design.",
  input: ["issue", "context"],
  output: ["readinessScore", "readinessAssessment"],
  endTokens: ["ISSUE_READY"],
  allowedTools: ["read", "grep", "glob"],
  permissionBoundaries: [PERM_READ],
  executionLimits: { maxSteps: 20, maxDurationMs: 10 * 60 * 1000, maxToolCalls: 15, maxModelCalls: 5, maxTokens: 8000, maxRetryAttempts: 1 },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "human" },
  completionCriteria: "Issue readiness scored, ends with ISSUE_READY",
  readonly: true, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("product-owner", {
  name: "product-owner",
  responsibility: "Scope approval and acceptance criteria. Gates entry to design.",
  input: ["goal", "acceptanceCriteria"],
  output: ["scope", "acceptanceCriteria", "readinessScore"],
  endTokens: ["SCOPE_APPROVED", "SCOPE_REJECTED"],
  allowedTools: ["read", "grep", "glob"],
  permissionBoundaries: [PERM_READ],
  executionLimits: { maxSteps: 20, maxDurationMs: 10 * 60 * 1000, maxToolCalls: 15, maxModelCalls: 5, maxTokens: 8000, maxRetryAttempts: 1 },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "human" },
  completionCriteria: "Scope approved or rejected, ends with SCOPE_APPROVED or SCOPE_REJECTED",
  readonly: true, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("architect", {
  name: "architect",
  responsibility: "Draft and refine technical spec. No spec, no design sign-off.",
  input: ["scope", "acceptanceCriteria"],
  output: ["spec", "systemBoundaries", "dataModels", "apiSurfaces"],
  endTokens: ["SPEC_DRAFTED", "SPEC_REFINED", "SPEC_REJECTED"],
  allowedTools: ["read", "grep", "glob", "webFetch", "webSearch"],
  permissionBoundaries: [PERM_READ],
  executionLimits: { maxSteps: 40, maxDurationMs: 15 * 60 * 1000, maxToolCalls: 30, maxModelCalls: 10, maxTokens: 12000, maxRetryAttempts: 1 },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "tech-lead" },
  completionCriteria: "Spec complete with boundaries and invariants, ends with SPEC_DRAFTED/SPEC_REFINED/SPEC_REJECTED",
  readonly: true, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("tech-lead", {
  name: "tech-lead",
  responsibility: "Design sign-off and technical review.",
  input: ["spec", "designFeedback"],
  output: ["designDecision", "signOff"],
  endTokens: ["DESIGN_SIGNED_OFF"],
  allowedTools: ["read", "grep", "glob"],
  permissionBoundaries: [PERM_READ],
  executionLimits: { maxSteps: 30, maxDurationMs: 10 * 60 * 1000, maxToolCalls: 20, maxModelCalls: 5, maxTokens: 10000, maxRetryAttempts: 1 },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "human" },
  completionCriteria: "Design signed off, ends with DESIGN_SIGNED_OFF",
  readonly: true, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("coding-agent", {
  name: "coding-agent",
  responsibility: "SDLC Build stage implementation. Writes code per approved design.",
  input: ["design", "codeReady"],
  output: ["implementation", "buildResult"],
  endTokens: ["BUILD_COMPLETE"],
  allowedTools: ["bash", "read", "write", "edit", "glob", "grep"],
  permissionBoundaries: [PERM_READ, PERM_WRITE, PERM_EXECUTE],
  executionLimits: { maxSteps: 100, maxDurationMs: 30 * 60 * 1000, maxToolCalls: 80, maxModelCalls: 25, maxTokens: 25000, maxRetryAttempts: 2 },
  failureHandling: { onFailure: "retry", maxRetries: 2, escalateTo: "engineer" },
  completionCriteria: "Build complete, ends with BUILD_COMPLETE",
  readonly: false, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("engineer", {
  name: "engineer",
  responsibility: "PR approval and code quality gate for build stage.",
  input: ["code", "pr"],
  output: ["approval", "qualityAssessment"],
  endTokens: ["PR_APPROVED"],
  allowedTools: ["read", "grep", "glob"],
  permissionBoundaries: [PERM_READ],
  executionLimits: { maxSteps: 30, maxDurationMs: 10 * 60 * 1000, maxToolCalls: 20, maxModelCalls: 5, maxTokens: 8000, maxRetryAttempts: 1 },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "human" },
  completionCriteria: "PR approved or rejected, ends with PR_APPROVED",
  readonly: true, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("qa-agent", {
  name: "qa-agent",
  responsibility: "Test writing and execution. No tests, no test pass.",
  input: ["plan", "acceptanceCriteria"],
  output: ["testSuites", "testResults", "coverage"],
  endTokens: ["TESTS_PASS", "TESTS_FAIL"],
  allowedTools: ["bash", "read", "write", "edit", "glob", "grep"],
  permissionBoundaries: [PERM_READ, PERM_WRITE, PERM_EXECUTE],
  executionLimits: { maxSteps: 60, maxDurationMs: 20 * 60 * 1000, maxToolCalls: 50, maxModelCalls: 15, maxTokens: 20000, maxRetryAttempts: 2 },
  failureHandling: { onFailure: "retry", maxRetries: 2, escalateTo: "coding-agent" },
  completionCriteria: "All tests pass, ends with TESTS_PASS or TESTS_FAIL",
  readonly: false, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("auto-retry", {
  name: "auto-retry",
  responsibility: "Fix loop for test failures (max 3 attempts).",
  input: ["testFailures", "errorDetails"],
  output: ["fixAttempt", "retryResult"],
  endTokens: ["TESTS_PASSING"],
  allowedTools: ["read", "grep", "glob"],
  permissionBoundaries: [PERM_READ],
  executionLimits: { maxSteps: 30, maxDurationMs: 15 * 60 * 1000, maxToolCalls: 20, maxModelCalls: 10, maxTokens: 10000, maxRetryAttempts: 3 },
  failureHandling: { onFailure: "escalate", maxRetries: 3, escalateTo: "coding-agent" },
  completionCriteria: "Tests pass after retry loop, ends with TESTS_PASSING",
  readonly: true, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("review-agent", {
  name: "review-agent",
  responsibility: "First-pass PR review for SDLC review stage.",
  input: ["pr", "testResults"],
  output: ["reviewFindings", "approvalDecision"],
  endTokens: ["REVIEW_APPROVED"],
  allowedTools: ["read", "grep", "glob"],
  permissionBoundaries: [PERM_READ],
  executionLimits: { maxSteps: 40, maxDurationMs: 15 * 60 * 1000, maxToolCalls: 30, maxModelCalls: 8, maxTokens: 12000, maxRetryAttempts: 1 },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "human" },
  completionCriteria: "Review complete, ends with REVIEW_APPROVED",
  readonly: true, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("release-agent", {
  name: "release-agent",
  responsibility: "Flagged rollout and canary deployment.",
  input: ["releaseCandidate", "rolloutPlan"],
  output: ["rolloutResult", "canaryStatus"],
  endTokens: ["ROLLOUT_COMPLETE"],
  allowedTools: ["read", "bash", "grep", "glob"],
  permissionBoundaries: [PERM_READ, PERM_EXECUTE, PERM_DEPLOY],
  executionLimits: { maxSteps: 60, maxDurationMs: 30 * 60 * 1000, maxToolCalls: 40, maxModelCalls: 10, maxTokens: 15000, maxRetryAttempts: 1 },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "release-manager" },
  completionCriteria: "Rollout complete, ends with ROLLOUT_COMPLETE",
  readonly: true, canDeploy: true, canAdmin: false,
});

AGENT_CONTRACTS.set("release-manager", {
  name: "release-manager",
  responsibility: "Production approval and release coordination.",
  input: ["rolloutResult", "releasePlan"],
  output: ["releaseApproval", "releaseNotes"],
  endTokens: ["RELEASE_APPROVED"],
  allowedTools: ["read", "grep", "glob"],
  permissionBoundaries: [PERM_READ],
  executionLimits: { maxSteps: 30, maxDurationMs: 15 * 60 * 1000, maxToolCalls: 20, maxModelCalls: 5, maxTokens: 10000, maxRetryAttempts: 1 },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "human" },
  completionCriteria: "Release approved, ends with RELEASE_APPROVED",
  readonly: true, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("sre-agent", {
  name: "sre-agent",
  responsibility: "SLO monitoring and alerting.",
  input: ["service", "sloTargets"],
  output: ["sloStatus", "alerts"],
  endTokens: ["SLO_HEALTHY"],
  allowedTools: ["read", "bash", "grep"],
  permissionBoundaries: [PERM_READ, PERM_EXECUTE],
  executionLimits: { maxSteps: 30, maxDurationMs: 15 * 60 * 1000, maxToolCalls: 20, maxModelCalls: 5, maxTokens: 10000, maxRetryAttempts: 1 },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "sre-agent-2" },
  completionCriteria: "SLOs healthy, ends with SLO_HEALTHY",
  readonly: true, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("sre-agent-2", {
  name: "sre-agent-2",
  responsibility: "Incident escalation.",
  input: ["incident", "severity"],
  output: ["escalationResult", "incidentCommanderNotified"],
  endTokens: ["ESCALATION_HANDLED"],
  allowedTools: ["read", "bash", "grep"],
  permissionBoundaries: [PERM_READ, PERM_EXECUTE],
  executionLimits: { maxSteps: 30, maxDurationMs: 15 * 60 * 1000, maxToolCalls: 20, maxModelCalls: 5, maxTokens: 10000, maxRetryAttempts: 1 },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "on-call-engineer" },
  completionCriteria: "Escalation handled, ends with ESCALATION_HANDLED",
  readonly: true, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("on-call-engineer", {
  name: "on-call-engineer",
  responsibility: "Incident ownership and resolution.",
  input: ["incident", "escalationResult"],
  output: ["resolution", "incidentClosed"],
  endTokens: ["INCIDENT_CLOSED"],
  allowedTools: ["bash", "read", "write", "edit", "grep"],
  permissionBoundaries: [PERM_READ, PERM_WRITE, PERM_EXECUTE],
  executionLimits: { maxSteps: 60, maxDurationMs: 30 * 60 * 1000, maxToolCalls: 40, maxModelCalls: 10, maxTokens: 15000, maxRetryAttempts: 2 },
  failureHandling: { onFailure: "escalate", maxRetries: 2, escalateTo: "human" },
  completionCriteria: "Incident resolved, ends with INCIDENT_CLOSED",
  readonly: false, canDeploy: false, canAdmin: false,
});

// Corporate / governance agents
AGENT_CONTRACTS.set("agent-selector", {
  name: "agent-selector",
  responsibility: "Selects the optimal specialist team for the goal and project type.",
  input: ["goal", "projectType"],
  output: ["teamRoster", "phaseAssignments"],
  endTokens: ["TEAM_SELECTED"],
  allowedTools: ["read", "grep", "glob"],
  permissionBoundaries: [PERM_READ],
  executionLimits: { maxSteps: 30, maxDurationMs: 10 * 60 * 1000, maxToolCalls: 20, maxModelCalls: 5, maxTokens: 10000, maxRetryAttempts: 1 },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "human" },
  completionCriteria: "Team selected, ends with TEAM_SELECTED",
  readonly: true, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("project-type-classifier", {
  name: "project-type-classifier",
  responsibility: "Classifies scope into a workflow template and recommends agent pipeline.",
  input: ["goal", "projectType", "complexitySignals"],
  output: ["workflowTemplate", "agentPipeline", "phaseSequence"],
  endTokens: ["PROJECT_CLASSIFIED"],
  allowedTools: ["read", "grep", "glob"],
  permissionBoundaries: [PERM_READ],
  executionLimits: { maxSteps: 30, maxDurationMs: 10 * 60 * 1000, maxToolCalls: 20, maxModelCalls: 5, maxTokens: 10000, maxRetryAttempts: 1 },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "human" },
  completionCriteria: "Project classified, ends with PROJECT_CLASSIFIED",
  readonly: true, canDeploy: false, canAdmin: false,
});

AGENT_CONTRACTS.set("workflow-orchestrator", {
  name: "workflow-orchestrator",
  responsibility: "Defines the multi-track plan: workstreams, phases, parallel execution, quality gates.",
  input: ["classifiedProject", "teamRoster"],
  output: ["multiTrackPlan", "qualityGates", "escalationPath"],
  endTokens: ["WORKFLOW_PLAN_READY"],
  allowedTools: ["read", "grep", "glob"],
  permissionBoundaries: [PERM_READ],
  executionLimits: { maxSteps: 40, maxDurationMs: 15 * 60 * 1000, maxToolCalls: 30, maxModelCalls: 8, maxTokens: 12000, maxRetryAttempts: 1 },
  failureHandling: { onFailure: "escalate", maxRetries: 1, escalateTo: "human" },
  completionCriteria: "Workflow plan ready, ends with WORKFLOW_PLAN_READY",
  readonly: true, canDeploy: false, canAdmin: false,
});

// --- Contract API ---

/**
 * Get the contract for an agent. Returns DEFAULT_CONTRACT for unknown agents.
 */
function getContract(agentId) {
  if (!agentId || typeof agentId !== "string") return { ...DEFAULT_CONTRACT };
  return AGENT_CONTRACTS.has(agentId) ? AGENT_CONTRACTS.get(agentId) : { ...DEFAULT_CONTRACT };
}

/**
 * Check whether an agent is allowed to use a specific tool.
 * @returns {boolean}
 */
function canUseTool(agentId, tool) {
  const c = getContract(agentId);
  return c.allowedTools && c.allowedTools.includes(tool);
}

/**
 * Check whether an agent has a specific permission boundary.
 * @returns {boolean}
 */
function hasPermission(agentId, permission) {
  const c = getContract(agentId);
  return c.permissionBoundaries && c.permissionBoundaries.includes(permission);
}

/**
 * Check whether an agent can deploy (DEPLOY permission).
 */
function canDeploy(agentId) {
  const c = getContract(agentId);
  return Boolean(c.canDeploy);
}

/**
 * Check whether an agent can administer (ADMIN permission).
 */
function canAdmin(agentId) {
  const c = getContract(agentId);
  return Boolean(c.canAdmin);
}

/**
 * Check whether an agent is readonly (no WRITE/EXECUTE/DEPLOY/ADMIN).
 */
function isReadonly(agentId) {
  const c = getContract(agentId);
  return c.readonly === true;
}

/**
 * Get the end tokens for an agent (used by phase-outcome gate).
 * @returns {string[]}
 */
function getEndTokens(agentId) {
  const c = getContract(agentId);
  return Array.isArray(c.endTokens) ? c.endTokens : [];
}

/**
 * Validate an agent's output against its contract. Returns { valid, missingTokens, extraFields }.
 * This is a structural check — the verifier still does the semantic check.
 */
function validateOutput(agentId, outputText) {
  const c = getContract(agentId);
  const result = { valid: true, missingTokens: [], extraFields: [] };

  if (!outputText || typeof outputText !== "string") {
    result.valid = false;
    result.missingTokens = [...c.endTokens];
    return result;
  }

  // Check that at least one end token appears (for phases with token contracts)
  if (c.endTokens && c.endTokens.length > 0) {
    const hasToken = c.endTokens.some((t) => outputText.includes(t));
    if (!hasToken) {
      result.valid = false;
      result.missingTokens = [...c.endTokens];
    }
  }

  return result;
}

/**
 * List all known agent IDs with contracts.
 */
function listContracts() {
  return Array.from(AGENT_CONTRACTS.keys()).sort();
}

module.exports = {
  PERM_READ,
  PERM_WRITE,
  PERM_EXECUTE,
  PERM_DEPLOY,
  PERM_ADMIN,
  DEFAULT_CONTRACT,
  AGENT_CONTRACTS,
  getContract,
  canUseTool,
  hasPermission,
  canDeploy,
  canAdmin,
  isReadonly,
  getEndTokens,
  validateOutput,
  listContracts,
};
