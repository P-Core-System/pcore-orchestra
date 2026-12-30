"use strict";

/**
 * Execution Budget System — P0 cost-control and autonomy governance.
 *
 * Tracks consumption across every budget dimension for a single orchestration
 * run and returns a bounded decision: CONTINUE / WARN / STOP / HARD_STOP.
 *
 * Budget dimensions (all per-run unless noted):
 *   - maxDurationMs   wall-clock time for the run
 *   - maxIterations   total phase/agent iterations
 *   - maxToolCalls    tool invocations across all agents
 *   - maxModelCalls   model invocations across all agents
 *   - maxTokens       estimated input+output tokens across all agents
 *   - maxEstCostUsd   estimated financial cost (USD) across all agents
 *   - maxParallelAgents concurrent agents at any one time
 *   - maxRetryAttempts retries per failed phase
 *
 * Hierarchy: task > agent > model > project > daily > monthly. A breach at any
 * level stops execution at that level (task budget is the tightest binding
 * constraint; project/daily/monthly are account-level guards).
 *
 * All functions are pure/safe — never throw, always return a sensible default
 * so the host can fall back to its own judgment. Fail-open on corrupt state.
 *
 * Cost model: exact provider pricing is not available in the hook process, so
 * estimates are clearly marked. The `estimateCostUsd()` helper converts
 * input/output tokens using a provider+model rate table; unknown models use a
 * conservative default and are flagged as estimated.
 */

const path = require("node:path");
const fs = require("node:fs");
const { readJsonSafe, writeJson, resolveStatePath, withLock } = require("./safe-write.js");
const { loadProjectBudgetOverrides } = require("./project-identity.js");

const BUDGET_PATH = path.join(__dirname, "..", "state", "execution-budgets.json");

// --- Default budgets (tunable via environment or project.yaml) ---

const DEFAULT_TASK_BUDGET = {
  maxDurationMs: 30 * 60 * 1000,   // 30 minutes per task
  maxIterations: 8,                // phase iterations per task
  maxToolCalls: 200,               // tool invocations per task
  maxModelCalls: 60,               // model invocations per task
  maxTokens: 200000,               // estimated tokens per task
  maxEstCostUsd: 5.00,             // estimated USD per task
  maxParallelAgents: 4,
  maxRetryAttempts: 3,
};

const DEFAULT_AGENT_BUDGET = {
  maxDurationMs: 15 * 60 * 1000,   // 15 minutes per agent
  maxIterations: 3,                // iterations per agent per phase
  maxToolCalls: 50,
  maxModelCalls: 20,
  maxTokens: 50000,
  maxEstCostUsd: 2.00,
  maxParallelAgents: 1,
  maxRetryAttempts: 2,
};

const DEFAULT_MODEL_BUDGET = {
  maxModelCallsPerHour: 120,       // per model per hour
  maxTokensPerHour: 500000,
  maxEstCostUsdPerHour: 10.00,
};

const DEFAULT_PROJECT_BUDGET = {
  maxEstCostUsdPerDay: 50.00,
  maxEstCostUsdPerMonth: 500.00,
  maxToolCallsPerDay: 2000,
  maxModelCallsPerDay: 600,
};

// --- Provider cost estimates (USD per 1K tokens, input/output) ---
// Pricing source priority: provider API (actual) > config file > hardcoded fallback (estimated).
// All rates are clearly marked with their source so callers know whether cost is
// exact or estimated. Unknown models use a conservative default and are flagged as estimated.
const PRICING_CONFIG_PATH = path.join(__dirname, "..", "state", "model-pricing.json");

