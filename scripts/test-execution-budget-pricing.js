#!/usr/bin/env node
"use strict";
/**
 * Self-check for execution-budget.js pricing integration and project budget overrides.
 * Temp-dir only; never touches the real state dir.
 */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const eb = require("../bundle/hooks/lib/execution-budget.js");
const pi = require("../bundle/hooks/lib/project-identity.js");

let fails = 0;
const ok = (name, cond, detail = "") => {
  if (cond) console.log(`PASS  ${name}`);
  else {
    fails++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

// Redirect state dir to temp
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "orchestra-pricing-test-"));
process.env.PCORE_STATE_DIR = TMP;

// ---- Pricing info ----
const defaultInfo = eb.getPricingInfo("unknown-model-xyz");
ok("getPricingInfo returns modelId", defaultInfo.modelId === "unknown-model-xyz");
ok("getPricingInfo has source", typeof defaultInfo.source === "string");
ok("getPricingInfo has estimated flag", typeof defaultInfo.estimated === "boolean");
ok("getPricingInfo has inputPer1k", typeof defaultInfo.inputPer1k === "number");
ok("getPricingInfo has outputPer1k", typeof defaultInfo.outputPer1k === "number");

const grokInfo = eb.getPricingInfo("grok-4.6");
ok("grok-4.6 input rate", grokInfo.inputPer1k === 0.0003);
ok("grok-4.6 output rate", grokInfo.outputPer1k === 0.0006);

// ---- estimateCostUsd returns estimated + source ----
const est = eb.estimateCostUsd("grok-4.6", 1000, 500);
ok("estimateCostUsd returns costUsd", typeof est.costUsd === "number");
ok("estimateCostUsd returns estimated", typeof est.estimated === "boolean");
ok("estimateCostUsd returns source", typeof est.source === "string");
ok("estimateCostUsd grok cost ≈ 0.0006", Math.abs(est.costUsd - 0.0006) < 0.00001);

// ---- loadPricingConfig is callable ----
const loadResult = eb.loadPricingConfig();
ok("loadPricingConfig returns boolean", typeof loadResult === "boolean");

// ---- PRICING_SOURCE and PRICING_LAST_REFRESHED ----
ok("PRICING_SOURCE is string", typeof eb.PRICING_SOURCE === "string");

// ---- Project budget overrides via project-identity ----
const TMP_PROJ = fs.mkdtempSync(path.join(os.tmpdir(), "orchestra-proj-test-"));
fs.writeFileSync(path.join(TMP_PROJ, "project.yaml"), `orchestra:
  route: sdlc-7stage
  budget:
    task:
      max_duration_ms: 600000
      max_iterations: 4
      max_est_cost_usd: 2.50
    agent:
      max_iterations: 10
      max_model_calls: 7
    model:
      max_model_calls_per_hour: 9
    project:
      max_est_cost_usd_per_day: 25.00
      max_tool_calls_per_day: 12
`);

const overrides = pi.loadProjectBudgetOverrides(TMP_PROJ);
ok("loadProjectBudgetOverrides returns object", overrides !== null);
ok("overrides has task", overrides && overrides.task !== undefined);
ok("task max_duration_ms 600000", overrides.task.maxDurationMs === 600000);
ok("task max_iterations 4", overrides.task.maxIterations === 4);
ok("task max_est_cost_usd 2.50", overrides.task.maxEstCostUsd === 2.50);
ok("project max_est_cost_usd_per_day 25.00", overrides.project.maxEstCostUsdPerDay === 25.00);
ok("agent max_model_calls 7", overrides.agent.maxModelCalls === 7);
ok("model max_model_calls_per_hour 9", overrides.model.maxModelCallsPerHour === 9);

// ---- No project.yaml returns null ----
const emptyProj = fs.mkdtempSync(path.join(os.tmpdir(), "orchestra-empty-proj-"));
const noOverrides = pi.loadProjectBudgetOverrides(emptyProj);
ok("no project.yaml returns null", noOverrides === null);

// ---- getProjectBudgetLimits merges overrides ----
const limits = eb.getProjectBudgetLimits(TMP_PROJ);
ok("getProjectBudgetLimits returns object", limits !== null);
ok("limits.task.maxDurationMs 600000", limits.task.maxDurationMs === 600000);
ok("limits.task.maxEstCostUsd 2.50", limits.task.maxEstCostUsd === 2.50);
ok("limits.project.maxEstCostUsdPerDay 25.00", limits.project.maxEstCostUsdPerDay === 25.00);
ok("limits.agent.maxModelCalls 7", limits.agent.maxModelCalls === 7);
ok("limits.model.maxModelCallsPerHour 9", limits.model.maxModelCallsPerHour === 9);

