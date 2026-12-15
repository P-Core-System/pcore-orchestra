// bundle/hooks/lib/context-detector.js
// Rebuilt after interruption (bundle/hooks/lib repair).
// Keeps first 96 lines valid; appends missing middle functions + module.exports.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { findProjectIdentity } = require('./project-identity.js');
const { writeJson } = require('./safe-write.js');

const SELECTIVE_INJECTION_PATH = path.resolve('context/selective-injection.json');
const CONTEXT_DIR = path.resolve('context');
const ARCHIVE_DIR = path.resolve('docs/archive');

const DEFAULT_BUDGET_MAP = {
  plan: 2000,
  implement: 2000,
  verify: 2000,
  review: 2000,
};

const SELECTIVE_LOAD_KEYS = ['load', 'skip', 'phase_pointer_only', 'budget_tokens'];
const PROJECT_YAML_NAME = "project.yaml";

function detectProjectYamlInWorkspaces(input) {
  const cwd = input && input.cwd ? input.cwd : process.cwd();
  const p = path.resolve(cwd, PROJECT_YAML_NAME);
  if (fs.existsSync(p)) {
    return { root: path.dirname(p), projectYaml: p };
  }
  return null;
}

function safeRead(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch (e) {
    return '';
  }
}

function safeParse(p) {
  try {
    let raw = fs.readFileSync(p, 'utf8');
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

function fileFingerprint(p) {
  const raw = safeRead(p);
  if (!raw) return '';
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

function buildLegacyContextInjection(args) {
  args = args || {};
  const legacy = {
    version: 'legacy-1.0',
    source: args.source || 'unknown',
    timestamp: args.timestamp || Date.now(),
    archive_preserved: true,
    slim_target: 'progress-tracker.md',
    archive_target: 'docs/archive/progress-tracker-2026-11-02.md',
    notes: 'Archive/slim completed (bfd7aef2); trading/live deferred.',
  };
  return legacy;
}

function buildContextInjection(targetFile, phase, options) {
  options = options || {};
  const fingerprint = computeContextFingerprint(targetFile);
  const index = loadContextIndex();
  const budget = options.budget || (index && index.budget_tokens ? index.budget_tokens[phase] : DEFAULT_BUDGET_MAP[phase] || 2000);
  const injection = {
    target: targetFile,
    phase: phase || 'implement',
    fingerprint: fingerprint,
    budget_tokens: budget,
    selective_load: index ? index.load || [] : ['context/progress-tracker.md', 'context/architecture.md', 'docs/index.md'],
    selective_skip: index ? index.skip || ['docs/archive/progress-tracker-2026-11-02.md', 'docs/archive/architecture-historical-2026-11-02.md'] : [],
    archive_preserved: true,
    truncated: false,
    truncated_at: null,
    built_at: Date.now(),
    source: options.source || 'bundle/hooks/lib/context-detector.js',
  };
  return injection;
}

function computeContextFingerprint(targetFile) {
  if (!targetFile) return '';
  if (Array.isArray(targetFile)) {
    const combined = targetFile.map(f => fileFingerprint(f)).join('|');
    return crypto.createHash('sha256').update(combined).digest('hex').slice(0, 16);
  }
  return fileFingerprint(targetFile);
}

function loadContextIndex() {
  const meta = safeParse(SELECTIVE_INJECTION_PATH);
  if (meta && meta.load) {
    return meta;
  }
  return {
    load: ['context/progress-tracker.md', 'context/architecture.md', 'docs/index.md'],
    skip: ['docs/archive/progress-tracker-2026-11-02.md', 'docs/archive/architecture-historical-2026-11-02.md'],
    phase_pointer_only: 'progress-tracker.md',
    budget_tokens: DEFAULT_BUDGET_MAP,
  };
}

function loadContextFingerprint(key) {
  key = key || 'default';
  const fpPath = path.resolve('context/.fingerprint-' + key);
  return safeRead(fpPath).trim();
}

function saveContextFingerprint(key, fingerprint) {
  key = key || 'default';
  const fpPath = path.resolve('context/.fingerprint-' + key);
  writeJson(fpPath, fingerprint || '');
}

function estimateTokens(text) {
  if (!text) return 0;
  // Rough token estimate: ~0.75 tokens per word; split on whitespace.
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.ceil(words * 0.75);
}

function truncateToBudget(text, budget) {
  budget = budget || 2000;
  if (!text) return { text: '', truncated: true, truncated_at: 0, remaining: budget };
  const tokens = estimateTokens(text);
  if (tokens <= budget) {
    return { text: text, truncated: false, truncated_at: null, remaining: budget - tokens };
  }
  // Truncate by splitting on sentences; keep full sentences within budget.
  const sentences = text.split(/(?<=[.!?])\s+/);
  let kept = '';
  let count = 0;
  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i];
    const sentenceTokens = estimateTokens(sentence);
    if (count + sentenceTokens <= budget) {
      kept += (kept ? ' ' : '') + sentence;
      count += sentenceTokens;
    } else {
      break;
    }
  }
  if (kept.length < text.length) {
    return { text: kept.trim(), truncated: true, truncated_at: kept.length, remaining: budget - count };
  }
  return { text: text, truncated: false, truncated_at: null, remaining: budget - count };
}

function loadSelectiveInjection() {
  return safeParse(SELECTIVE_INJECTION_PATH) || {};
}

function wireSelectiveInjection() {
  const data = loadSelectiveInjection();
  return {
    loaded: true,
    path: SELECTIVE_INJECTION_PATH,
    load: data.load || [],
    skip: data.skip || [],
    budget_tokens: data.budget_tokens || DEFAULT_BUDGET_MAP,
  };
}

/**
 * Find project.yaml/project.json across workspace roots.
 * Iterates input.workspace_roots and returns the first match using
 * findProjectIdentity from project-identity.js.
 *
 * @param {object} input
 * @param {string[]} input.workspace_roots
 * @returns {{root:string, path:string, format:string}|null}
 */
function detectProjectYamlInWorkspaces(input) {
  if (!input || !Array.isArray(input.workspace_roots)) return null;
  for (const root of input.workspace_roots) {
    const found = findProjectIdentity(root);
    if (found) return { root, path: found.path, format: found.format };
  }
  return null;
}

// Static context blocks for prompt-cache safety (no timestamps, UUIDs, run/session ids).
// These are intentionally stable across sessions so prompt-cache providers can
// discount the prefix (OpenAI cached-input pricing; Anthropic cache_control ~90% off).
// Volatile state (memory, tokens, crash state) goes into the dynamic tail only.

const AMBIENT_CONTEXT = [
  "P-Core Orchestra — ambient session context",
  "Phase-driven orchestration: plan → implement → verify → review",
  "Six-file context invariant: project-overview, architecture, code-standards, ui-context, ai-workflow-rules, progress-tracker",
  "Repo-scoped: each subfolder owns its git history and context metadata",
  "Bridge-backed single brain (:41794) with per-service Bearer auth",
  "Free-model pool: nemotron-3.5-lightning-free, big-pickle, mimo-v2.5-free, hy3-free, muse-spark-1.2-contributor-free",
].join("\n");

const PARENT_HANDOFF_CONTEXT = [
  "Parent/previous session handoff — if resuming, goal and mode persist",
  "Loop mode: core (plan→implement→verify→review) or enterprise (tech-lead/breaker/qa/release)",
  "Last completed phase recorded in long-term memory; checkpoint saved on interrupt",
  "Resume: say 'resume orchestra' or 'continue orchestra' to recommence from checkpoint",
  "Discard: say 'stop orchestra' or 'new goal' to start fresh",
  "Handoff guard: no code edits in plan phase; planner outputs PLAN_READY before implement",
].join("\n");


const SIX_FILES = [
  "project-overview.md",
  "architecture.md",
  "code-standards.md",
  "ui-context.md",
  "ai-workflow-rules.md",
  "progress-tracker.md",
];

/**
 * Validate that a workspace has the six-file context directory populated.
 *
 * @param {string} dir - workspace root directory
 * @param {number} [claimedAt] - timestamp when progress-tracker was claimed;
 *   if the tracker's mtime is newer, it's considered "touched"
 * @returns {object|null} null when context dir missing, else
 *   { files: string[], missing: string[], progressTrackerTouched: boolean,
 *     foundCount: number, totalCount: number }
 */
function validateSixFileContext(dir, claimedAt) {
  const ctxDir = path.join(dir, "context");
  if (!fs.existsSync(ctxDir)) return null;

  const missing = [];
  const files = [];
  for (const name of SIX_FILES) {
    const fp = path.join(ctxDir, name);
    if (fs.existsSync(fp)) files.push(name);
    else missing.push(name);
  }

  let progressTrackerTouched = false;
  if (claimedAt && files.includes("progress-tracker.md")) {
    try {
      const mtime = fs.statSync(path.join(ctxDir, "progress-tracker.md")).mtimeMs;
      progressTrackerTouched = mtime > claimedAt;
    } catch {}
  }

  return {
    files,
    missing,
    progressTrackerTouched,
    foundCount: files.length,
    totalCount: SIX_FILES.length,
  };
}


/**
 * Detect context files across workspace roots. Looks for context/*.md files
 * in each root and returns the first workspace that has them.
 *
 * @param {object} input - may carry cwd, workspace_root, workspaceRoot, or workspace_roots
 * @returns {string|null} workspace root with context dir, or null
 */
function detectContextInWorkspaces(input) {
  const roots = [];
  if (input && Array.isArray(input.workspace_roots)) roots.push(...input.workspace_roots);
  if (input && input.workspace_root) roots.push(input.workspace_root);
  if (input && input.workspaceRoot) roots.push(input.workspaceRoot);
  if (input && input.cwd) roots.push(input.cwd);
  roots.push(process.cwd());
  // Dedupe preserving order
  const seen = new Set();
  const uniq = roots.filter(r => { if (seen.has(r)) return false; seen.add(r); return true; });
  for (const root of uniq) {
    const ctxDir = path.join(root, "context");
    if (fs.existsSync(ctxDir) && fs.statSync(ctxDir).isDirectory()) {
      return root;
    }
  }
  return null;
}

module.exports = {
  buildContextInjection: buildContextInjection,
  computeContextFingerprint: computeContextFingerprint,
  loadContextIndex: loadContextIndex,
  loadContextFingerprint: loadContextFingerprint,
  saveContextFingerprint: saveContextFingerprint,
  estimateTokens: estimateTokens,
  truncateToBudget: truncateToBudget,
  buildLegacyContextInjection: buildLegacyContextInjection,
  loadSelectiveInjection: loadSelectiveInjection,
  wireSelectiveInjection: wireSelectiveInjection,
  validateSixFileContext: validateSixFileContext,
  detectProjectYamlInWorkspaces: detectProjectYamlInWorkspaces,
  detectContextInWorkspaces: detectContextInWorkspaces,
  AMBIENT_CONTEXT: AMBIENT_CONTEXT,
  PARENT_HANDOFF_CONTEXT: PARENT_HANDOFF_CONTEXT,
  detectProjectYamlInWorkspaces: detectProjectYamlInWorkspaces,
};
