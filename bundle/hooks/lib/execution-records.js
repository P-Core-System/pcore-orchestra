"use strict";

/**
 * Structured Execution Records — P4 observability.
 *
 * Tracks every orchestration run with structured, queryable records:
 *   - Run ID, Task ID, Agent ID, Model, Provider
 *   - Start and completion time, duration
 *   - Token usage (input, output, total, cache read/creation)
 *   - Estimated and actual cost (USD)
 *   - Tool calls (count, list)
 *   - Retry count
 *   - Errors (list)
 *   - Execution status (started, in_progress, completed, failed, blocked, cancelled)
 *   - Validation results (gate results, pass/fail per gate)
 *   - Human approval events (timestamp, approver, decision)
 *
 * All records are persisted atomically via safe-write.js (tmp+rename, quarantine
 * on corruption, fail-open). Records are ring-capped to prevent unbounded growth.
 *
 * All functions are pure/safe — never throw. Fail-open on corrupt state.
 */

const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { readJsonSafe, writeJson, resolveStatePath, withLock } = require("./safe-write.js");

const RECORDS_PATH = path.join(__dirname, "..", "state", "execution-records.json");

// --- Record caps ---
const MAX_RECORDS = 1000;       // ring cap for run records
const MAX_ERRORS_PER_RUN = 50;  // cap errors per run
const MAX_TOOL_CALLS_PER_RUN = 500; // cap tool calls per run
const MAX_APPROVALS_PER_RUN = 20;   // cap approval events per run

// --- Execution statuses ---
const STATUS_STARTED = "started";
const STATUS_IN_PROGRESS = "in_progress";
const STATUS_COMPLETED = "completed";
const STATUS_FAILED = "failed";
const STATUS_BLOCKED = "blocked";
const STATUS_CANCELLED = "cancelled";

// --- Default state ---
const DEFAULT_STATE = {
  version: 1,
  runs: {},             // runId -> execution record
  byTask: {},           // taskId -> [runId, ...]
  byAgent: {},          // agentId -> [runId, ...]
  byStatus: {},         // status -> [runId, ...]
  nextRunNumber: 1,
};

// --- Helpers ---

function genRunId() {
  return "run-" + crypto.createHash("sha1").update(String(Date.now()) + Math.random()).digest("hex").slice(0, 16);
}

function genTaskId() {
  return "task-" + crypto.createHash("sha1").update(String(Date.now()) + Math.random()).digest("hex").slice(0, 12);
}

function nowISO() {
  return new Date().toISOString();
}

