#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "orchestra-budget-test-"));
process.env.PCORE_STATE_DIR = TMP;
const eb = require("../bundle/hooks/lib/execution-budget.js");
const STATE_PATH = path.join(TMP, "execution-budgets.json");
let fails = 0;

function ok(name, condition, detail = "") {
  if (condition) console.log(`PASS  ${name}`);
  else {
    fails += 1;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function state(id, project = id, agent = id, model = id) {
  return { tokens: { run_id: `run-${id}` }, project: { slug: project }, last_subagent: agent, model };
}

function clearState() {
  fs.rmSync(STATE_PATH, { force: true });
}

function writeProject(dir, budget) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "project.json"), JSON.stringify({ orchestra: { budget } }));
}

function highLimitsDir(name, extra = {}) {
  const dir = path.join(TMP, name);
  writeProject(dir, {
    task: { max_iterations: 10000, max_tool_calls: 10000, max_model_calls: 10000, max_tokens: 10000000, max_est_cost_usd: 10000 },
    agent: { max_iterations: 10000, max_tool_calls: 10000, max_model_calls: 10000, max_tokens: 10000000, max_est_cost_usd: 10000 },
    model: { max_model_calls_per_hour: 10000, max_tokens_per_hour: 10000000, max_est_cost_usd_per_hour: 10000 },
    project: { max_tool_calls_per_day: 10000, max_model_calls_per_day: 10000, max_est_cost_usd_per_day: 10000, max_est_cost_usd_per_month: 10000 },
    ...extra,
  });
  return dir;
}

function assertLevel(name, result, level, action) {
  ok(`${name} evaluates ${level}`, result.budgets[level] && result.budgets[level].action === action, JSON.stringify(result));
}

function runWorker(index, count) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, "fixtures", "execution-budget-worker.js"), String(index), String(count)], {
      env: { ...process.env, PCORE_STATE_DIR: TMP },
      stdio: "ignore",
    });
    child.on("exit", (code) => resolve(code));
    child.on("error", () => resolve(-1));
  });
}

