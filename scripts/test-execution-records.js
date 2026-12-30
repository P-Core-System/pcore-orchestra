#!/usr/bin/env node
"use strict";
/**
 * Self-check for execution-records.js module.
 * Temp-dir only; never touches the real state dir.
 */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");

const er = require("../bundle/hooks/lib/execution-records.js");

let fails = 0;
const ok = (name, cond, detail = "") => {
  if (cond) console.log(`PASS  ${name}`);
  else {
    fails++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

// Redirect state dir to temp
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "orchestra-records-test-"));
process.env.PCORE_STATE_DIR = TMP;

// ---- Status constants ----
ok("STATUS_STARTED = started", er.STATUS_STARTED === "started");
ok("STATUS_IN_PROGRESS = in_progress", er.STATUS_IN_PROGRESS === "in_progress");
ok("STATUS_COMPLETED = completed", er.STATUS_COMPLETED === "completed");
ok("STATUS_FAILED = failed", er.STATUS_FAILED === "failed");
ok("STATUS_BLOCKED = blocked", er.STATUS_BLOCKED === "blocked");
ok("STATUS_CANCELLED = cancelled", er.STATUS_CANCELLED === "cancelled");

// ---- genRunId / genTaskId ----
const id1 = er.genRunId();
ok("genRunId returns string", typeof id1 === "string" && id1.startsWith("run-"));
ok("genRunId length", id1.length === 20); // "run-" + 16 hex

const id2 = er.genRunId();
ok("genRunId unique", id1 !== id2);

const tid1 = er.genTaskId();
ok("genTaskId returns string", typeof tid1 === "string" && tid1.startsWith("task-"));
ok("genTaskId length", tid1.length === 17); // "task-" + 12 hex

// ---- startRun ----
const started = er.startRun({ agentId: "orchestra-planner", model: "composer-2.5", provider: "opencode" });
ok("startRun ok", started.ok === true);
ok("startRun runId", typeof started.runId === "string");
ok("startRun record", started.record !== null);
ok("record status started", started.record.status === "started");
ok("record agentId", started.record.agentId === "orchestra-planner");
ok("record model", started.record.model === "composer-2.5");
ok("record provider", started.record.provider === "opencode");
ok("record startTime set", typeof started.record.startTime === "string");
ok("record endTime null", started.record.endTime === null);
ok("record status started", started.record.status === "started");

// ---- startRun with taskId ----
const started2 = er.startRun({ taskId: "task-custom", agentId: "orchestra-implementer", model: "grok-4.6", provider: "cursor" });
ok("startRun custom taskId", started2.record.taskId === "task-custom");

// ---- updateRun ----
const runId = started.runId;
const updated = er.updateRun(runId, {
  status: er.STATUS_IN_PROGRESS,
  tokens: { input: 1000, output: 500, total: 1500 },
  cost: { estimatedUsd: 0.0015, source: "hardcoded-fallback" },
  toolCalls: { count: 5, list: [{ tool: "read", args: { file: "a.js" }, at: er.nowISO() }] },
  retryCount: 1,
  errors: [{ message: "timeout", at: er.nowISO() }],
});
ok("updateRun ok", updated.ok === true);
ok("record status in_progress", updated.record.status === er.STATUS_IN_PROGRESS);
ok("record tokens input", updated.record.tokens.input === 1000);
ok("record tokens total", updated.record.tokens.total === 1500);
ok("record cost estimatedUsd", updated.record.cost.estimatedUsd === 0.0015);
ok("record toolCalls count", updated.record.toolCalls.count === 5);
ok("record toolCalls list length", updated.record.toolCalls.list.length === 1);
ok("record retryCount 1", updated.record.retryCount === 1);
ok("record errors length", updated.record.errors.length === 1);

// ---- updateRun moves status index ----
const byStatus = er.queryRuns({ status: er.STATUS_IN_PROGRESS });
ok("query by in_progress status", byStatus.records.some((r) => r.runId === runId));

const byStarted = er.queryRuns({ status: er.STATUS_STARTED });
ok("query by started status does not include updated run", !byStarted.records.some((r) => r.runId === runId));

// ---- completeRun ----
const completed = er.completeRun(runId, {
  endTime: er.nowISO(),
  validationResults: [{ gate: "tests", verdict: "PASS" }],
  humanApprovals: [{ approver: "human", decision: "approve", at: er.nowISO() }],
});
ok("completeRun ok", completed.ok === true);
ok("record status completed", completed.record.status === er.STATUS_COMPLETED);
ok("record endTime set", typeof completed.record.endTime === "string");
ok("record durationMs >= 0", completed.record.durationMs >= 0);
ok("record validationResults", completed.record.validationResults.length === 1);
ok("record humanApprovals", completed.record.humanApprovals.length === 1);

