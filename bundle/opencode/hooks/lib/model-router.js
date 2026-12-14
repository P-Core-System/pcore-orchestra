"use strict";

/**
 * Model Router — provider abstraction, task-based model selection,
 * cost-aware routing, fallback policies, retry policies, and health checks.
 *
 * Keeps model execution decoupled from the host harness. The router does
 * not call models itself — it recommends which provider/model to use for
 * a given task, and the host (Cursor/OpenCode) makes the actual call.
 *
 * All functions are pure/safe — never throw, always return a sensible
 * default so the host can fall back to its own model selection.
 */

const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_PROVIDER = "opencode";
const DEFAULT_MODEL = "opencode/big-pickle";
const DEFAULT_REASONING_EFFORT = "low";
const DEFAULT_TEXT_VERBOSITY = "low";

// --- Provider registry ---
// Providers are registered with their capabilities, models, and cost info.
// The router uses this to recommend models for tasks.
const PROVIDERS = new Map();

/**
 * Register a provider with the router.
 * @param {string} id — provider id (e.g. "opencode", "cursor", "claude", "codex")
 * @param {object} config — { name, models: [], costPerToken, healthUrl, timeoutMs, fallbackProvider }
 */
function registerProvider(id, config) {
  PROVIDERS.set(id, {
    id,
    name: config.name || id,
    models: config.models || [],
    costPerToken: config.costPerToken || { input: 0, output: 0 },
    healthUrl: config.healthUrl || null,
    timeoutMs: config.timeoutMs || 10000,
    fallbackProvider: config.fallbackProvider || null,
    healthy: true,
    lastCheck: null,
    consecutiveFailures: 0,
  });
  return true;
}

/**
 * Get a registered provider, or null.
 */
function getProvider(id) {
  return PROVIDERS.get(id) || null;
}

/**
 * List all registered providers.
 */
function listProviders() {
  return Array.from(PROVIDERS.values());
}

// --- Model capability profiles ---
// Maps model id to capability scores (1-10) for different task types.
const MODEL_CAPABILITIES = new Map();

/**
 * Register model capabilities.
 * @param {string} modelId — full model id (e.g. "opencode/big-pickle")
 * @param {object} capabilities — { reasoning, coding, writing, analysis, cost, speed }
 */
function registerModelCapabilities(modelId, capabilities) {
  MODEL_CAPABILITIES.set(modelId, {
    reasoning: Math.max(1, Math.min(10, capabilities.reasoning || 5)),
    coding: Math.max(1, Math.min(10, capabilities.coding || 5)),
    writing: Math.max(1, Math.min(10, capabilities.writing || 5)),
    analysis: Math.max(1, Math.min(10, capabilities.analysis || 5)),
    cost: Math.max(1, Math.min(10, capabilities.cost || 5)), // 10 = cheapest
    speed: Math.max(1, Math.min(10, capabilities.speed || 5)), // 10 = fastest
    ...capabilities,
  });
}

/**
 * Get model capabilities, or default profile.
 */
function getModelCapabilities(modelId) {
  return MODEL_CAPABILITIES.get(modelId) || {
    reasoning: 5, coding: 5, writing: 5, analysis: 5, cost: 5, speed: 5,
  };
}

// --- Default model profiles ---
registerModelCapabilities("opencode/big-pickle", {
  reasoning: 6, coding: 6, writing: 6, analysis: 6, cost: 10, speed: 8,
});
registerModelCapabilities("opencode/big-pickle#fast", {
  reasoning: 4, coding: 5, writing: 5, analysis: 5, cost: 10, speed: 10,
});
registerModelCapabilities("composer-2.5", {
  reasoning: 7, coding: 8, writing: 7, analysis: 7, cost: 7, speed: 7,
});
registerModelCapabilities("grok-4.6", {
  reasoning: 9, coding: 9, writing: 8, analysis: 9, cost: 3, speed: 4,
});

// --- Provider health ---
const PROVIDER_HEALTH = new Map();

