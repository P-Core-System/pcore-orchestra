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
const { readJsonSafe, writeJson, resolveStatePath } = require("./safe-write.js");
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
  const result = {
    allowed: true,
    action: "continue",
    reason: null,
    budgets: {},
  };

  try {
    const runId = getRunId(state);
    const projectSlug = getProjectSlug(state);
    const now = Date.now();
    const day = dayKey(now);
    const month = monthKey(now);
    const hour = hourKey(now);

    const s = loadState();

    // Initialize run record with project-level budget overrides if available
    const projectLimits = rootDir ? getProjectBudgetLimits(rootDir) : null;
    const mergedTaskBudget = projectLimits && projectLimits.task
      ? { ...taskBudget, ...projectLimits.task }
      : taskBudget;
    if (!s.runs[runId]) s.runs[runId] = newRunBudget(mergedTaskBudget);
    const run = s.runs[runId];
    const limit = run.limit;

    // Initialize agent record
    const agentId = (state && state.last_subagent) || "unknown";
    if (!s.agents[agentId]) s.agents[agentId] = { ...DEFAULT_AGENT_BUDGET, iterations: 0, toolCalls: 0, modelCalls: 0, tokens: 0, estCostUsd: 0, checkedAt: null };

    // Initialize model record
    const modelId = (state && state.model) || "default";
    if (!s.models[modelId]) s.models[modelId] = { ...DEFAULT_MODEL_BUDGET, callsThisHour: 0, tokensThisHour: 0, costThisHour: 0, hour };

    // Initialize project record
    if (!s.projects[projectSlug]) s.projects[projectSlug] = { ...DEFAULT_PROJECT_BUDGET, callsToday: 0, modelCallsToday: 0, costToday: 0, day };

    // Initialize daily/monthly
    if (!s.daily[day]) s.daily[day] = { ...DEFAULT_PROJECT_BUDGET, callsToday: 0, modelCallsToday: 0, costToday: 0, day };
    if (!s.monthly[month]) s.monthly[month] = { ...DEFAULT_PROJECT_BUDGET, costToday: 0, day: month };

    // Apply delta
    const fields = ["iterations", "toolCalls", "modelCalls", "tokens", "estCostUsd", "durationMs", "parallelAgents", "retryAttempts"];
    for (const f of fields) {
      const v = Number.isFinite(delta[f]) ? delta[f] : 0;
      if (v !== 0) {
        run[f] = (run[f] || 0) + v;
        s.agents[agentId][f] = (s.agents[agentId][f] || 0) + v;
        if (f === "modelCalls" || f === "tokens" || f === "estCostUsd") {
          s.models[modelId][`${f}ThisHour`] = (s.models[modelId][`${f}ThisHour`] || 0) + v;
        }
        if (f === "toolCalls" || f === "modelCalls" || f === "estCostUsd") {
          const key = f === "toolCalls" ? "callsToday" : f === "modelCalls" ? "modelCallsToday" : "costToday";
          s.projects[projectSlug][key] = (s.projects[projectSlug][key] || 0) + v;
          s.daily[day][key] = (s.daily[day][key] || 0) + v;
        }
      }
    }

    run.durationMs = now - new Date(run.startAt).getTime();
    run.checkedAt = new Date().toISOString();

    // --- Evaluate budgets (task first, tightest binding) ---

    const evalTask = evaluateTaskBudget(run, limit);
    result.budgets.task = evalTask;
    if (evalTask.action === "hard_stop") {
      result.allowed = false;
      result.action = "hard_stop";
      result.reason = `Task budget hard stop: ${evalTask.reason}`;
      saveState(s);
      return result;
    }
    if (evalTask.action === "stop") {
      result.allowed = false;
      result.action = "stop";
      result.reason = `Task budget exceeded: ${evalTask.reason}`;
      saveState(s);
      return result;
    }
    if (evalTask.action === "warn" && result.action === "continue") {
      result.action = "warn";
      result.reason = `Task budget warning: ${evalTask.reason}`;
    }

    // Project-level guard (account-level, cannot be overridden per-task)
    const evalProject = evaluateProjectBudget(s.projects[projectSlug], s.daily[day], s.monthly[month]);
    result.budgets.project = evalProject;
    if (evalProject.action === "hard_stop") {
      result.allowed = false;
      result.action = "hard_stop";
      result.reason = `Project budget hard stop: ${evalProject.reason}`;
      saveState(s);
      return result;
    }
    if (evalProject.action === "stop") {
      result.allowed = false;
      result.action = "stop";
      result.reason = `Project budget exceeded: ${evalProject.reason}`;
      saveState(s);
      return result;
    }

    // Model-level hourly guard
    const evalModel = evaluateModelBudget(s.models[modelId]);
    result.budgets.model = evalModel;
    if (evalModel.action === "hard_stop") {
      result.allowed = false;
      result.action = "hard_stop";
      result.reason = `Model budget hard stop: ${evalModel.reason}`;
      saveState(s);
      return result;
    }

    saveState(s);
    return result;
  } catch {
    // Fail-open: never let budget evaluation block real work
    result.action = "continue";
    result.allowed = true;
    result.reason = null;
    return result;
  }
}

