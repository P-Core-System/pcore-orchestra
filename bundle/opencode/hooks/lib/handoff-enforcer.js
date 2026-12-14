"use strict";

/** Max chars parent should pass to a subagent Task prompt (excludes subagent's own reads). */
const MAX_HANDOFF_CHARS = 2500;

/** Fix re-entries at which the handoff asks for a deeper approach. */
const ESCALATION_AFTER_FIX_CYCLES = 2;

const { buildPlanHandoffLine } = require("./plan-artifact.js");
const { buildCommitGateHandoff } = require("./phase-commit-gate.js");
const { spawnLine } = require("./orchestra-spawn-matrix.js");

const HANDOFF_RULES = [
  "Parent handoff (compact):",
  "Pass ONLY: goal (1 line) + plan summary (3–5 bullets) + prior phase failures.",
  "Do NOT pass full chat history, tool logs, or file contents.",
  "Do NOT edit files between phases — only the active phase agent writes.",
  "Git: previous phase MUST commit before next phase starts (phase commit gate).",
].join("\n");

/**
 * Escalation directive once a run has replayed the implementer repeatedly.
 * Reads state.memory.fix_cycles (incremented by handleFixRequired).
 */
function buildEscalationLine(state) {
  const cycles = (state && state.memory && state.memory.fix_cycles) || 0;
  if (cycles < ESCALATION_AFTER_FIX_CYCLES) return null;
  return [
    `Escalation (fix cycle ${cycles}): this run keeps returning to implement.`,
    "Root-cause the red check instead of patching symptoms; reproduce it alone, read the diff since the last green run, and split the remaining scope into smaller steps.",
    "If verify/review is still red after this attempt, escalate the verifier/reviewer to `grok-4.6` standard and report the blocker to the user.",
  ].join(" ");
}

/**
 * Completion contract — forbidden-actions clause. Always emitted: a phase
 * that weakens evidence to turn a red check green destroys the verification
 * loop's only sensor, so the contract says so explicitly in every handoff.
 */
const FORBIDDEN_ACTIONS_CLAUSE =
  "Forbidden actions: may not weaken/delete/skip a failing test, lower a threshold, or bypass a gate to make verify pass; report VERIFY_FAIL instead.";

/**
 * Completion contract — commit-discipline clause. Always emitted: after each
 * ticket/member task the agent MUST git add+commit its claimed scope on its
 * per-member branch/worktree before reporting, and the handoff must carry
 * the commit SHA — never report done with uncommitted work.
 */
const COMMIT_DISCIPLINE_CLAUSE =
  "Commit discipline: commit your scope before reporting — git add+commit your claimed scope on your per-member branch/worktree first, then report the commit SHA; never report done with uncommitted work, never stash drop/clean/reset --hard, never touch files outside your claimed scope or commit in a teammate worktree.";

/**
 * Completion contract — human-gate clause, emitted ONLY when the run state
 * marks a phase as needing human approval. Derived defensively from
 * `state.last_outcome` / `state.memory`: any missing or unrecognized shape
 * means the clause is absent (never invented).
 *
 * Signals honored (all optional):
 * - `state.last_outcome.needs_human === true` (blocked outcomes stamp this)
 * - `state.last_outcome.decision` in {"needs_human","block"} (the same
 *   OPEN_DECISIONS set the review queue and quality gate honor)
 * - `state.planAwaitingConfirm === true` (plan-only pause before implement)
 * - `state.memory.humanReview.required` / `state.memory.humanReviewRequired`
 */
function buildHumanGateLine(state) {
  if (!state || typeof state !== "object") return null;
  const outcome =
    state.last_outcome && typeof state.last_outcome === "object" ? state.last_outcome : null;
  const memory = state.memory && typeof state.memory === "object" ? state.memory : null;

  const openDecision =
    outcome &&
    (outcome.needs_human === true ||
      outcome.decision === "needs_human" ||
      outcome.decision === "block");
  const planConfirm = state.planAwaitingConfirm === true;
  const memoryRequired = !!(
    memory &&
    ((memory.humanReview && memory.humanReview.required === true) ||
      memory.humanReviewRequired === true)
  );
  if (!openDecision && !planConfirm && !memoryRequired) return null;

  const phase =
    (outcome && typeof outcome.phase === "string" && outcome.phase) ||
    (planConfirm ? "plan-confirm" : "review");
  return `Human gate: ${phase} requires human approval (humanReview.required) — do not auto-continue past it; stop and report.`;
}

/**
 * Completion contract for the next phase agent — two clauses:
 * 1. Forbidden actions (always): no weakening a failing check to pass verify.
 * 2. Human gate (only when the state marks it required).
 *
 * Returns an array of lines so callers place them EARLY in the handoff —
 * ahead of any truncatable tail and adjacent to the escalation line — so the
 * MAX_HANDOFF_CHARS truncation can never hide the contract.
 *
 * @param {object} state - orchestra state
 * @param {string} [nextAgentId] - agent being spawned (reserved for future
 *   agent-specific variants; the clauses are identical for every phase)
 * @returns {string[]} contract lines (1–2)
 */