// Hardcoded fallback rates — clearly estimated, conservative (overestimate rather than under).
const HARDCODED_RATES = new Map([
  ["opencode/big-pickle", { input: 0.000, output: 0.000, source: "hardcoded-fallback", estimated: true }],
  ["opencode/big-pickle#fast", { input: 0.000, output: 0.000, source: "hardcoded-fallback", estimated: true }],
  ["composer-2.5", { input: 0.000, output: 0.000, source: "hardcoded-fallback", estimated: true }],
  ["grok-4.6", { input: 0.0003, output: 0.0006, source: "hardcoded-fallback", estimated: true }],
  ["default", { input: 0.001, output: 0.002, source: "hardcoded-fallback", estimated: true }],
]);

// Live pricing: loaded from config file or provider API refresh.
let MODEL_COST_RATES = new Map(HARDCODED_RATES);
let PRICING_LAST_REFRESHED = null;
let PRICING_SOURCE = "hardcoded-fallback";

// --- Pricing config file (JSON) ---
// Format: { "models": { "model-id": { input: 0.0003, output: 0.0006 } }, "refreshedAt": "ISO", "source": "provider-api|config-file" }
function loadPricingConfig() {
  try {
    const raw = readJsonSafe(resolveStatePath(PRICING_CONFIG_PATH), null);
    if (!raw || typeof raw !== "object") return false;
    const models = raw.models || {};
    let changed = false;
    for (const [modelId, rate] of Object.entries(models)) {
      if (!rate || typeof rate !== "object") continue;
      const input = Number(rate.input);
      const output = Number(rate.output);
      if (!Number.isFinite(input) || !Number.isFinite(output)) continue;
      const key = String(modelId).toLowerCase();
      const existing = MODEL_COST_RATES.get(key);
      const newRate = {
        input,
        output,
        source: raw.source || "config-file",
        estimated: raw.source !== "provider-api",
      };
      if (!existing || existing.source === "hardcoded-fallback" || existing.source === "config-file") {
        MODEL_COST_RATES.set(key, newRate);
        changed = true;
      }
    }
    if (raw.refreshedAt) PRICING_LAST_REFRESHED = raw.refreshedAt;
    if (raw.source) PRICING_SOURCE = raw.source;
    return changed;
  } catch {
    return false;
  }
}

/**
 * Best-effort refresh of model pricing from provider APIs.
 * Never throws — on any failure, keeps existing rates (hardcoded fallback).
 * Providers are queried in parallel with a short timeout.
 */
async function refreshPricingFromProviders() {
  const providers = [
    { name: "opencode", url: "https://opencode.ai/api/models", key: "opencode" },
    { name: "cursor", url: "https://cursor.com/api/pricing", key: "cursor" },
  ];

  const results = await Promise.allSettled(
    providers.map(async (p) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const resp = await fetch(p.url, { signal: controller.signal });
        if (!resp.ok) return null;
        const data = await resp.json();
        clearTimeout(timeout);
        return { provider: p.name, data };
      } catch {
        clearTimeout(timeout);
        return null;
      }
    })
  );

  let updated = false;
  for (const result of results) {
    if (result.status !== "fulfilled" || !result.value) continue;
    const { provider, data } = result.value;
    try {
      const parsed = parseProviderPricing(provider, data);
      if (parsed && parsed.models) {
        for (const [modelId, rate] of Object.entries(parsed.models)) {
          const key = String(modelId).toLowerCase();
          MODEL_COST_RATES.set(key, {
            ...rate,
            source: "provider-api",
            estimated: false,
          });
          updated = true;
        }
      }
    } catch {
      // Ignore parse errors from any single provider — fail-open.
    }
  }

  if (updated) {
    PRICING_LAST_REFRESHED = new Date().toISOString();
    PRICING_SOURCE = "provider-api";
    // Persist refreshed pricing to config file for subsequent runs.
    try {
      const config = {
        models: {},
        refreshedAt: PRICING_LAST_REFRESHED,
        source: "provider-api",
      };
      for (const [key, rate] of MODEL_COST_RATES) {
        config.models[key] = { input: rate.input, output: rate.output };
      }
      writeJson(resolveStatePath(PRICING_CONFIG_PATH), config);
    } catch {
      // Persistence failure is non-fatal — rates still in memory.
    }
  }

  return updated;
}