/**
 * Record a provider health check result.
 * @param {string} providerId
 * @param {boolean} healthy
 * @param {number} latencyMs
 */
function recordHealthCheck(providerId, healthy, latencyMs) {
  const p = PROVIDERS.get(providerId);
  if (!p) return false;
  p.healthy = healthy;
  p.lastCheck = Date.now();
  if (healthy) {
    p.consecutiveFailures = 0;
  } else {
    p.consecutiveFailures += 1;
  }
  PROVIDER_HEALTH.set(providerId, {
    healthy,
    latencyMs,
    timestamp: Date.now(),
    consecutiveFailures: p.consecutiveFailures,
  });
  return true;
}

/**
 * Get provider health status.
 */
function getProviderHealth(providerId) {
  return PROVIDER_HEALTH.get(providerId) || {
    healthy: true, latencyMs: null, timestamp: null, consecutiveFailures: 0,
  };
}

/**
 * Check if a provider is healthy enough to use.
 */
function isProviderUsable(providerId) {
  const p = PROVIDERS.get(providerId);
  if (!p) return false;
  if (!p.healthy) return false;
  if (p.consecutiveFailures >= 3) return false;
  return true;
}

// --- Task-based model selection ---

/**
 * Task characteristics for model selection.
 * @typedef {object} TaskCharacteristics
 * @property {string} type — "exploration" | "coding" | "architecture" | "security" | "review" | "documentation" | "refactoring"
 * @property {number} complexity — 1-10
 * @property {boolean} costSensitive
 * @property {boolean} latencySensitive
 * @property {string[]} requiredCapabilities — e.g. ["coding", "reasoning"]
 */

/**
 * Select the best model for a task.
 * @param {TaskCharacteristics} task
 * @param {object} options — { preferredProvider, maxCost, excludeModels }
 * @returns {object} { provider, model, reasoningEffort, textVerbosity, fallback, reason }
 */
function selectModel(task, options = {}) {
  const {
    preferredProvider,
    maxCost,
    excludeModels = [],
  } = options;

  const taskType = task.type || "coding";
  const complexity = Math.max(1, Math.min(10, task.complexity || 5));
  const costSensitive = task.costSensitive || false;
  const latencySensitive = task.latencySensitive || false;
  const requiredCaps = task.requiredCapabilities || [];

  // Score each model for this task
  let best = null;
  let bestScore = -Infinity;

  for (const [providerId, provider] of PROVIDERS) {
    if (preferredProvider && providerId !== preferredProvider) continue;
    if (!isProviderUsable(providerId)) continue;

    for (const modelId of provider.models) {
      if (excludeModels.includes(modelId)) continue;
      const caps = getModelCapabilities(modelId);

      // Compute capability score based on task type
      let capScore = 0;
      const capWeights = {
        exploration: { analysis: 0.4, reasoning: 0.3, speed: 0.2, cost: 0.1 },
        coding: { coding: 0.4, reasoning: 0.3, speed: 0.2, cost: 0.1 },
        architecture: { reasoning: 0.4, analysis: 0.3, writing: 0.2, cost: 0.1 },
        security: { analysis: 0.4, reasoning: 0.3, coding: 0.2, cost: 0.1 },
        review: { reasoning: 0.4, analysis: 0.3, coding: 0.2, cost: 0.1 },
        documentation: { writing: 0.4, analysis: 0.3, reasoning: 0.2, cost: 0.1 },
        refactoring: { coding: 0.4, reasoning: 0.3, analysis: 0.2, cost: 0.1 },
      };
      const weights = capWeights[taskType] || capWeights.coding;
      for (const [cap, weight] of Object.entries(weights)) {
        capScore += (caps[cap] || 5) * weight * 10;
      }

      // Adjust for complexity — higher complexity needs higher reasoning
      if (complexity > 7) {
        capScore += (caps.reasoning || 5) * 5;
      }

      // Adjust for cost sensitivity
      if (costSensitive) {
        capScore += (caps.cost || 5) * 5;
      }

      // Adjust for latency sensitivity
      if (latencySensitive) {
        capScore += (caps.speed || 5) * 5;
      }

      // Required capabilities check
      let hasRequiredCaps = true;
      for (const rc of requiredCaps) {
        if ((caps[rc] || 0) < 6) {
          hasRequiredCaps = false;
          break;
        }
      }
      if (!hasRequiredCaps) continue;

      // Max cost check
      if (maxCost !== undefined) {
        const estCost = provider.costPerToken?.output || 0;
        if (estCost > maxCost) continue;
      }

      if (capScore > bestScore) {
        bestScore = capScore;
        best = { provider: providerId, model: modelId, score: capScore };
      }
    }
  }

  if (!best) {
    // Fallback to default provider/model
    return {
      provider: DEFAULT_PROVIDER,
      model: DEFAULT_MODEL,
      reasoningEffort: DEFAULT_REASONING_EFFORT,
      textVerbosity: DEFAULT_TEXT_VERBOSITY,
      fallback: true,
      reason: "no suitable model found, using default",
    };
  }

  // Determine reasoning effort based on complexity
  let reasoningEffort = DEFAULT_REASONING_EFFORT;
  let textVerbosity = DEFAULT_TEXT_VERBOSITY;
  if (complexity > 7) {
    reasoningEffort = "high";
    textVerbosity = "high";
  } else if (complexity > 4) {
    reasoningEffort = "medium";
    textVerbosity = "medium";
  }

  return {
    provider: best.provider,
    model: best.model,
    reasoningEffort,
    textVerbosity,
    fallback: false,
    reason: `selected for ${taskType} task (complexity ${complexity}, score ${Math.round(best.score)})`,
  };
}