function loadState() {
  try {
    const raw = readJsonSafe(resolveStatePath(RECORDS_PATH), { ...DEFAULT_STATE });
    if (!raw || typeof raw !== "object") return { ...DEFAULT_STATE };
    const s = { ...DEFAULT_STATE };
    for (const k of Object.keys(DEFAULT_STATE)) {
      if (raw[k] && typeof raw[k] === "object") s[k] = raw[k];
    }
    return s;
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function saveState(s) {
  try {
    return writeJson(resolveStatePath(RECORDS_PATH), s);
  } catch {
    return false; // fail-open
  }
}

function recordsPath() {
  return resolveStatePath(RECORDS_PATH);
}

function withRecordsLock(fn) {
  const file = recordsPath();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch {
    return fn(); // preserve the legacy fail-open result when persistence is unavailable
  }
  return withLock(file, fn);
}

function ensureIndexes(s) {
  if (!s.byTask) s.byTask = {};
  if (!s.byAgent) s.byAgent = {};
  if (!s.byStatus) s.byStatus = {};
  [STATUS_STARTED, STATUS_IN_PROGRESS, STATUS_COMPLETED, STATUS_FAILED, STATUS_BLOCKED, STATUS_CANCELLED].forEach(
    (st) => { if (!s.byStatus[st]) s.byStatus[st] = []; }
  );
  return s;
}

// --- Record lifecycle ---

/**
 * Start a new execution record.
 * @param {object} opts { taskId?, agentId, model, provider, rootDir? }
 * @returns {object} { ok, runId, record }
 */
function startRun(opts = {}) {
  const {
    taskId = genTaskId(),
    agentId = "orchestra",
    model = "unknown",
    provider = "unknown",
    rootDir = null,
  } = opts;

  try {
    return withRecordsLock(() => {
      const s = ensureIndexes(loadState());
      const runId = genRunId();
      const now = nowISO();

    const record = {
      runId,
      taskId,
      agentId,
      model,
      provider,
      rootDir,
      startTime: now,
      endTime: null,
      durationMs: null,
      status: STATUS_STARTED,
      tokens: { input: 0, output: 0, total: 0, cacheRead: 0, cacheCreation: 0 },
      cost: { estimatedUsd: 0, actualUsd: null, source: "hardcoded-fallback" },
      toolCalls: { count: 0, list: [] },
      retryCount: 0,
      errors: [],
      validationResults: [],
      humanApprovals: [],
      metadata: {},
    };

    s.runs[runId] = record;
    if (!s.byTask[taskId]) s.byTask[taskId] = [];
    s.byTask[taskId].push(runId);
    if (!s.byAgent[agentId]) s.byAgent[agentId] = [];
    s.byAgent[agentId].push(runId);
    if (!s.byStatus[STATUS_STARTED]) s.byStatus[STATUS_STARTED] = [];
    s.byStatus[STATUS_STARTED].push(runId);

    // Ring cap: trim oldest runs
    const allRunIds = Object.keys(s.runs);
    if (allRunIds.length > MAX_RECORDS) {
      const sorted = allRunIds.sort((a, b) => {
        const ta = s.runs[a]?.startTime || "";
        const tb = s.runs[b]?.startTime || "";
        return ta.localeCompare(tb);
      });
      const toRemove = sorted.slice(0, allRunIds.length - MAX_RECORDS);
      for (const rid of toRemove) {
        const r = s.runs[rid];
        if (r) {
          // Remove from indexes
          if (s.byTask[r.taskId]) s.byTask[r.taskId] = s.byTask[r.taskId].filter((x) => x !== rid);
          if (s.byAgent[r.agentId]) s.byAgent[r.agentId] = s.byAgent[r.agentId].filter((x) => x !== rid);
          if (s.byStatus[r.status]) s.byStatus[r.status] = s.byStatus[r.status].filter((x) => x !== rid);
        }
        delete s.runs[rid];
      }
    }

      saveState(s);
      return { ok: true, runId, record };
    });
  } catch {
    return { ok: false, runId: null, record: null };
  }
}

/**
 * Update an in-progress run record.
 * @param {string} runId
 * @param {object} patch { status?, tokens?, cost?, toolCalls?, retryCount?, errors?,
 *   validationResults?, humanApprovals?, metadata?, endTime? }
 * @returns {object} { ok, record }
 */
function updateRun(runId, patch = {}) {
  try {
    return withRecordsLock(() => {
      const s = ensureIndexes(loadState());
      const record = s.runs[runId];
      if (!record) return { ok: false, error: "not_found" };

    // Move from old status index to new
    if (patch.status && patch.status !== record.status) {
      if (s.byStatus[record.status]) {
        s.byStatus[record.status] = s.byStatus[record.status].filter((x) => x !== runId);
      }
      if (!s.byStatus[patch.status]) s.byStatus[patch.status] = [];
      s.byStatus[patch.status].push(runId);
      record.status = patch.status;
    }

    // Merge token deltas
    if (patch.tokens) {
      for (const k of ["input", "output", "total", "cacheRead", "cacheCreation"]) {
        if (Number.isFinite(patch.tokens[k])) {
          record.tokens[k] = (record.tokens[k] || 0) + patch.tokens[k];
        }
      }
    }

    // Merge cost
    if (patch.cost) {
      if (Number.isFinite(patch.cost.estimatedUsd)) {
        record.cost.estimatedUsd = (record.cost.estimatedUsd || 0) + patch.cost.estimatedUsd;
      }
      if (patch.cost.actualUsd != null) record.cost.actualUsd = patch.cost.actualUsd;
      if (patch.cost.source) record.cost.source = patch.cost.source;
    }

    // Tool calls: append new ones, cap count
    if (patch.toolCalls) {
      if (Number.isFinite(patch.toolCalls.count)) {
        record.toolCalls.count = (record.toolCalls.count || 0) + patch.toolCalls.count;
      }
      if (Array.isArray(patch.toolCalls.list)) {
        for (const tc of patch.toolCalls.list) {
          if (record.toolCalls.list.length < MAX_TOOL_CALLS_PER_RUN) {
            record.toolCalls.list.push(tc);
          }
        }
      }
    }

    // Retry count
    if (Number.isFinite(patch.retryCount)) {
      record.retryCount = patch.retryCount;
    }

    // Errors: append, cap
    if (Array.isArray(patch.errors)) {
      for (const e of patch.errors) {
        if (record.errors.length < MAX_ERRORS_PER_RUN) {
          record.errors.push({ ...e, at: e.at || nowISO() });
        }
      }
    }

    // Validation results: replace or append
    if (Array.isArray(patch.validationResults)) {
      record.validationResults = patch.validationResults;
    }

    // Human approvals: append, cap
    if (Array.isArray(patch.humanApprovals)) {
      for (const a of patch.humanApprovals) {
        if (record.humanApprovals.length < MAX_APPROVALS_PER_RUN) {
          record.humanApprovals.push({ ...a, at: a.at || nowISO() });
        }
      }
    }

    // Metadata: merge
    if (patch.metadata && typeof patch.metadata === "object") {
      record.metadata = { ...record.metadata, ...patch.metadata };
    }

    // End time
    if (patch.endTime) {
      record.endTime = patch.endTime;
      if (record.startTime) {
        record.durationMs = new Date(patch.endTime).getTime() - new Date(record.startTime).getTime();
      }
    }

      saveState(s);
      return { ok: true, record };
    });
  } catch {
    return { ok: false, error: "update_failed" };
  }
}

/**
 * Complete a run record.
 * @param {string} runId
 * @param {object} opts { status, endTime?, tokens?, cost?, validationResults?, humanApprovals? }
 * @returns {object} { ok, record }
 */
function completeRun(runId, opts = {}) {
  const { status = STATUS_COMPLETED, endTime = nowISO(), ...rest } = opts;
  return updateRun(runId, { ...rest, status, endTime });
}

/**
 * Get a run record by ID.
 * @returns {object} { ok, record }
 */
function getRun(runId) {
  try {
    const s = loadState();
    return { ok: true, record: s.runs[runId] || null };
  } catch {
    return { ok: false, record: null };
  }
}

/**
 * Query run records with filters.
 * @param {object} opts { taskId?, agentId?, status?, model?, provider?, limit?, offset? }
 * @returns {object} { ok, records: [], total }
 */
function queryRuns(opts = {}) {
  try {
    const s = loadState();
    let ids = Object.keys(s.runs);

    if (opts.taskId) ids = ids.filter((id) => s.runs[id].taskId === opts.taskId);
    if (opts.agentId) ids = ids.filter((id) => s.runs[id].agentId === opts.agentId);
    if (opts.status) ids = ids.filter((id) => s.runs[id].status === opts.status);
    if (opts.model) ids = ids.filter((id) => s.runs[id].model === opts.model);
    if (opts.provider) ids = ids.filter((id) => s.runs[id].provider === opts.provider);

    // Sort by startTime descending (newest first)
    ids.sort((a, b) => {
      const ta = s.runs[a]?.startTime || "";
      const tb = s.runs[b]?.startTime || "";
      return tb.localeCompare(ta);
    });

    const total = ids.length;
    const offset = Number.isFinite(opts.offset) ? opts.offset : 0;
    const limit = Number.isFinite(opts.limit) ? opts.limit : 50;
    const pageIds = ids.slice(offset, offset + limit);

    const records = pageIds.map((id) => s.runs[id]);
    return { ok: true, records, total };
  } catch {
    return { ok: false, records: [], total: 0 };
  }
}

/**
 * Get summary statistics across all runs.
 * @returns {object} { totalRuns, byStatus, byAgent, byModel, avgDurationMs, totalCostUsd, totalTokens }
 */
function getSummary() {
  try {
    const s = loadState();
    const records = Object.values(s.runs);
    const byStatus = {};
    const byAgent = {};
    const byModel = {};
    let totalDuration = 0;
    let durationCount = 0;
    let totalCost = 0;
    let totalTokens = 0;

    for (const r of records) {
      byStatus[r.status] = (byStatus[r.status] || 0) + 1;
      byAgent[r.agentId] = (byAgent[r.agentId] || 0) + 1;
      byModel[r.model] = (byModel[r.model] || 0) + 1;
      if (r.durationMs != null) { totalDuration += r.durationMs; durationCount++; }
      if (r.cost && r.cost.estimatedUsd != null) totalCost += r.cost.estimatedUsd;
      if (r.tokens && r.tokens.total != null) totalTokens += r.tokens.total;
    }

    return {
      totalRuns: records.length,
      byStatus,
      byAgent,
      byModel,
      avgDurationMs: durationCount > 0 ? totalDuration / durationCount : 0,
      totalCostUsd: totalCost,
      totalTokens,
    };
  } catch {
    return {
      totalRuns: 0, byStatus: {}, byAgent: {}, byModel: {},
      avgDurationMs: 0, totalCostUsd: 0, totalTokens: 0,
    };
  }
}

// --- Module initialization: load existing state on load ---
// (State is loaded lazily per-call, so no init needed.)

module.exports = {
  STATUS_STARTED,
  STATUS_IN_PROGRESS,
  STATUS_COMPLETED,
  STATUS_FAILED,
  STATUS_BLOCKED,
  STATUS_CANCELLED,
  MAX_RECORDS,
  genRunId,
  genTaskId,
  nowISO,
  loadState,
  saveState,
  startRun,
  updateRun,
  completeRun,
  getRun,
  queryRuns,
  getSummary,
};