function buildCompletionContract(state, nextAgentId) {
  const lines = [FORBIDDEN_ACTIONS_CLAUSE, COMMIT_DISCIPLINE_CLAUSE];
  const humanGate = buildHumanGateLine(state);
  if (humanGate) lines.push(humanGate);
  return lines;
}

function buildPhaseHandoff(state, nextAgentId, platform = "cursor") {
  const lines = [HANDOFF_RULES, ""];

  // Contract before goal/history so it is never crowded out of a long handoff.
  lines.push(...buildCompletionContract(state, nextAgentId));

  lines.push(
    `Goal: ${state.goal || "(none)"}`,
    `Auto-continue: ${spawnLine(platform, nextAgentId)} immediately — do not wait for the user.`,
  );

  const completed = state.memory?.phases_completed;
  if (completed?.length > 0) {
    const summary = completed
      .slice(-3)
      .map((p) => `${p.phase}${p.summary ? `: ${p.summary.slice(0, 120)}` : ""}`)
      .join(" | ");
    lines.push(`Prior phases: ${summary}`);
  }

  const errors = state.memory?.errors;
  if (errors?.length > 0) {
    lines.push(`Prior failures: ${errors.slice(-3).join("; ")}`);
  }

  const escalation = buildEscalationLine(state);
  if (escalation) lines.push(escalation);

  const planLine = buildPlanHandoffLine(state, nextAgentId);
  if (planLine) lines.push(planLine);

  const commitGate = buildCommitGateHandoff(state, nextAgentId);
  if (commitGate) lines.push(commitGate);

  return lines.join("\n");
}

/**
 * Build enriched handoff with evidence digest, work-item context, and phase outcome.
 * @param {object} state - orchestra state
 * @param {Array} evidenceRecords - evidence records from applyEvidenceToGates
 * @param {object} workItemContext - work item context (ticketId, acCount)
 * @returns {string} enriched handoff, truncated to MAX_HANDOFF_CHARS with marker
 */
function buildHandoffEnforcement(state, evidenceRecords, workItemContext) {
  // Completion contract FIRST: the evidence digest below can overflow
  // MAX_HANDOFF_CHARS on its own, and truncation cuts the tail — so only a
  // head placement guarantees the contract (and the escalation line) survive.
  const lines = [...buildCompletionContract(state, null)];

  // Escalation next — ahead of the truncatable tail so it can never hide it.
  const escalation = buildEscalationLine(state);
  if (escalation) lines.push(escalation);

  // Evidence digest: gate names + pass/fail summary (truncatable tail).
  if (evidenceRecords && evidenceRecords.length > 0) {
    const digest = evidenceRecords
      .map((r) => `${r.gate}:${r.ok ? "PASS" : "FAIL"}`)
      .join(" ");
    lines.push(`Evidence: ${digest}`);
  }

  // Work-item context: ticket ID + AC count
  const ticketId =
    (state.memory && state.memory.ticketId) ||
    workItemContext?.ticketId ||
    (state.goal ? state.goal.slice(0, 50) : "(no goal)");
  const acCount = workItemContext?.acCount;
  let workItemLine = `Work item: ${ticketId}`;
  if (typeof acCount === "number" && acCount > 0) {
    workItemLine += ` (AC: ${acCount})`;
  }
  lines.push(workItemLine);

  // Phase outcome summary from state.last_outcome
  const outcome = state.last_outcome;
  if (outcome) {
    const parts = [];
    if (outcome.phase) parts.push(`phase=${outcome.phase}`);
    if (outcome.decision) parts.push(`decision=${outcome.decision}`);
    if (outcome.reason) parts.push(`reason=${outcome.reason}`);
    if (outcome.token) parts.push(`token=${outcome.token}`);
    if (parts.length > 0) {
      lines.push(`Last outcome: ${parts.join(", ")}`);
    }
  }

  // Truncate to MAX_HANDOFF_CHARS with marker
  const result = lines.join("\n");
  if (result.length <= MAX_HANDOFF_CHARS) {
    return result;
  }

  const truncated = result.slice(0, MAX_HANDOFF_CHARS - 20);
  const overflow = result.length - MAX_HANDOFF_CHARS + 20;
  return `${truncated}... [+${overflow} chars]`;
}

function validateHandoffCompact(text) {
  if (!text || typeof text !== "string") return { ok: true, chars: 0 };
  const chars = text.length;
  if (chars > MAX_HANDOFF_CHARS) {
    return {
      ok: false,
      chars,
      warning: `Handoff prompt is ${chars} chars (max ${MAX_HANDOFF_CHARS}). Trim to goal + plan bullets + failures only.`,
    };
  }
  return { ok: true, chars };
}

function handoffWarningBlock(text) {
  const v = validateHandoffCompact(text);
  if (v.ok) return "";
  return v.warning;
}

module.exports = {
  MAX_HANDOFF_CHARS,
  HANDOFF_RULES,
  ESCALATION_AFTER_FIX_CYCLES,
  FORBIDDEN_ACTIONS_CLAUSE,
  COMMIT_DISCIPLINE_CLAUSE,
  buildPhaseHandoff,
  buildHandoffEnforcement,
  buildCompletionContract,
  buildEscalationLine,
  validateHandoffCompact,
  handoffWarningBlock,
};