function parseProviderPricing(provider, data) {
  // Provider-specific parsers — each returns { models: { modelId: { input, output } } } or null.
  // These are intentionally conservative: only parse well-known shapes.
  if (provider === "opencode") {
    // OpenCode may return { models: [{ id, pricing: { input, output } }] } or similar.
    const models = {};
    const list = data && data.models ? (Array.isArray(data.models) ? data.models : [data.models]) : [];
    for (const m of list) {
      if (!m || !m.id) continue;
      const pricing = m.pricing || m.cost || {};
      const input = Number(pricing.input || pricing.inputPer1k || pricing.per1kInput || 0);
      const output = Number(pricing.output || pricing.outputPer1k || pricing.per1kOutput || 0);
      if (input >= 0 && output >= 0) {
        models[m.id] = { input, output };
      }
    }
    return Object.keys(models).length > 0 ? { models } : null;
  }
  if (provider === "cursor") {
    // Cursor may return { plans: [{ models: [{ id, pricePer1kInput, pricePer1kOutput] }] } ].
    const models = {};
    const plans = data && data.plans ? (Array.isArray(data.plans) ? data.plans : [data.plans]) : [];
    for (const plan of plans) {
      const list = plan && plan.models ? (Array.isArray(plan.models) ? plan.models : [plan.models]) : [];
      for (const m of list) {
        if (!m || !m.id) continue;
        const input = Number(m.pricePer1kInput || m.input || 0);
        const output = Number(m.pricePer1kOutput || m.output || 0);
        if (input >= 0 && output >= 0) {
          models[m.id] = { input, output };
        }
      }
    }
    return Object.keys(models).length > 0 ? { models } : null;
  }
  return null;
}

function getCostRate(modelId) {
  if (!modelId) return MODEL_COST_RATES.get("default");
  const key = String(modelId).toLowerCase();
  if (MODEL_COST_RATES.has(key)) return MODEL_COST_RATES.get(key);
  // Conservative default for unknown models — overestimate rather than under.
  return MODEL_COST_RATES.get("default");
}

/**
 * Get pricing info for a model: rate + source + estimated flag.
 * Callers can use this to display whether cost is exact or estimated.
 */
function getPricingInfo(modelId) {
  const rate = getCostRate(modelId);
  return {
    modelId,
    inputPer1k: rate.input,
    outputPer1k: rate.output,
    source: rate.source || "hardcoded-fallback",
    estimated: rate.estimated !== false,
    lastRefreshed: PRICING_LAST_REFRESHED,
  };
}

/**
 * Estimate cost in USD from input/output tokens for a model.
 * Returns { costUsd, estimated, source } — estimated is true unless pricing came
 * from a provider API, source indicates where the rate came from.
 */
function estimateCostUsd(modelId, inputTokens, outputTokens) {
  const rate = getCostRate(modelId);
  const inputCost = ((inputTokens || 0) / 1000) * rate.input;
  const outputCost = ((outputTokens || 0) / 1000) * rate.output;
  return {
    costUsd: inputCost + outputCost,
    estimated: rate.estimated !== false,
    source: rate.source || "hardcoded-fallback",
  };
}

// Initialize pricing from config file on module load (fail-open).
loadPricingConfig();

// --- State ---

const DEFAULT_BUDGET_STATE = {
  version: 1,
  runs: {},             // runId -> budget consumption record
  agents: {},           // agentId -> per-agent consumption
  models: {},           // modelId -> per-model consumption
  projects: {},         // projectSlug -> per-project consumption
  projectMonthly: {},   // projectSlug -> per-project calendar-month consumption
  daily: {},            // UTC day -> aggregate consumption
  monthly: {},          // YYYY-MM -> aggregate consumption
};