async function main() {
  let result;
  ok("default task iterations remain compatible", eb.DEFAULT_TASK_BUDGET.maxIterations === 8);
  ok("unknown pricing uses fallback", eb.getCostRate("unknown") === eb.MODEL_COST_RATES.get("default"));
  ok("cost estimate retains source metadata", eb.estimateCostUsd("grok-4.6", 1000, 500).source === "hardcoded-fallback");

  const freshDir = path.join(TMP, "fresh", "nested");
  process.env.PCORE_STATE_DIR = freshDir;
  result = eb.consume(state("fresh-state"), { toolCalls: 1 });
  ok("first consume in nonexistent state dir is allowed", result.allowed === true);
  ok("first consume creates and persists state", fs.existsSync(path.join(freshDir, "execution-budgets.json")));
  process.env.PCORE_STATE_DIR = TMP;

  clearState();
  result = eb.consume(state("task"), { iterations: 2 }, { maxIterations: 2 });
  assertLevel("task boundary", result, "task", "stop");
  ok("task boundary blocks with stop", !result.allowed && result.action === "stop");

  clearState();
  result = eb.consume(state("agent"), { modelCalls: 20 }, { maxModelCalls: 100 });
  assertLevel("agent boundary", result, "agent", "stop");
  ok("agent boundary blocks with stop", !result.allowed && result.reason.startsWith("Agent"));

  clearState();
  const modelDir = highLimitsDir("model-limit", { model: { max_model_calls_per_hour: 2, max_tokens_per_hour: 10000000, max_est_cost_usd_per_hour: 10000 } });
  result = eb.consume(state("model"), { modelCalls: 2 }, {}, modelDir);
  assertLevel("model boundary", result, "model", "stop");
  ok("model boundary is hard stop", !result.allowed && result.action === "hard_stop");

  clearState();
  const projectDir = highLimitsDir("project-limit", { project: { max_tool_calls_per_day: 2, max_model_calls_per_day: 10000, max_est_cost_usd_per_day: 10000, max_est_cost_usd_per_month: 10000 } });
  result = eb.consume(state("project"), { toolCalls: 2 }, {}, projectDir);
  assertLevel("project boundary", result, "project", "stop");

  clearState();
  const projectMonthDir = highLimitsDir("project-month-limit", { project: { max_tool_calls_per_day: 10000, max_model_calls_per_day: 10000, max_est_cost_usd_per_day: 10000, max_est_cost_usd_per_month: 10 } });
  result = eb.consume(state("project-month-boundary", "project-month-boundary"), { estCostUsd: 10 }, {}, projectMonthDir);
  assertLevel("project-month boundary", result, "project", "stop");
  ok("project-month boundary hard stops independently", !result.allowed && result.reason.startsWith("Project"));

  clearState();
  result = eb.consume(state("project-month-warning", "project-month-warning"), { estCostUsd: 8.5 }, {}, projectMonthDir);
  assertLevel("project-month warning", result, "project", "warn");
  result = eb.consume(state("project-month-resume", "project-month-warning"), { estCostUsd: 1.5 });
  ok("persisted project-month limit cannot be weakened", !result.allowed && result.reason.startsWith("Project"));

  clearState();
  const highDir = highLimitsDir("high-limits");
  eb.consume(state("daily-a", "daily-a"), { toolCalls: 1000 }, {}, highDir);
  result = eb.consume(state("daily-b", "daily-b"), { toolCalls: 1000 }, {}, highDir);
  assertLevel("daily boundary", result, "daily", "stop");

  clearState();
  const month = new Date().toISOString().slice(0, 7);
  fs.writeFileSync(STATE_PATH, JSON.stringify({ version: 1, runs: {}, agents: {}, models: {}, projects: {}, daily: {}, monthly: { [month]: { day: month, costToday: 499 } } }));
  result = eb.consume(state("monthly"), { estCostUsd: 1 }, {}, highDir);
  assertLevel("monthly legacy boundary", result, "monthly", "stop");
  ok("monthly cost accumulates canonically", JSON.parse(fs.readFileSync(STATE_PATH)).monthly[month].estCostUsdThisMonth === 500);

  clearState();
  const warningCases = [
    ["task", { tokens: 170000 }, null],
    ["agent", { tokens: 42500 }, null],
    ["model", { modelCalls: 102 }, null],
    ["project", { toolCalls: 1700 }, null],
  ];
  for (const [level, delta] of warningCases) {
    clearState();
    result = eb.consume(state(`warn-${level}`), delta, level === "task" ? { maxTokens: 200000 } : { maxTokens: 10000000, maxToolCalls: 10000, maxModelCalls: 10000 });
    assertLevel(`${level} warning`, result, level, "warn");
  }

  clearState();
  eb.consume(state("warn-daily-a", "warn-daily-a"), { toolCalls: 850 }, {}, highDir);
  result = eb.consume(state("warn-daily-b", "warn-daily-b"), { toolCalls: 850 }, {}, highDir);
  assertLevel("daily warning", result, "daily", "warn");

  clearState();
  fs.writeFileSync(STATE_PATH, JSON.stringify({ version: 1, runs: {}, agents: {}, models: {}, projects: {}, daily: {}, monthly: { [month]: { day: month, costToday: 425 } } }));
  result = eb.checkBudget(state("warn-monthly"), {}, {}, highDir);
  assertLevel("monthly warning", result, "monthly", "warn");

  clearState();
  const parityState = state("parity");
  eb.consume(parityState, { modelCalls: 18 }, { maxModelCalls: 100 });
  const before = fs.readFileSync(STATE_PATH, "utf8");
  const checked = eb.checkBudget(parityState, { modelCalls: 2 }, { maxModelCalls: 100 });
  const after = fs.readFileSync(STATE_PATH, "utf8");
  const consumed = eb.consume(parityState, { modelCalls: 2 }, { maxModelCalls: 100 });
  ok("checkBudget is mutation-free", before === after);
  ok("checkBudget matches consume decision", checked.allowed === consumed.allowed && checked.action === consumed.action && checked.reason === consumed.reason);

  clearState();
  const tighterState = state("tighter-existing-run");
  eb.consume(tighterState, { iterations: 1 }, {}, highDir);
  const tighterBefore = fs.readFileSync(STATE_PATH, "utf8");
  const tighterCheck = eb.checkBudget(tighterState, { iterations: 3 }, { maxIterations: 4 }, highDir);
  ok("existing run honors explicit tighter limit in checkBudget", !tighterCheck.allowed && tighterCheck.reason.startsWith("Task"));
  ok("explicit tighter checkBudget remains mutation-free", fs.readFileSync(STATE_PATH, "utf8") === tighterBefore);
  const tighterConsume = eb.consume(tighterState, { iterations: 3 }, { maxIterations: 4 }, highDir);
  const tighterPersisted = JSON.parse(fs.readFileSync(STATE_PATH));
  ok("consume matches explicit tighter checkBudget", tighterConsume.action === tighterCheck.action && tighterConsume.reason === tighterCheck.reason);
  ok("explicit tighter limit persists on existing run", tighterPersisted.runs["run-tighter-existing-run"].limit.maxIterations === 4);
  eb.consume(tighterState, {}, { maxIterations: 8 }, highDir);
  ok("looser override cannot weaken persisted limit", JSON.parse(fs.readFileSync(STATE_PATH)).runs["run-tighter-existing-run"].limit.maxIterations === 4);

  clearState();
  const persistedAgentDir = highLimitsDir("persisted-agent-limit", { agent: { max_model_calls: 3, max_iterations: 10000, max_tool_calls: 10000, max_tokens: 10000000, max_est_cost_usd: 10000 } });
  const persistedAgentState = state("persisted-agent-limit");
  eb.consume(persistedAgentState, { modelCalls: 1 }, {}, persistedAgentDir);
  const agentBefore = fs.readFileSync(STATE_PATH, "utf8");
  const agentCheck = eb.checkBudget(persistedAgentState, { modelCalls: 2 });
  ok("checkBudget honors persisted agent limit without root", !agentCheck.allowed && agentCheck.reason.startsWith("Agent"));
  ok("persisted agent check remains mutation-free", fs.readFileSync(STATE_PATH, "utf8") === agentBefore);
  const agentConsume = eb.consume(persistedAgentState, { modelCalls: 2 });
  ok("consume matches persisted agent check", agentConsume.action === agentCheck.action && agentConsume.reason === agentCheck.reason);

  clearState();
  const persistedModelDir = highLimitsDir("persisted-model-limit", { model: { max_model_calls_per_hour: 3, max_tokens_per_hour: 10000000, max_est_cost_usd_per_hour: 10000 } });
  const persistedModelState = state("persisted-model-limit");
  eb.consume(persistedModelState, { modelCalls: 1 }, {}, persistedModelDir);
  const modelBefore = fs.readFileSync(STATE_PATH, "utf8");
  const modelCheck = eb.checkBudget(persistedModelState, { modelCalls: 2 });
  ok("checkBudget honors persisted model limit without root", !modelCheck.allowed && modelCheck.reason.startsWith("Model"));
  ok("persisted model check remains mutation-free", fs.readFileSync(STATE_PATH, "utf8") === modelBefore);
  const modelConsume = eb.consume(persistedModelState, { modelCalls: 2 });
  ok("consume matches persisted model check", modelConsume.action === modelCheck.action && modelConsume.reason === modelCheck.reason);

  clearState();
  const day = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(STATE_PATH, JSON.stringify({
    version: 1,
    runs: {},
    agents: {},
    models: { legacy: { hour: new Date().toISOString().slice(0, 13), callsThisHour: 3, tokensThisHour: 4, costThisHour: 5 } },
    projects: { legacy: { day, callsToday: 6, modelCallsToday: 7, costToday: 8 } },
    daily: { [day]: { day, callsToday: 6, modelCallsToday: 7, costToday: 8 } },
    monthly: { [month]: { day: month, costToday: 9 } },
  }));
  eb.consume(state("legacy", "legacy", "legacy-agent", "legacy"), { toolCalls: 1, modelCalls: 1, tokens: 1, estCostUsd: 1 }, {}, highDir);
  const legacy = JSON.parse(fs.readFileSync(STATE_PATH));
  ok("legacy model counters migrate additively", legacy.models.legacy.modelCallsThisHour === 4 && legacy.models.legacy.callsThisHour === 4);
  ok("legacy project counters migrate additively", legacy.projects.legacy.toolCallsToday === 7 && legacy.projects.legacy.callsToday === 7);
  ok("legacy monthly counter migrates additively", legacy.monthly[month].estCostUsdThisMonth === 10 && legacy.monthly[month].costToday === 10);

  process.env.PCORE_STATE_DIR = "/proc/pcore-execution-budget-test";
  result = eb.consume(state("fail-open"), { modelCalls: 1000 });
  ok("lock/write failure remains fail-open", result.allowed === true && result.action === "continue");
  process.env.PCORE_STATE_DIR = TMP;

  clearState();
  const workers = 8;
  const increments = 25;
  const exits = await Promise.all(Array.from({ length: workers }, (_, index) => runWorker(index, increments)));
  const concurrent = JSON.parse(fs.readFileSync(STATE_PATH));
  const concurrentDay = new Date().toISOString().slice(0, 10);
  ok("all concurrency workers exit cleanly", exits.every((code) => code === 0), exits.join(","));
  ok("concurrent increments are not lost", concurrent.projects["concurrency-project"].toolCallsToday === workers * increments);
  ok("concurrent daily aggregate is exact", concurrent.daily[concurrentDay].toolCallsToday === workers * increments);

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fails === 0 ? "\nALL execution-budget tests passed" : `\n${fails} test(s) FAILED`);
  process.exit(fails === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