// ---- Defaults preserved when no overrides ----
const noLimits = eb.getProjectBudgetLimits(emptyProj);
ok("no overrides returns null", noLimits === null);

// ---- consume with rootDir applies project overrides ----
const state = { tokens: { run_id: "run-proj" }, project: { slug: "proj-p3" }, last_subagent: "orchestra-implementer", model: "composer-2.5" };
// Override task budget: max_iterations = 4. Consume 4 iterations should stop.
const r = eb.consume(state, { iterations: 4 }, {}, TMP_PROJ);
ok("consume at project override limit stops", r.allowed === false);
ok("consume stop reason mentions iterations", typeof r.reason === "string" && r.reason.includes("iterations"));

// Explicit task limits can tighten project task defaults but cannot weaken them.
const explicitState = { tokens: { run_id: "run-explicit" }, project: { slug: "proj-p3" }, last_subagent: "orchestra-implementer", model: "composer-2.5" };
const explicit = eb.consume(explicitState, { iterations: 4 }, { maxIterations: 6 }, TMP_PROJ);
ok("looser explicit task override cannot weaken project limit", explicit.allowed === false && explicit.reason.startsWith("Task"));

const tighterExplicitState = { tokens: { run_id: "run-explicit-tight" }, project: { slug: "proj-p3" }, last_subagent: "orchestra-implementer", model: "composer-2.5" };
const tighterExplicit = eb.consume(tighterExplicitState, { iterations: 3 }, { maxIterations: 3 }, TMP_PROJ);
ok("tighter explicit task override has precedence", tighterExplicit.allowed === false && tighterExplicit.reason.startsWith("Task"));

const scopedOverrideDir = (name, budget) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `orchestra-${name}-`));
  fs.writeFileSync(path.join(dir, "project.json"), JSON.stringify({ orchestra: { budget } }));
  return dir;
};
const agentOverrideDir = scopedOverrideDir("agent-override", {
  agent: { max_model_calls: 7 },
  model: { max_model_calls_per_hour: 100 },
});
const agentState = { tokens: { run_id: "run-agent-override" }, project: { slug: "proj-p3" }, last_subagent: "agent-override", model: "composer-2.5" };
const agentResult = eb.consume(agentState, { modelCalls: 7 }, { maxModelCalls: 100 }, agentOverrideDir);
ok("agent override is enforced", agentResult.allowed === false && agentResult.reason.startsWith("Agent"));

const modelOverrideDir = scopedOverrideDir("model-override", {
  agent: { max_model_calls: 100 },
  model: { max_model_calls_per_hour: 9 },
});
const modelState = { tokens: { run_id: "run-model-override" }, project: { slug: "proj-p3" }, last_subagent: "model-override", model: "override-model" };
const modelResult = eb.consume(modelState, { modelCalls: 9 }, { maxModelCalls: 100 }, modelOverrideDir);
ok("model override is enforced", modelResult.allowed === false && modelResult.reason.startsWith("Model"));

const projectOverrideDir = scopedOverrideDir("project-override", {
  agent: { max_tool_calls: 100 },
  project: { max_tool_calls_per_day: 12 },
});
const projectState = { tokens: { run_id: "run-project-override" }, project: { slug: "project-override" }, last_subagent: "project-override", model: "composer-2.5" };
const projectResult = eb.consume(projectState, { toolCalls: 12 }, { maxToolCalls: 100 }, projectOverrideDir);
ok("project override is enforced", projectResult.allowed === false && projectResult.reason.startsWith("Project"));

// Teardown
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
try { fs.rmSync(TMP_PROJ, { recursive: true, force: true }); } catch {}
try { fs.rmSync(emptyProj, { recursive: true, force: true }); } catch {}
try { fs.rmSync(agentOverrideDir, { recursive: true, force: true }); } catch {}
try { fs.rmSync(modelOverrideDir, { recursive: true, force: true }); } catch {}
try { fs.rmSync(projectOverrideDir, { recursive: true, force: true }); } catch {}

console.log(fails === 0 ? "\nALL execution-budget pricing tests passed" : `\n${fails} test(s) FAILED`);
process.exit(fails === 0 ? 0 : 1);