function getRunId(state) {
  return (
    (state && state.tokens && state.tokens.run_id) ||
    (state && state.runId) ||
    process.env.PCORE_RUN_ID ||
    "unknown"
  );
}

function getProjectSlug(state) {
  return (
    (state && state.project && state.project.slug) ||
    process.env.PCORE_PROJECT_SLUG ||
    "unknown"
  );
}

function dayKey(at) {
  const d = at instanceof Date ? at : new Date(typeof at === "number" ? at : Date.now());
  return d.toISOString().slice(0, 10);
}

function monthKey(at) {
  const d = at instanceof Date ? at : new Date(typeof at === "number" ? at : Date.now());
  return d.toISOString().slice(0, 7); // YYYY-MM
}

function hourKey(at) {
  const d = at instanceof Date ? at : new Date(typeof at === "number" ? at : Date.now());
  return d.toISOString().slice(0, 13); // YYYY-MM-DDTH
}

// --- Load / save (atomic, quarantine-on-corrupt, fail-open) ---

function loadState() {
  try {
    const raw = readJsonSafe(resolveStatePath(BUDGET_PATH), { ...DEFAULT_BUDGET_STATE });
    if (!raw || typeof raw !== "object") return { ...DEFAULT_BUDGET_STATE };
    const s = { ...DEFAULT_BUDGET_STATE };
    for (const k of Object.keys(DEFAULT_BUDGET_STATE)) {
      if (raw[k] && typeof raw[k] === "object") s[k] = raw[k];
    }
    return s;
  } catch {
    return { ...DEFAULT_BUDGET_STATE };
  }
}

function saveState(s) {
  try {
    return writeJson(resolveStatePath(BUDGET_PATH), s);
  } catch {
    return false; // fail-open — never block work on a write failure
  }
}

// --- Budget consumption record ---

const WARN_RATIO = 0.85;
const CONSUMPTION_FIELDS = [
  "iterations", "toolCalls", "modelCalls", "tokens", "estCostUsd",
  "durationMs", "parallelAgents", "retryAttempts",
];

const TASK_CHECKS = [
  ["maxDurationMs", "durationMs", "duration"],
  ["maxIterations", "iterations", "iterations"],
  ["maxToolCalls", "toolCalls", "tool calls"],
  ["maxModelCalls", "modelCalls", "model calls"],
  ["maxTokens", "tokens", "tokens"],
  ["maxEstCostUsd", "estCostUsd", "estimated cost"],
  ["maxParallelAgents", "parallelAgents", "parallel agents"],
  ["maxRetryAttempts", "retryAttempts", "retry attempts"],
];

const MODEL_CHECKS = [
  ["maxModelCallsPerHour", "modelCallsThisHour", "model calls/hour"],
  ["maxTokensPerHour", "tokensThisHour", "tokens/hour"],
  ["maxEstCostUsdPerHour", "estCostUsdThisHour", "estimated cost/hour"],
];

const DAY_CHECKS = [
  ["maxEstCostUsdPerDay", "estCostUsdToday", "cost/day"],
  ["maxToolCallsPerDay", "toolCallsToday", "tool calls/day"],
  ["maxModelCallsPerDay", "modelCallsToday", "model calls/day"],
];

const MONTH_CHECKS = [
  ["maxEstCostUsdPerMonth", "estCostUsdThisMonth", "cost/month"],
];

function newRunBudget(taskBudget) {
  const b = { ...DEFAULT_TASK_BUDGET, ...(taskBudget || {}) };
  return {
    startAt: new Date().toISOString(),
    durationMs: 0,
    iterations: 0,
    toolCalls: 0,
    modelCalls: 0,
    tokens: 0,
    estCostUsd: 0,
    parallelAgents: 0,
    retryAttempts: 0,
    limit: b,
    status: "ok", // ok | warn | stop | hard_stop
    reason: null,
    checkedAt: null,
  };
}

