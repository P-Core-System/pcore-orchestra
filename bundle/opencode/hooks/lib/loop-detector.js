"use strict";

/**
 * Loop-detection governance for the orchestra SDLC pipeline.
 *
 * Tracks delegation chains, tool-call history, agent ping-pong patterns, and
 * progress markers to detect:
 *   - Circular delegation (DFS back-edge in delegation graph) blocks
 *   - Delegation depth cap (LOOP_DELEGATION_MAX_DEPTH) blocks
 *   - Repeated identical tool calls (>= LOOP_REPEATED_TOOL_CALLS within a
 *     rolling window) blocks
 *   - Agent ping-pong (same pair alternating >= LOOP_PINGPONG_MAX_ALTERNATIONS)
 *   - No progress (iterations without state change) blocks
 *   - Cancellation flag (set via cancelLoop) blocks all new delegations
 *
 * State is maintained both in-module (within a single hook process, shared
 * with spawn-adapter.js via the same module instance) and persisted on the
 * orchestra state object (state.loopState) so it survives across hook
 * invocations.
 *
 * All functions are fail-safe: never throw, always return a sensible default.
 */

// --- Defaults ---
const LOOP_DELEGATION_MAX_DEPTH = 5;
const LOOP_REPEATED_TOOL_CALLS = 3;
const LOOP_TOOL_WINDOW_MS = 300000; // 5-minute rolling window
const LOOP_PINGPONG_MAX_ALTERNATIONS = 4; // A->B->A->B->A (4 transitions) blocks
const LOOP_NO_PROGRESS_MAX_ITERATIONS = 6; // 6 iterations without change blocks

// --- In-module state (within a single hook process) ---
let delegationChain = [];
let toolCallHistory = [];
let cancelled = false;
let lastProgressMarker = null; // { at, filesChanged, decisions, phase }

/** Track a delegation edge from one agent to another. */
function trackDelegation(fromAgent, toAgent) {
  if (!fromAgent || !toAgent) return;
  delegationChain.push({ from: fromAgent, to: toAgent, at: Date.now() });
}

/**
 * Detect a cycle in a delegation chain using DFS.
 * @returns {{blocked:boolean, reason:string, chain:Array}|null}
 */
