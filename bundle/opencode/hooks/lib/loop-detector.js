"use strict";

/**
 * Loop-detection governance for the orchestra SDLC pipeline.
 *
 * Tracks delegation chains and tool-call history to detect:
 *   - Circular delegation (chain depth >= LOOP_DELEGATION_MAX_DEPTH blocks)
 *   - Repeated identical tool calls (>= LOOP_REPEATED_TOOL_CALLS within a
 *     rolling window blocks)
 *
 * State is maintained both in-module (within a single hook process, shared
 * with spawn-adapter.js via the same module instance) and persisted on the
 * orchestra state object (state.loopState) so it survives across hook
 * invocations.
 */

// --- Defaults ---
const LOOP_DELEGATION_MAX_DEPTH = 5;
const LOOP_REPEATED_TOOL_CALLS = 3;
const LOOP_TOOL_WINDOW_MS = 300000; // 5-minute rolling window

// --- In-module state (within a single hook process) ---
let delegationChain = [];
let toolCallHistory = [];

/** Track a delegation edge from one agent to another. */
function trackDelegation(fromAgent, toAgent) {
  if (!fromAgent || !toAgent) return;
  delegationChain.push({ from: fromAgent, to: toAgent, at: Date.now() });
}

/**
 * Detect a cycle in a delegation chain.
 * @returns {{blocked:boolean, reason:string, chain:Array}|null}
 */
function detectCircularDelegation(chain) {
  const c = Array.isArray(chain) ? chain : delegationChain;
  if (c.length === 0) return null;

  // Build adjacency list from edges.
  const adj = {};
  const nodes = new Set();
  for (const edge of c) {
    if (!edge.from || !edge.to) continue;
    if (!adj[edge.from]) adj[edge.from] = [];
    adj[edge.from].push(edge.to);
    nodes.add(edge.from);
    nodes.add(edge.to);
  }

  const visited = new Set();
  const recStack = new Set();

  function dfs(node) {
    if (recStack.has(node)) return true; // back edge → cycle
    if (visited.has(node)) return false;
    visited.add(node);
    recStack.add(node);
    const neighbors = adj[node] || [];
    for (const nb of neighbors) {
      if (dfs(nb)) return true;
    }
    recStack.delete(node);
    return false;
  }

  for (const node of nodes) {
    if (dfs(node)) {
      return { blocked: true, reason: "circular-delegation", chain: c };
    }
  }
  return null;
}

/** Track a tool call with its arguments. */
function trackToolCall(tool, args) {
  if (!tool) return;
  toolCallHistory.push({ tool, args: args || null, at: Date.now() });
}

/**
 * Detect repeated identical tool calls within a rolling window.
 * @returns {{blocked:boolean, reason:string, count:number, key:string}|null}
 */
function detectRepeatedToolCalls(history) {
  const h = Array.isArray(history) ? history : toolCallHistory;
  if (h.length === 0) return null;

  const now = Date.now();
  const cutoff = now - LOOP_TOOL_WINDOW_MS;
  const recent = h.filter((c) => c.at >= cutoff);

  const counts = {};
  for (const call of recent) {
    const key = JSON.stringify({ tool: call.tool, args: call.args });
    counts[key] = (counts[key] || 0) + 1;
  }

  for (const [key, count] of Object.entries(counts)) {
    if (count >= LOOP_REPEATED_TOOL_CALLS) {
      return { blocked: true, reason: "repeated-tool-calls", count, key };
    }
  }
  return null;
}

/**
 * Check whether the loop is currently blocked.
 * @param {object} state - orchestra state (reads state.loopState)
 * @returns {{blocked:boolean, reason?:string, depth?:number}}
 */
function isLoopBlocked(state) {
  const ls = (state && state.loopState) || {};

  if (ls.blocked) {
    return { blocked: true, reason: ls.reason || "loop-blocked" };
  }

  // In-module delegation cycle check.
  const circular = detectCircularDelegation();
  if (circular) return { blocked: true, reason: circular.reason };

  // In-module repeated tool call check.
  const repeated = detectRepeatedToolCalls();
  if (repeated) return { blocked: true, reason: repeated.reason };

  // Delegation depth cap.
  if (delegationChain.length >= LOOP_DELEGATION_MAX_DEPTH) {
    return {
      blocked: true,
      reason: "delegation-depth",
      depth: delegationChain.length,
    };
  }

  return { blocked: false };
}

/** Reset in-module loop state (delegation chain + tool call history). */
function resetLoopState() {
  delegationChain = [];
  toolCallHistory = [];
}

/** Load persisted loop state from the orchestra state object into in-module state. */
function loadLoopState(state) {
  const ls = (state && state.loopState) || {};
  delegationChain = Array.isArray(ls.delegationChain) ? ls.delegationChain : [];
  toolCallHistory = Array.isArray(ls.toolCallHistory) ? ls.toolCallHistory : [];
}

/** Persist in-module loop state onto the orchestra state object. */
function saveLoopState(state) {
  if (!state) return;
  state.loopState = {
    delegationChain,
    toolCallHistory,
    ...isLoopBlocked(state),
    updatedAt: Date.now(),
  };
}

module.exports = {
  LOOP_DELEGATION_MAX_DEPTH,
  LOOP_REPEATED_TOOL_CALLS,
  LOOP_TOOL_WINDOW_MS,
  trackDelegation,
  detectCircularDelegation,
  trackToolCall,
  detectRepeatedToolCalls,
  isLoopBlocked,
  resetLoopState,
  loadLoopState,
  saveLoopState,
};