function validLimit(value) {
  return Number.isFinite(value) && value > 0;
}

function mergeLimits(defaults, override) {
  const merged = { ...defaults };
  for (const [key, value] of Object.entries(override || {})) {
    if (validLimit(value)) merged[key] = value;
  }
  return merged;
}

function tightenLimits(current, proposed) {
  const tightened = mergeLimits({}, current);
  for (const [key, value] of Object.entries(proposed || {})) {
    if (!validLimit(value)) continue;
    tightened[key] = validLimit(tightened[key]) ? Math.min(tightened[key], value) : value;
  }
  return tightened;
}

function storedLimits(record, checks) {
  let stored = record && record.limit ? { ...record.limit } : {};
  for (const [key] of checks) {
    if (validLimit(record && record[key])) stored = tightenLimits(stored, { [key]: record[key] });
  }
  return Object.keys(stored).length > 0 ? stored : null;
}

function resolveLimits(rootDir, taskBudget) {
  const project = rootDir ? getProjectBudgetLimits(rootDir) : null;
  return {
    task: tightenLimits(project && project.task ? project.task : DEFAULT_TASK_BUDGET, taskBudget),
    agent: mergeLimits(DEFAULT_AGENT_BUDGET, project && project.agent),
    model: mergeLimits(DEFAULT_MODEL_BUDGET, project && project.model),
    project: mergeLimits(DEFAULT_PROJECT_BUDGET, project && project.project),
    daily: { ...DEFAULT_PROJECT_BUDGET },
    monthly: { ...DEFAULT_PROJECT_BUDGET },
  };
}

function numeric(record, canonical, legacy) {
  if (Number.isFinite(record && record[canonical])) return record[canonical];
  return Number.isFinite(record && record[legacy]) ? record[legacy] : 0;
}

function syncLegacyCounters(record, aliases) {
  for (const [canonical, legacy] of aliases) {
    const value = numeric(record, canonical, legacy);
    record[canonical] = value;
    record[legacy] = value;
  }
}

function add(record, key, value) {
  if (Number.isFinite(value) && value !== 0) record[key] = (record[key] || 0) + value;
}

function initializeAgent(state, agentId, runId, limits, now) {
  const container = state.agents[agentId] || {};
  if (!container.runs || typeof container.runs !== "object") container.runs = {};
  if (!container.runs[runId]) {
    const legacy = Object.keys(container.runs).length === 0 ? container : {};
    container.runs[runId] = {
      runId,
      startAt: legacy.startAt || new Date(now).toISOString(),
      iterations: numeric(legacy, "iterations", "iterations"),
      toolCalls: numeric(legacy, "toolCalls", "toolCalls"),
      modelCalls: numeric(legacy, "modelCalls", "modelCalls"),
      tokens: numeric(legacy, "tokens", "tokens"),
      estCostUsd: numeric(legacy, "estCostUsd", "estCostUsd"),
      parallelAgents: numeric(legacy, "parallelAgents", "parallelAgents"),
      retryAttempts: numeric(legacy, "retryAttempts", "retryAttempts"),
      durationMs: numeric(legacy, "durationMs", "durationMs"),
      limit: tightenLimits(storedLimits(legacy, TASK_CHECKS) || limits, limits),
    };
  }
  state.agents[agentId] = container;
  const record = container.runs[runId];
  record.limit = tightenLimits(record.limit || limits, limits);
  return record;
}

function initializeModel(state, modelId, limits, hour) {
  const record = state.models[modelId] || {};
  syncLegacyCounters(record, [
    ["modelCallsThisHour", "callsThisHour"],
    ["tokensThisHour", "tokensThisHour"],
    ["estCostUsdThisHour", "costThisHour"],
  ]);
  if (record.hour !== hour) {
    record.modelCallsThisHour = 0;
    record.tokensThisHour = 0;
    record.estCostUsdThisHour = 0;
    record.callsThisHour = 0;
    record.costThisHour = 0;
  }
  record.hour = hour;
  record.limit = tightenLimits(storedLimits(record, MODEL_CHECKS) || limits, limits);
  state.models[modelId] = record;
  return record;
}