function detectCircularDelegation(chain) {
  const c = Array.isArray(chain) ? chain : delegationChain;
  if (c.length === 0) return null;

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

/**
 * Detect ping-pong: the same ordered pair (A→B) alternating back and forth
 * more than LOOP_PINGPONG_MAX_ALTERNATIONS times within the chain.
 * E.g. A→B→A→B→A→B→A is 6 transitions between A and B → blocked.
 * @returns {{blocked:boolean, reason:string, pair:string, transitions:number}|null}
 */
function detectPingPong(chain) {
  const c = Array.isArray(chain) ? chain : delegationChain;
  if (c.length < 4) return null; // need at least A→B→A→B

  // Count transitions per unordered pair {A,B}
  const pairTransitions = {};
  for (let i = 1; i < c.length; i++) {
    const prev = c[i - 1];
    const curr = c[i];
    if (!prev.to || !curr.from) continue;
    // A ping-pong is when prev.to === curr.from (the chain continues)
    // and the pair alternates: A→B then B→A
    if (prev.to !== curr.from) continue; // not a continuous chain
    const a = prev.from;
    const b = prev.to;
    const key = a < b ? `${a}~${b}` : `${b}~${a}`;
    if (!pairTransitions[key]) pairTransitions[key] = 0;
    pairTransitions[key]++;
  }

  for (const [key, count] of Object.entries(pairTransitions)) {
    if (count >= LOOP_PINGPONG_MAX_ALTERNATIONS) {
      return {
        blocked: true,
        reason: "agent-pingpong",
        pair: key,
        transitions: count,
      };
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
 * Record a progress marker. Call this when a phase makes observable progress
 * (files changed, decisions recorded, phase advanced). Resets the no-progress
 * counter.
 * @param {object} marker { filesChanged?, decisions?, phase?, at? }
 */
function recordProgress(marker = {}) {
  lastProgressMarker = {
    at: marker.at || Date.now(),
    filesChanged: Array.isArray(marker.filesChanged) ? marker.filesChanged.length : 0,
    decisions: Array.isArray(marker.decisions) ? marker.decisions.length : 0,
    phase: marker.phase || null,
  };
}

/**
 * Detect no-progress: the number of iterations since the last progress marker
 * exceeds LOOP_NO_PROGRESS_MAX_ITERATIONS. Callers should pass the current
 * iteration count.
 * @param {number} currentIteration - the orchestration's current iteration
 * @param {number} iterationAtLastProgress - iteration when progress was last recorded
 * @returns {{blocked:boolean, reason:string, iterationsWithoutProgress:number}|null}
 */
function detectNoProgress(currentIteration, iterationAtLastProgress) {
  const it = Number.isFinite(currentIteration) ? currentIteration : 0;
  const lastIt = Number.isFinite(iterationAtLastProgress) ? iterationAtLastProgress : 0;
  const withoutProgress = it - lastIt;
  if (withoutProgress >= LOOP_NO_PROGRESS_MAX_ITERATIONS) {
    return {
      blocked: true,
      reason: "no-progress",
      iterationsWithoutProgress: withoutProgress,
    };
  }
  return null;
}

/** Cancel the loop — all future delegations are blocked until reset. */
function cancelLoop(reason = "cancelled") {
  cancelled = true;
  return { cancelled: true, reason };
}

/** Check whether the loop is currently cancelled. */
function isCancelled() {
  return cancelled;
}

/** Un-cancel the loop (e.g. after human intervention). */
function uncancel() {
  cancelled = false;
  return { cancelled: false };
}

/**
 * Check whether the loop is currently blocked.
 * @param {object} state - orchestra state (reads state.loopState)
 * @param {object} [progress] { currentIteration, iterationAtLastProgress }
 * @returns {{blocked:boolean, reason?:string, depth?:number, pair?:string, transitions?:number, iterationsWithoutProgress?:number}}
 */
function isLoopBlocked(state, progress = {}) {
  const ls = (state && state.loopState) || {};

  if (ls.blocked) {
    return { blocked: true, reason: ls.reason || "loop-blocked" };
  }

  if (cancelled) {
    return { blocked: true, reason: "cancelled" };
  }

  // In-module delegation cycle check.
  const circular = detectCircularDelegation();
  if (circular) return { blocked: true, reason: circular.reason };

  // In-module repeated tool call check.
  const repeated = detectRepeatedToolCalls();
  if (repeated) return { blocked: true, reason: repeated.reason };

  // Ping-pong detection.
  const pingpong = detectPingPong();
  if (pingpong) return { blocked: true, reason: pingpong.reason, pair: pingpong.pair, transitions: pingpong.transitions };

  // Delegation depth cap.
  if (delegationChain.length >= LOOP_DELEGATION_MAX_DEPTH) {
    return {
      blocked: true,
      reason: "delegation-depth",
      depth: delegationChain.length,
    };
  }

  // No-progress check.
  const np = detectNoProgress(progress.currentIteration, progress.iterationAtLastProgress);
  if (np) return { blocked: true, reason: np.reason, iterationsWithoutProgress: np.iterationsWithoutProgress };

  return { blocked: false };
}

/** Reset in-module loop state (delegation chain + tool call history + progress + cancellation). */
function resetLoopState() {
  delegationChain = [];
  toolCallHistory = [];
  lastProgressMarker = null;
  cancelled = false;
}

/** Load persisted loop state from the orchestra state object into in-module state. */
function loadLoopState(state) {
  const ls = (state && state.loopState) || {};
  delegationChain = Array.isArray(ls.delegationChain) ? ls.delegationChain : [];
  toolCallHistory = Array.isArray(ls.toolCallHistory) ? ls.toolCallHistory : [];
  cancelled = Boolean(ls.cancelled);
  lastProgressMarker = ls.lastProgressMarker || null;
}

/** Persist in-module loop state onto the orchestra state object. */
function saveLoopState(state) {
  if (!state) return;
  state.loopState = {
    delegationChain,
    toolCallHistory,
    cancelled,
    lastProgressMarker,
    ...isLoopBlocked(state),
    updatedAt: Date.now(),
  };
}

module.exports = {
  LOOP_DELEGATION_MAX_DEPTH,
  LOOP_REPEATED_TOOL_CALLS,
  LOOP_TOOL_WINDOW_MS,
  LOOP_PINGPONG_MAX_ALTERNATIONS,
  LOOP_NO_PROGRESS_MAX_ITERATIONS,
  trackDelegation,
  detectCircularDelegation,
  detectPingPong,
  trackToolCall,
  detectRepeatedToolCalls,
  recordProgress,
  detectNoProgress,
  cancelLoop,
  isCancelled,
  uncancel,
  isLoopBlocked,
  resetLoopState,
  loadLoopState,
  saveLoopState,
};