// ---- getRun ----
const fetched = er.getRun(runId);
ok("getRun ok", fetched.ok === true);
ok("getRun record not null", fetched.record !== null);
ok("getRun runId matches", fetched.record.runId === runId);

// ---- getRun not found ----
const notFound = er.getRun("run-nonexistent");
ok("getRun not found ok", notFound.ok === true);
ok("getRun not found record null", notFound.record === null);

// ---- queryRuns ----
const allRuns = er.queryRuns();
ok("queryRuns ok", allRuns.ok === true);
ok("queryRuns has records", allRuns.records.length >= 2);
ok("queryRuns total", allRuns.total >= 2);

// ---- queryRuns by agent ----
const byAgent = er.queryRuns({ agentId: "orchestra-implementer" });
ok("query by agent", byAgent.records.some((r) => r.agentId === "orchestra-implementer"));

// ---- queryRuns limit/offset ----
const limited = er.queryRuns({ limit: 1 });
ok("query limit 1", limited.records.length === 1);

// ---- getSummary ----
const summary = er.getSummary();
ok("getSummary ok", typeof summary.totalRuns === "number");
ok("getSummary totalRuns >= 2", summary.totalRuns >= 2);
ok("getSummary byStatus", typeof summary.byStatus === "object");
ok("getSummary byAgent", typeof summary.byAgent === "object");
ok("getSummary byModel", typeof summary.byModel === "object");
ok("getSummary avgDurationMs >= 0", summary.avgDurationMs >= 0);
ok("getSummary totalCostUsd >= 0", summary.totalCostUsd >= 0);
ok("getSummary totalTokens >= 0", summary.totalTokens >= 0);

function runWorker(operation, worker, count, stateDir) {
  return new Promise((resolve) => {
    const fixture = path.join(__dirname, "fixtures", "execution-records-worker.js");
    const child = spawn(process.execPath, [fixture, operation, String(worker), String(count)], {
      env: { ...process.env, PCORE_STATE_DIR: stateDir },
      stdio: "ignore",
    });
    child.on("exit", (code) => resolve(code));
    child.on("error", () => resolve(-1));
  });
}

function sameIds(actual, expected) {
  return actual.length === expected.length && expected.every((id) => actual.includes(id));
}

async function testConcurrentTransactions() {
  const stateDir = path.join(TMP, "concurrent");
  const workers = 6;
  const count = 8;
  const workerIds = Array.from({ length: workers }, (_, index) => index);

  let codes = await Promise.all(workerIds.map((worker) => runWorker("start", worker, count, stateDir)));
  ok("concurrent start workers exit successfully", codes.every((code) => code === 0), JSON.stringify(codes));

  process.env.PCORE_STATE_DIR = stateDir;
  let state = er.loadState();
  const runIds = Object.keys(state.runs);
  ok("concurrent starts retain every record", runIds.length === workers * count, `found ${runIds.length}`);
  ok("concurrent starts retain task indexes", Object.keys(state.byTask).length === workers * count);
  ok("concurrent starts retain agent indexes", workerIds.every((worker) => (state.byAgent[`concurrent-agent-${worker}`] || []).length === count));
  ok("started index contains every run", sameIds(state.byStatus.started || [], runIds));

  codes = await Promise.all(workerIds.map((worker) => runWorker("update", worker, count, stateDir)));
  ok("concurrent update workers exit successfully", codes.every((code) => code === 0), JSON.stringify(codes));

  state = er.loadState();
  const finalIds = Object.keys(state.runs);
  ok("concurrent updates retain every record", sameIds(finalIds, runIds));
  ok("completed index contains every run", sameIds(state.byStatus.completed || [], runIds));
  ok("started index is empty after updates", (state.byStatus.started || []).length === 0);
  ok("concurrent updates retain record data", Object.values(state.runs).every((run) => run.tokens.total === 1 && run.metadata.updatedBy !== undefined));
  ok("task indexes remain valid after updates", Object.values(state.byTask).every((ids) => ids.length === 1 && state.runs[ids[0]]));
  ok("agent indexes remain valid after updates", Object.entries(state.byAgent).every(([agent, ids]) => ids.length === count && ids.every((id) => state.runs[id].agentId === agent)));
}

async function finish() {
  await testConcurrentTransactions();

  // All functions fail open when persistence is unavailable.
  process.env.PCORE_STATE_DIR = "/nonexistent/path/that/does/not/exist/xyz";
  const failSafe = er.startRun({ agentId: "test" });
  ok("fail-open startRun ok", failSafe.ok === true);
  ok("fail-open startRun has runId", typeof failSafe.runId === "string");

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  console.log(fails === 0 ? "\nALL execution-records tests passed" : `\n${fails} test(s) FAILED`);
  process.exit(fails === 0 ? 0 : 1);
}

finish().catch((error) => {
  console.error(error);
  process.exit(1);
});