function initializeDayRecord(record, limits, day) {
  const current = record && record.day === day ? record : {};
  syncLegacyCounters(current, [
    ["toolCallsToday", "callsToday"],
    ["modelCallsToday", "modelCallsToday"],
    ["estCostUsdToday", "costToday"],
  ]);
  current.day = day;
  current.limit = current.limit ? tightenLimits(current.limit, limits) : { ...limits };
  return current;
}

function initializeMonthRecord(record, limits, month) {
  const current = record && (record.month === month || record.day === month) ? record : {};
  syncLegacyCounters(current, [["estCostUsdThisMonth", "costToday"]]);
  current.month = month;
  current.day = month;
  current.limit = current.limit ? tightenLimits(current.limit, limits) : { ...limits };
  return current;
}

function applyDelta(run, agent, model, project, projectMonth, daily, monthly, delta, now) {
  for (const field of CONSUMPTION_FIELDS) {
    const value = Number.isFinite(delta[field]) ? delta[field] : 0;
    add(run, field, value);
    add(agent, field, value);
  }
  add(model, "modelCallsThisHour", delta.modelCalls);
  add(model, "tokensThisHour", delta.tokens);
  add(model, "estCostUsdThisHour", delta.estCostUsd);
  for (const record of [project, daily]) {
    add(record, "toolCallsToday", delta.toolCalls);
    add(record, "modelCallsToday", delta.modelCalls);
    add(record, "estCostUsdToday", delta.estCostUsd);
  }
  add(monthly, "estCostUsdThisMonth", delta.estCostUsd);
  add(projectMonth, "estCostUsdThisMonth", delta.estCostUsd);
  run.durationMs = now - new Date(run.startAt).getTime();
  agent.durationMs = now - new Date(agent.startAt).getTime();
  run.checkedAt = new Date(now).toISOString();
  agent.checkedAt = run.checkedAt;
  syncAliases(model, project, projectMonth, daily, monthly);
}

function syncAliases(model, project, projectMonth, daily, monthly) {
  model.callsThisHour = model.modelCallsThisHour;
  model.costThisHour = model.estCostUsdThisHour;
  for (const record of [project, daily]) {
    record.callsToday = record.toolCallsToday;
    record.costToday = record.estCostUsdToday;
  }
  monthly.costToday = monthly.estCostUsdThisMonth;
  projectMonth.costToday = projectMonth.estCostUsdThisMonth;
}

function evaluateChecks(record, limit, checks) {
  let warning = null;
  for (const [limitKey, valueKey, label] of checks) {
    const cap = limit[limitKey];
    if (!validLimit(cap)) continue;
    const value = Number.isFinite(record[valueKey]) ? record[valueKey] : 0;
    const ratio = value / cap;
    if (ratio >= 1) return { action: "stop", reason: `${label} ${value} >= limit ${cap}` };
    if (!warning && ratio >= WARN_RATIO) {
      warning = { action: "warn", reason: `${label} at ${Math.round(ratio * 100)}% of limit ${cap}` };
    }
  }
  return warning || { action: "continue", reason: null };
}

function evaluateHierarchy(records, limits) {
  const projectDay = evaluateChecks(records.project, records.project.limit || limits.project, DAY_CHECKS);
  const projectMonth = evaluateChecks(records.projectMonth, records.projectMonth.limit || limits.project, MONTH_CHECKS);
  return {
    task: evaluateChecks(records.run, records.run.limit || limits.task, TASK_CHECKS),
    agent: evaluateChecks(records.agent, records.agent.limit || limits.agent, TASK_CHECKS),
    model: evaluateChecks(records.model, records.model.limit || limits.model, MODEL_CHECKS),
    project: strongerEvaluation(projectDay, projectMonth),
    daily: evaluateChecks(records.daily, limits.daily, DAY_CHECKS),
    monthly: evaluateChecks(records.monthly, limits.monthly, MONTH_CHECKS),
  };
}