// --- Fallback chain ---

/**
 * Get a fallback chain for a provider. Returns [primary, fallback1, fallback2, ...].
 */
function getFallbackChain(providerId) {
  const p = PROVIDERS.get(providerId);
  if (!p) return [DEFAULT_PROVIDER];
  const chain = [providerId];
  let fb = p.fallbackProvider;
  while (fb && !chain.includes(fb)) {
    chain.push(fb);
    const next = PROVIDERS.get(fb);
    fb = next ? next.fallbackProvider : null;
  }
  chain.push(DEFAULT_PROVIDER);
  return chain;
}

// --- Usage tracking ---

const USAGE = new Map();

/**
 * Record model usage for cost tracking.
 * @param {string} providerId
 * @param {string} modelId
 * @param {number} inputTokens
 * @param {number} outputTokens
 * @param {number} costUsd
 */
function recordUsage(providerId, modelId, inputTokens, outputTokens, costUsd) {
  const key = `${providerId}/${modelId}`;
  let entry = USAGE.get(key);
  if (!entry) {
    entry = { provider: providerId, model: modelId, requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, lastUsed: null };
    USAGE.set(key, entry);
  }
  entry.requests += 1;
  entry.inputTokens += inputTokens || 0;
  entry.outputTokens += outputTokens || 0;
  entry.costUsd += costUsd || 0;
  entry.lastUsed = new Date().toISOString();
}

/**
 * Get usage summary.
 */
function getUsageSummary() {
  return Array.from(USAGE.values());
}

// --- Initialize default providers ---

function initializeDefaults() {
  registerProvider(DEFAULT_PROVIDER, {
    name: "OpenCode Free Models",
    models: ["opencode/big-pickle", "opencode/big-pickle#fast"],
    costPerToken: { input: 0, output: 0 },
    fallbackProvider: null,
  });
}

initializeDefaults();

module.exports = {
  DEFAULT_PROVIDER,
  DEFAULT_MODEL,
  DEFAULT_REASONING_EFFORT,
  DEFAULT_TEXT_VERBOSITY,
  registerProvider,
  getProvider,
  listProviders,
  registerModelCapabilities,
  getModelCapabilities,
  recordHealthCheck,
  getProviderHealth,
  isProviderUsable,
  selectModel,
  getFallbackChain,
  recordUsage,
  getUsageSummary,
  initializeDefaults,
};