function evaluateTaskBudget(run, limit) {
  const checks = [
    { key: "maxDurationMs", value: run.durationMs, label: "duration" },
    { key: "maxIterations", value: run.iterations, label: "iterations" },
    { key: "maxToolCalls", value: run.toolCalls, label: "tool calls" },
    { key: "maxModelCalls", value: run.modelCalls, label: "model calls" },
    { key: "maxTokens", value: run.tokens, label: "tokens" },
    { key: "maxEstCostUsd", value: run.estCostUsd, label: "estimated cost" },
    { key: "maxParallelAgents", value: run.parallelAgents, label: "parallel agents" },
    { key: "maxRetryAttempts", value: run.retryAttempts, label: "retry attempts" },
  ];

  const warnRatio = 0.85; // warn at 85% of budget
  for (const c of checks) {
    const cap = limit[c.key];
    if (!cap || cap <= 0) continue;
    const ratio = c.value / cap;
    if (ratio >= 1.0) {
      return { action: "stop", reason: `${c.label} ${c.value} >= limit ${cap}` };
    }
    if (ratio >= warnRatio) {
      return { action: "warn", reason: `${c.label} at ${Math.round(ratio * 100)}% of limit ${cap}` };
    }
  }
  return { action: "continue", reason: null };
}

function evaluateProjectBudget(project, daily, monthly) {
  const checks = [
    { key: "maxEstCostUsdPerDay", value: daily.costToday || 0, label: "daily cost" },
    { key: "maxEstCostUsdPerMonth", value: monthly.costToday || 0, label: "monthly cost" },
    { key: "maxToolCallsPerDay", value: daily.callsToday || 0, label: "daily tool calls" },
    { key: "maxModelCallsPerDay", value: daily.modelCallsToday || 0, label: "daily model calls" },
  ];

  for (const c of checks) {
    const cap = project[c.key];
    if (!cap || cap <= 0) continue;
    if (c.value >= cap) {
      return { action: "stop", reason: `${c.label} ${c.value} >= limit ${cap}` };
    }
  }
  return { action: "continue", reason: null };
}

function evaluateModelBudget(model) {
  const now = Date.now();
  const hour = hourKey(now);
  // Reset hourly counters if we've moved to a new hour
  if (model.hour !== hour) {
    model.callsThisHour = 0;
    model.tokensThisHour = 0;
    model.costThisHour = 0;
    model.hour = hour;
  }

  const checks = [
    { key: "maxModelCallsPerHour", value: model.callsThisHour || 0, label: "model calls/hour" },
    { key: "maxTokensPerHour", value: model.tokensThisHour || 0, label: "tokens/hour" },
    { key: "maxEstCostUsdPerHour", value: model.costThisHour || 0, label: "estimated cost/hour" },
  ];

  for (const c of checks) {
    const cap = model[c.key];
    if (!cap || cap <= 0) continue;
    if (c.value >= cap) {
      return { action: "stop", reason: `${c.label} ${c.value} >= limit ${cap}` };
    }
  }
  return { action: "continue", reason: null };
}

// --- Query helpers ---

/**
 * Check whether a proposed action would exceed any budget, without consuming.
 * @returns {object} { allowed, action, reason }
 */
function checkBudget(state, delta = {}, taskBudget = {}) {
  // Simulate by loading and evaluating without saving
  try {
    const runId = getRunId(state);
    const projectSlug = getProjectSlug(state);
    const now = Date.now();
    const day = dayKey(now);
    const month = monthKey(now);

    const s = loadState();
    const run = s.runs[runId] || newRunBudget(taskBudget);
    const limit = { ...DEFAULT_TASK_BUDGET, ...(taskBudget || {}) };

    // Projected values
    const projected = { ...run };
    for (const f of ["iterations", "toolCalls", "modelCalls", "tokens", "estCostUsd", "durationMs", "parallelAgents", "retryAttempts"]) {
      const v = Number.isFinite(delta[f]) ? delta[f] : 0;
      projected[f] = (projected[f] || 0) + v;
    }
    projected.durationMs = now - new Date(projected.startAt).getTime();

    const taskEval = evaluateTaskBudget({ ...projected, limit }, limit);
    if (taskEval.action === "stop" || taskEval.action === "hard_stop") {
      return { allowed: false, action: "stop", reason: `Task budget would be exceeded: ${taskEval.reason}` };
    }

    return { allowed: true, action: "continue", reason: null };
  } catch {
    return { allowed: true, action: "continue", reason: null };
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
      agent: s.agents[agentId] || null,
      model: s.models[modelId] || null,
      project: s.projects[projectSlug] || null,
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
    const s = loadState();
    const runId = getRunId(state);
    if (s.runs[runId]) {
      s.runs[runId] = newRunBudget();
      saveState(s);
    }
    return true;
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