function strongerEvaluation(first, second) {
  const rank = { continue: 0, warn: 1, stop: 2 };
  return rank[second.action] > rank[first.action] ? second : first;
}

function hierarchyResult(budgets) {
  const order = ["task", "agent", "model", "project", "daily", "monthly"];
  for (const level of order) {
    if (budgets[level].action !== "stop") continue;
    const action = level === "task" || level === "agent" ? "stop" : "hard_stop";
    return { allowed: false, action, reason: `${levelLabel(level)} budget exceeded: ${budgets[level].reason}`, budgets };
  }
  for (const level of order) {
    if (budgets[level].action === "warn") {
      return { allowed: true, action: "warn", reason: `${levelLabel(level)} budget warning: ${budgets[level].reason}`, budgets };
    }
  }
  return { allowed: true, action: "continue", reason: null, budgets };
}

function levelLabel(level) {
  return level.charAt(0).toUpperCase() + level.slice(1);
}

function prepareRecords(state, orchestraState, limits, now, create) {
  const runId = getRunId(orchestraState);
  const projectSlug = getProjectSlug(orchestraState);
  const agentId = (orchestraState && orchestraState.last_subagent) || "unknown";
  const modelId = (orchestraState && orchestraState.model) || "default";
  const day = dayKey(now);
  const month = monthKey(now);
  const hour = hourKey(now);
  if (!state.runs[runId] && create) state.runs[runId] = newRunBudget(limits.task);
  const run = state.runs[runId] || newRunBudget(limits.task);
  run.limit = tightenLimits(run.limit || DEFAULT_TASK_BUDGET, limits.task);
  const agent = initializeAgent(state, agentId, runId, limits.agent, now);
  const model = initializeModel(state, modelId, limits.model, hour);
  state.projects[projectSlug] = initializeDayRecord(state.projects[projectSlug], limits.project, day);
  state.projectMonthly[projectSlug] = initializeMonthRecord(state.projectMonthly[projectSlug], limits.project, month);
  state.daily[day] = initializeDayRecord(state.daily[day], limits.daily, day);
  state.monthly[month] = initializeMonthRecord(state.monthly[month], limits.monthly, month);
  return {
    run,
    agent,
    model,
    project: state.projects[projectSlug],
    projectMonth: state.projectMonthly[projectSlug],
    daily: state.daily[day],
    monthly: state.monthly[month],
  };
}

function withBudgetLock(filePath, callback) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  return withLock(filePath, callback);
}

// --- Consumption tracking ---

/**
 * Record consumption against all budget levels for one run.
 * @param {object} state orchestra state
 * @param {object} delta { iterations?, toolCalls?, modelCalls?, tokens?,
 *   estCostUsd?, durationMs?, parallelAgents?, retryAttempts? }
 * @param {object} [taskBudget] overrides for this task's DEFAULT_TASK_BUDGET
 * @returns {object} { allowed: boolean, action: "continue"|"warn"|"stop"|"hard_stop",
 *   reason: string|null, budgets: { task, agent, model, project, daily, monthly } }
 */
/**
 * Merge project budget overrides into default limits.
 * @param {string} rootDir - project root directory (for loading project.yaml)
 * @returns {object} { task, agent, model, project } merged limits
 */
function getProjectBudgetLimits(rootDir) {
  const overrides = loadProjectBudgetOverrides(rootDir);
  if (!overrides) return null;

  const limits = {};
  if (overrides.task) limits.task = { ...DEFAULT_TASK_BUDGET, ...overrides.task };
  if (overrides.agent) limits.agent = { ...DEFAULT_AGENT_BUDGET, ...overrides.agent };
  if (overrides.model) limits.model = { ...DEFAULT_MODEL_BUDGET, ...overrides.model };
  if (overrides.project) limits.project = { ...DEFAULT_PROJECT_BUDGET, ...overrides.project };
  return limits;
}

