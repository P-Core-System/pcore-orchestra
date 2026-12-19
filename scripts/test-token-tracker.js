#!/usr/bin/env node
/**
 * test-token-tracker.js — self-check for bundle/hooks/lib/token-tracker.js.
 * Temp-dir only; never touches the real state dir.
 * Covers PC-10: per-stage input/output token fields.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const tt = require("../bundle/hooks/lib/token-tracker.js");

let fails = 0;
const ok = (name, cond, detail = "") => {
  if (cond) console.log(`PASS  ${name}`);
  else {
    fails++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

// Redirect state dir to temp
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "orchestra-tokens-test-"));
process.env.PCORE_STATE_DIR = TMP;

const baseState = {
  active: true,
  currentPhase: "plan",
  started_at: new Date().toISOString(),
  lifecycle: { phase_history: [{ phase: "plan", duration_ms: 1200 }] },
};

// ---- input_tokens from reported usage ----
{
  const state = { ...baseState, tokens: { run_id: "run-a", phases: [] } };
  const input = { usage: { prompt_tokens: 500, completion_tokens: 300, total_tokens: 800 } };
  const entry = tt.recordPhaseTokens(state, input, "orchestra-planner");
  ok("phase entry has input_tokens", entry.input_tokens === 500, `got ${entry.input_tokens}`);
  ok("phase entry has output_tokens", entry.output_tokens === 300, `got ${entry.output_tokens}`);
  ok("estimated_tokens is total", entry.estimated_tokens === 800, `got ${entry.estimated_tokens}`);
  ok("reported is preserved", entry.reported !== null && entry.reported.prompt_tokens === 500);
}

// ---- output_tokens falls back to estimate when not reported ----
{
  const state = { ...baseState, tokens: { run_id: "run-b", phases: [] } };
  const input = { text: "hello world this is some output text" };
  const entry = tt.recordPhaseTokens(state, input, "orchestra-implementer");
  ok("output_tokens is estimated from text", entry.output_tokens > 0, `got ${entry.output_tokens}`);
  ok("input_tokens is 0 when not reported", entry.input_tokens === 0, `got ${entry.input_tokens}`);
}

// ---- over_budget flag ----
{
  const state = { ...baseState, currentPhase: "implement", tokens: { run_id: "run-c", phases: [] }, orchestraConfig: { token_budgets: { implementer: 100 } } };
  const input = { usage: { prompt_tokens: 200, completion_tokens: 100, total_tokens: 300 } };
  const entry = tt.recordPhaseTokens(state, input, "orchestra-implementer");
  ok("over_budget when over limit", entry.over_budget === true, `got ${entry.over_budget}`);
  ok("budget is set", entry.budget === 100);
}

// ---- under budget ----
{
  const state = { ...baseState, currentPhase: "verify", tokens: { run_id: "run-d", phases: [] }, orchestraConfig: { token_budgets: { verifier: 10000 } } };
  const input = { usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } };
  const entry = tt.recordPhaseTokens(state, input, "orchestra-verifier");
  ok("over_budget is false when under limit", entry.over_budget === false, `got ${entry.over_budget}`);
}

// ---- no state.active returns null ----
{
  const state = { active: false, currentPhase: "plan", tokens: { run_id: "run-e", phases: [] } };
  const entry = tt.recordPhaseTokens(state, {}, "orchestra-planner");
  ok("returns null when not active", entry === null);
}

// cleanup
fs.rmSync(TMP, { recursive: true, force: true });

console.log(`\nToken tracker tests: ${10 - fails}/10 passed`);
process.exit(fails === 0 ? 0 : 1);
