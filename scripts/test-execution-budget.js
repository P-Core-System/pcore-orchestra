#!/usr/bin/env node
"use strict";
/**
 * Self-check for the execution-budget.js module.
 * Temp-dir only; never touches the real state dir.
 */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const eb = require("../bundle/hooks/lib/execution-budget.js");

let fails = 0;
const ok = (name, cond, detail = "") => {
  if (cond) console.log(`PASS  ${name}`);
  else {
    fails++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

// Redirect state dir to temp
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "orchestra-budget-test-"));
process.env.PCORE_STATE_DIR = TMP;

// ---- Defaults ----
ok("DEFAULT_TASK_BUDGET has maxIterations 8", eb.DEFAULT_TASK_BUDGET.maxIterations === 8);
ok("DEFAULT_TASK_BUDGET maxEstCostUsd 5", eb.DEFAULT_TASK_BUDGET.maxEstCostUsd === 5.00);
ok("DEFAULT_AGENT_BUDGET maxModelCalls 20", eb.DEFAULT_AGENT_BUDGET.maxModelCalls === 20);
ok("DEFAULT_PROJECT_BUDGET maxEstCostUsdPerDay 50", eb.DEFAULT_PROJECT_BUDGET.maxEstCostUsdPerDay === 50.00);

// ---- Cost estimation ----
const rate = eb.getCostRate("grok-4.6");
ok("grok-4.6 rate input 0.0003", rate.input === 0.0003);
ok("grok-4.6 rate output 0.0006", rate.output === 0.0006);

const defRate = eb.getCostRate("unknown/model");
ok("unknown model falls back to default", defRate === eb.MODEL_COST_RATES.get("default"));

const est = eb.estimateCostUsd("grok-4.6", 1000, 500);
ok("estimateCostUsd returns costUsd", typeof est.costUsd === "number");
ok("estimateCostUsd estimated flag", est.estimated === true);
ok("estimateCostUsd 1000in/500out grok ≈ 0.0006", Math.abs(est.costUsd - 0.0006) < 0.00001);

// ---- consume: fresh run, no delta ----
const state = { tokens: { run_id: "run-abc" }, project: { slug: "proj-x" }, last_subagent: "orchestra-planner", model: "grok-4.6" };
const r1 = eb.consume(state, {});
ok("consume fresh returns allowed", r1.allowed === true);
ok("consume fresh action continue", r1.action === "continue");
ok("consume fresh has task budget", r1.budgets.task !== undefined);
ok("consume fresh has project budget", r1.budgets.project !== undefined);
ok("consume fresh has model budget", r1.budgets.model !== undefined);

// ---- consume: exceed iteration limit ----
const state2 = { tokens: { run_id: "run-def" }, project: { slug: "proj-y" }, last_subagent: "orchestra-implementer", model: "composer-2.5" };
const r2 = eb.consume(state2, { iterations: 8 });
ok("consume at iteration limit NOT allowed", r2.allowed === false);
ok("consume at iteration limit action stop", r2.action === "stop");
ok("consume at iteration limit has reason", typeof r2.reason === "string" && r2.reason.length > 0);

// ---- consume: warning at 85% ----
const state3 = { tokens: { run_id: "run-ghi" }, project: { slug: "proj-z" }, last_subagent: "orchestra-verifier", model: "opencode/big-pickle" };
const r3a = eb.consume(state3, { tokens: 180000 }); // 90% of 200k
ok("consume at 90% tokens warns", r3a.action === "warn");
const r3b = eb.consume(state3, { tokens: 40000 }); // push over 200k
ok("consume over token limit stops", r3b.allowed === false);
ok("consume over token limit action stop", r3b.action === "stop");

// ---- checkBudget: simulate without consuming ----
const state4 = { tokens: { run_id: "run-check" }, project: { slug: "proj-check" }, last_subagent: "orchestra-planner", model: "default" };
const c1 = eb.checkBudget(state4, { modelCalls: 1000 });
ok("checkBudget over model calls not allowed", c1.allowed === false);
const c2 = eb.checkBudget(state4, { modelCalls: 1 });
ok("checkBudget small delta allowed", c2.allowed === true);

// ---- getBudgetSummary ----
const s = eb.getBudgetSummary(state);
ok("getBudgetSummary has run", s.run !== null);
ok("getBudgetSummary has updatedAt", typeof s.updatedAt === "string");

// ---- resetRunBudget ----
const resetOk = eb.resetRunBudget(state4);
ok("resetRunBudget returns true", resetOk === true);

// ---- estimateCostUsd zero cost for free models ----
const freeEst = eb.estimateCostUsd("composer-2.5", 100000, 50000);
ok("free model cost is 0", freeEst.costUsd === 0);

// ---- Fail-open: corrupt state dir ----
process.env.PCORE_STATE_DIR = "/nonexistent/path/that/does/not/exist/xyz";
const r4 = eb.consume(state, {});
ok("fail-open on corrupt state still allowed", r4.allowed === true);

// Restore
process.env.PCORE_STATE_DIR = TMP;

// ---- Teardown ----
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}

console.log(fails === 0 ? "\nALL execution-budget tests passed" : `\n${fails} test(s) FAILED`);
process.exit(fails === 0 ? 0 : 1);