function consume(state, delta = {}, taskBudget = {}, rootDir = null) {
  const failOpen = { allowed: true, action: "continue", reason: null, budgets: {} };
  try {
    const filePath = resolveStatePath(BUDGET_PATH);
    return withBudgetLock(filePath, () => {
      const now = Date.now();
      const limits = resolveLimits(rootDir, taskBudget);
      const budgetState = loadState();
      const records = prepareRecords(budgetState, state, limits, now, true);
      applyDelta(records.run, records.agent, records.model, records.project, records.projectMonth, records.daily, records.monthly, delta, now);
      const result = hierarchyResult(evaluateHierarchy(records, limits));
      if (!saveState(budgetState)) return failOpen;
      return result;
    });
  } catch {
    return failOpen;
  }
}

// --- Query helpers ---

/**
 * Check whether a proposed action would exceed any budget, without consuming.
 * @returns {object} { allowed, action, reason }
 */
function checkBudget(state, delta = {}, taskBudget = {}, rootDir = null) {
  try {
    const filePath = resolveStatePath(BUDGET_PATH);
    return withBudgetLock(filePath, () => {
      const now = Date.now();
      const limits = resolveLimits(rootDir, taskBudget);
      const budgetState = loadState();
      const records = prepareRecords(budgetState, state, limits, now, false);
      applyDelta(records.run, records.agent, records.model, records.project, records.projectMonth, records.daily, records.monthly, delta, now);
      return hierarchyResult(evaluateHierarchy(records, limits));
    });
  } catch {
    return { allowed: true, action: "continue", reason: null, budgets: {} };
  }
}

/**
 * Get a summary of all budget consumption for reporting / observability.
 */
function getBudgetSummary(state) {
  try {
    const s = loadState();
    const runId = getRunId(state);
    const projectSlug = getProjectSlug(state);
    const run = s.runs[runId] || null;
    const agentId = (state && state.last_subagent) || "unknown";
    const modelId = (state && state.model) || "default";

    return {
      run: run || null,
      agent: s.agents[agentId] && s.agents[agentId].runs
        ? s.agents[agentId].runs[runId] || null
        : s.agents[agentId] || null,
      model: s.models[modelId] || null,
      project: s.projects[projectSlug] || null,
      projectMonth: s.projectMonthly[projectSlug] || null,
      updatedAt: new Date().toISOString(),
    };
  } catch {
    return { error: "budget summary unavailable" };
  }
}

/**
 * Reset a run's budget (e.g. on resume after a clean checkpoint).
 * Fail-open.
 */
function resetRunBudget(state) {
  try {
    const filePath = resolveStatePath(BUDGET_PATH);
    return withBudgetLock(filePath, () => {
      const s = loadState();
      const runId = getRunId(state);
      s.runs[runId] = newRunBudget();
      for (const container of Object.values(s.agents)) {
        if (container && container.runs) delete container.runs[runId];
      }
      return Boolean(saveState(s));
    });
  } catch {
    return false;
  }
}

module.exports = {
  DEFAULT_TASK_BUDGET,
  DEFAULT_AGENT_BUDGET,
  DEFAULT_MODEL_BUDGET,
  DEFAULT_PROJECT_BUDGET,
  MODEL_COST_RATES,
  PRICING_LAST_REFRESHED,
  PRICING_SOURCE,
  getCostRate,
  getPricingInfo,
  estimateCostUsd,
  loadPricingConfig,
  refreshPricingFromProviders,
  getProjectBudgetLimits,
  consume,
  checkBudget,
  getBudgetSummary,
  resetRunBudget,
  newRunBudget,
};
