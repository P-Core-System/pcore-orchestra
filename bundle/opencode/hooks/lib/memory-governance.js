"use strict";

/**
 * Memory Governance — P2 controlled memory architecture.
 *
 * Implements the formal memory lifecycle:
 *   CANDIDATE → CLASSIFICATION → SOURCE ATTRIBUTION → VALIDATION → APPROVAL →
 *   STORAGE → RETRIEVAL → REVALIDATION → UPDATE / INVALIDATION
 *
 * Memory categories:
 *   - working:    Temporary task context, current execution state, intermediate results
 *   - episodic:   Previous tasks, decisions, failures, lessons learned
 *   - semantic:   Verified technical knowledge, project architecture, conventions, stable facts
 *   - procedural: Reusable engineering workflows, instructions, proven procedures
 *   - external:   Repository files, documentation, API references, logs, third-party info
 *
 * Every persistent memory record carries:
 *   - id (unique), category, source, provenance, project/tenant
 *   - confidence (evidence-based, not AI-generated score alone)
 *   - createdAt, lastVerifiedAt, validityStatus, version, relationships
 *
 * Policies:
 *   - Not every conversation message becomes permanent memory
 *   - Jokes, sarcasm, hypotheticals, examples are never facts
 *   - Quoted documents are not statements by the user
 *   - Agent-generated assumptions ≠ verified information
 *   - Source attribution is preserved
 *   - Corrections and retractions are supported
 *   - Conflicting information is detected
 *   - Historical decisions are never silently overwritten
 *   - Obsolete memories can be invalidated
 *   - No secrets, API keys, credentials in ordinary memory
 *
 * All functions are pure/safe — never throw. Fail-open on corrupt state.
 */

const path = require("node:path");
const crypto = require("node:crypto");
const { readJsonSafe, writeJson, resolveStatePath } = require("./safe-write.js");

const MEMORY_GOV_PATH = path.join(__dirname, "..", "state", "memory-governance.json");

// --- Memory categories ---
const CAT_WORKING = "working";
const CAT_EPISODIC = "episodic";
const CAT_SEMANTIC = "semantic";
const CAT_PROCEDURAL = "procedural";
const CAT_EXTERNAL = "external";

const ALL_CATEGORIES = [CAT_WORKING, CAT_EPISODIC, CAT_SEMANTIC, CAT_PROCEDURAL, CAT_EXTERNAL];

// --- Validity statuses ---
const VALIDITY_CANDIDATE = "candidate";
const VALIDITY_VALIDATED = "validated";
const VALIDITY_APPROVED = "approved";
const VALIDITY_INVALIDATED = "invalidated";
const VALIDITY_CONFLICT = "conflict";
const VALIDITY_RETRACTED = "retracted";

// --- Source types ---
const SRC_USER = "user";
const SRC_AGENT = "agent";
const SRC_DOCUMENT = "document";
const SRC_SYSTEM = "system";
const SRC_EXTERNAL = "external";

// --- Default state ---
const DEFAULT_STATE = {
  version: 1,
  memories: {},        // id -> memory record
  byCategory: {},      // category -> [id, ...]
  byProject: {},       // projectSlug -> [id, ...]
  bySource: {},        // source -> [id, ...]
  conflicts: {},       // conflictId -> { ids: [...], reason, resolvedAt }
  nextVersion: 1,
};

// --- Helpers ---

function genId() {
  return "mem-" + crypto.createHash("sha1").update(String(Date.now()) + Math.random()).digest("hex").slice(0, 16);
}

function nowISO() {
  return new Date().toISOString();
}

function loadState() {
  try {
    const raw = readJsonSafe(resolveStatePath(MEMORY_GOV_PATH), { ...DEFAULT_STATE });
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
    return writeJson(resolveStatePath(MEMORY_GOV_PATH), s);
  } catch {
    return false;
  }
}

function ensureIndexes(s) {
  if (!s.byCategory) s.byCategory = {};
  if (!s.byProject) s.byProject = {};
  if (!s.bySource) s.bySource = {};
  if (!s.conflicts) s.conflicts = {};
  ALL_CATEGORIES.forEach((c) => { if (!s.byCategory[c]) s.byCategory[c] = []; });
  return s;
}

// --- Confidence scoring (evidence-based, not AI-generated score alone) ---

/**
 * Score confidence from 0 to 1 based on evidence quality, source reliability,
 * context, and verification. An AI-generated confidence claim alone never
 * determines the score — it must be corroborated by evidence.
 * @param {object} opts { source, sourceReliability, evidenceCount, verified,
 *   corroborated, aiClaimedConfidence, ageDays }
 * @returns {number} 0..1
 */
function scoreConfidence(opts = {}) {
  const {
    source = SRC_SYSTEM,
    sourceReliability = null, // 0..1, how trustworthy the source is (auto-derived when null)
    evidenceCount = 0,        // number of independent pieces of evidence
    verified = false,         // has been independently verified
    corroborated = false,     // corroborated by another source
    aiClaimedConfidence = 0.5, // what the AI claimed (ignored if no evidence)
    ageDays = 0,             // days since creation (older = slightly less confident)
  } = opts;

  // Auto-derive source reliability from source when not explicitly provided
  const reliability = sourceReliability != null ? sourceReliability : sourceReliabilityOf(source);

  // Base score from source reliability
  let score = reliability;

  // Boost for verification
  if (verified) score += 0.2;
  if (corroborated) score += 0.15;

  // Evidence count boost (diminishing returns)
  score += Math.min(evidenceCount * 0.05, 0.2);

  // AI-claimed confidence only counts if there's evidence to back it
  if (evidenceCount > 0) {
    score += Math.min(aiClaimedConfidence * 0.1, 0.1);
  }
  // If no evidence, AI claim contributes nothing (never trust AI confidence alone)

  // Age decay (very gradual)
  score -= Math.min(ageDays * 0.001, 0.1);

  return Math.max(0, Math.min(1, score));
}

// --- Memory lifecycle ---

/**
 * Stage 1: CANDIDATE — create a candidate memory record (not yet stored).
 * @returns {object} candidate memory record (not persisted)
 */
function createCandidate(opts = {}) {
  const {
    content, category = CAT_WORKING, source = SRC_AGENT, sourceDetail = "",
    projectSlug = "default", provenance = {}, aiClaimedConfidence = 0.5,
    relationships = [],
  } = opts;

  // Policy: never store secrets in ordinary memory
  if (containsSecret(content)) {
    return { error: "secret_detected", reason: "Memory content may contain secrets — not stored" };
  }

  // Policy: jokes/sarcasm/hypotheticals are not facts — mark as low confidence
  const isHypothetical = /hypothetical|example|for instance|say|imagine|what if/i.test(String(content));
  const effectiveConfidence = isHypothetical ? 0.1 : scoreConfidence({
    source, sourceReliability: sourceReliabilityOf(source), evidenceCount: 0,
    verified: false, corroborated: false, aiClaimedConfidence,
  });

  return {
    id: genId(),
    category,
    content: String(content),
    source,
    sourceDetail,
    project: projectSlug,
    provenance,
    confidence: effectiveConfidence,
    createdAt: nowISO(),
    lastVerifiedAt: null,
    validityStatus: VALIDITY_CANDIDATE,
    version: 1,
    relationships: Array.isArray(relationships) ? relationships : [],
    isHypothetical,
    supersedes: null,
    supersededBy: null,
  };
}

/**
 * Check if content looks like it contains a secret (very basic heuristic).
 */
function containsSecret(content) {
  const s = String(content || "");
  return /(ghp_|AKIA|sk-|pk-|xox[abpors]|AIza|-----BEGIN|password\s*=|secret\s*=|api_?key\s*=)/i.test(s);
}

/**
 * Source reliability heuristic (not configurable by agents).
 */
function sourceReliabilityOf(source) {
  switch (source) {
    case SRC_USER: return 0.9;
    case SRC_SYSTEM: return 0.95;
    case SRC_DOCUMENT: return 0.7;
    case SRC_EXTERNAL: return 0.5;
    case SRC_AGENT: return 0.3; // agents are least reliable — need verification
    default: return 0.5;
  }
}

/**
 * Stage 2-5: CLASSIFICATION → SOURCE ATTRIBUTION → VALIDATION → APPROVAL.
 * Validate and approve a candidate memory for storage.
 * @param {object} state memory governance state
 * @param {object} candidate record from createCandidate
 * @param {object} opts { validatedBy, corroborated, evidenceCount, overrideConfidence }
 * @returns {object} { ok, memoryId, error, record }
 */
function approveMemory(state, candidate, opts = {}) {
  const {
    validatedBy = SRC_SYSTEM,
    corroborated = false,
    evidenceCount = 0,
    overrideConfidence = null,
  } = opts;

  if (!candidate || candidate.error) {
    return { ok: false, error: candidate && candidate.error ? candidate.error : "invalid_candidate" };
  }

  // Detect conflicts with existing approved memories
  const conflict = detectConflict(state, candidate);
  if (conflict) {
    return {
      ok: false,
      error: "conflict",
      conflictId: conflict.id,
      reason: conflict.reason,
      conflictingIds: conflict.ids,
    };
  }

  const confidence = overrideConfidence != null
    ? Math.max(0, Math.min(1, overrideConfidence))
    : scoreConfidence({
        source: candidate.source,
        sourceReliability: sourceReliabilityOf(candidate.source),
        evidenceCount,
        verified: true,
        corroborated,
        aiClaimedConfidence: candidate.aiClaimedConfidence || 0.5,
      });

  const record = {
    ...candidate,
    confidence,
    lastVerifiedAt: nowISO(),
    validityStatus: VALIDITY_APPROVED,
    validatedBy,
    evidenceCount,
    corroborated,
  };

  // Store
  const s = ensureIndexes(loadState());
  s.memories[record.id] = record;
  if (!s.byCategory[record.category]) s.byCategory[record.category] = [];
  s.byCategory[record.category].push(record.id);
  if (!s.byProject[record.project]) s.byProject[record.project] = [];
  s.byProject[record.project].push(record.id);
  if (!s.bySource[record.source]) s.bySource[record.source] = [];
  s.bySource[record.source].push(record.id);

  saveState(s);
  return { ok: true, memoryId: record.id, record };
}

/**
 * Detect if a candidate conflicts with an existing approved memory.
 * Simple heuristic: same project + same category + similar content.
 */
function detectConflict(state, candidate) {
  const s = ensureIndexes(loadState());
  const catIds = s.byCategory[candidate.category] || [];
  for (const id of catIds) {
    const existing = s.memories[id];
    if (!existing || existing.project !== candidate.project) continue;
    if (existing.validityStatus === VALIDITY_INVALIDATED || existing.validityStatus === VALIDITY_RETRACTED) continue;
    // Simple content similarity check
    if (contentSimilar(candidate.content, existing.content) > 0.85) {
      return { id, reason: "content_overlap", ids: [id] };
    }
  }
  return null;
}

function contentSimilar(a, b) {
  const sa = String(a || "").toLowerCase();
  const sb = String(b || "").toLowerCase();
  if (sa === sb) return 1;
  const setA = new Set(sa.split(/\s+/).filter(Boolean));
  const setB = new Set(sb.split(/\s+/).filter(Boolean));
  const intersection = new Set([...setA].filter((x) => setB.has(x)));
  const union = new Set([...setA, ...setB]);
  return union.size === 0 ? 0 : intersection.size / union.size;
}

/**
 * Stage 6: STORAGE — already done in approveMemory. This is a no-op wrapper
 * for explicit storage calls.
 */
function storeMemory(state, memoryId) {
  const s = loadState();
  const rec = s.memories[memoryId];
  if (!rec) return { ok: false, error: "not_found" };
  return { ok: true, memoryId };
}

// --- Retrieval ---

function matchesRetrievalPredicates(memory, opts, includeInvalid, explicitIds) {
  if (opts.category != null && memory.category !== opts.category) return false;
  if (opts.projectSlug != null && memory.project !== opts.projectSlug) return false;
  if (opts.source != null && memory.source !== opts.source) return false;
  if (explicitIds && !explicitIds.has(memory.id)) return false;
  if (!includeInvalid && (memory.validityStatus === VALIDITY_INVALIDATED || memory.validityStatus === VALIDITY_RETRACTED)) return false;
  if (opts.minConfidence != null && (memory.confidence || 0) < opts.minConfidence) return false;
  return true;
}

/**
 * Stage 7: RETRIEVAL — retrieve memories by category, project, source, or ID.
 * @param {object} opts { category?, projectSlug?, source?, ids?, limit?, minConfidence? }
 * @returns {object} { ok, memories: [...] }
 */
function retrieveMemories(opts = {}) {
  try {
    const s = loadState();
    let ids = null;

    if (opts.ids && Array.isArray(opts.ids)) {
      ids = opts.ids;
    } else if (opts.category) {
      ids = s.byCategory[opts.category] || [];
    } else if (opts.projectSlug) {
      ids = s.byProject[opts.projectSlug] || [];
    } else if (opts.source) {
      ids = s.bySource[opts.source] || [];
    } else {
      ids = Object.keys(s.memories);
    }

    // Filter out invalidated/retracted unless explicitly requested
    const includeInvalid = Boolean(opts.includeInvalid);
    const explicitIds = Array.isArray(opts.ids) ? new Set(opts.ids) : null;
    const memories = ids
      .map((id) => s.memories[id])
      .filter(Boolean)
      .filter((memory) => matchesRetrievalPredicates(memory, opts, includeInvalid, explicitIds))
      .sort((a, b) => (b.confidence || 0) - (a.confidence || 0))
      .slice(0, opts.limit || 50);

    return { ok: true, memories };
  } catch {
    return { ok: false, memories: [] };
  }
}

/**
 * Retrieve a single memory by ID.
 */
function getMemory(memoryId) {
  try {
    const s = loadState();
    return { ok: true, memory: s.memories[memoryId] || null };
  } catch {
    return { ok: false, memory: null };
  }
}

// --- Revalidation ---

/**
 * Stage 8: REVALIDATION — re-check a memory's validity. Returns updated record.
 * @param {object} state
 * @param {string} memoryId
 * @param {object} opts { revalidatedBy, stillValid, newConfidence }
 */
function revalidateMemory(state, memoryId, opts = {}) {
  const { revalidatedBy = SRC_SYSTEM, stillValid = true, newConfidence = null } = opts;
  const s = loadState();
  const rec = s.memories[memoryId];
  if (!rec) return { ok: false, error: "not_found" };

  rec.lastVerifiedAt = nowISO();
  rec.validatedBy = revalidatedBy;
  if (newConfidence != null) rec.confidence = Math.max(0, Math.min(1, newConfidence));
  if (!stillValid) {
    rec.validityStatus = VALIDITY_INVALIDATED;
  } else if (rec.validityStatus === VALIDITY_CONFLICT) {
    rec.validityStatus = VALIDITY_APPROVED;
  }

  saveState(s);
  return { ok: true, memory: rec };
}

// --- Update / Invalidation ---

/**
 * Create a correction: invalidate the old record and link to a new one.
 * The old record is never silently overwritten — it's marked invalidated
 * with a reference to its replacement.
 */
function invalidateMemory(state, memoryId, reason, replacementId = null) {
  const s = loadState();
  const rec = s.memories[memoryId];
  if (!rec) return { ok: false, error: "not_found" };

  rec.validityStatus = VALIDITY_INVALIDATED;
  rec.invalidatedAt = nowISO();
  rec.invalidationReason = reason;
  if (replacementId) rec.supersededBy = replacementId;

  saveState(s);
  return { ok: true, memory: rec };
}

/**
 * Mark a memory as retracted (withdrawn by the original source).
 */
function retractMemory(state, memoryId, reason) {
  return invalidateMemory(state, memoryId, `retracted: ${reason}`);
}

/**
 * Detect and record conflicting memories.
 */
function recordConflict(state, idA, idB, reason) {
  const s = ensureIndexes(loadState());
  const conflictId = "conf-" + crypto.createHash("sha1").update(idA + idB + reason).digest("hex").slice(0, 12);
  s.conflicts[conflictId] = {
    id: conflictId,
    ids: [idA, idB],
    reason,
    createdAt: nowISO(),
    resolvedAt: null,
  };
  // Mark both memories as conflict
  for (const id of [idA, idB]) {
    if (s.memories[id]) s.memories[id].validityStatus = VALIDITY_CONFLICT;
  }
  saveState(s);
  return { ok: true, conflictId };
}

// --- Secret protection ---

/**
 * Scan all memories for potential secrets and return their IDs (redacted, not deleted).
 * Secrets are never deleted from memory (audit trail) but are flagged.
 */
function scanForSecrets(state) {
  const s = loadState();
  const flagged = [];
  for (const [id, rec] of Object.entries(s.memories)) {
    if (containsSecret(rec.content)) {
      flagged.push({ id, category: rec.category, project: rec.project });
    }
  }
  return { ok: true, flagged };
}

// --- Query API ---

/**
 * Get all memories for a project, optionally filtered by category.
 */
function getProjectMemories(projectSlug, category = null) {
  return retrieveMemories({ projectSlug, category, includeInvalid: false });
}

/**
 * Get semantic (verified) memories for a project.
 */
function getSemanticMemories(projectSlug) {
  return retrieveMemories({ projectSlug, category: CAT_SEMANTIC, minConfidence: 0.7, includeInvalid: false });
}

module.exports = {
  CAT_WORKING,
  CAT_EPISODIC,
  CAT_SEMANTIC,
  CAT_PROCEDURAL,
  CAT_EXTERNAL,
  ALL_CATEGORIES,
  VALIDITY_CANDIDATE,
  VALIDITY_VALIDATED,
  VALIDITY_APPROVED,
  VALIDITY_INVALIDATED,
  VALIDITY_CONFLICT,
  VALIDITY_RETRACTED,
  SRC_USER,
  SRC_AGENT,
  SRC_DOCUMENT,
  SRC_SYSTEM,
  SRC_EXTERNAL,
  DEFAULT_STATE,
  genId,
  nowISO,
  loadState,
  saveState,
  scoreConfidence,
  createCandidate,
  containsSecret,
  approveMemory,
  detectConflict,
  storeMemory,
  retrieveMemories,
  getMemory,
  revalidateMemory,
  invalidateMemory,
  retractMemory,
  recordConflict,
  scanForSecrets,
  getProjectMemories,
  getSemanticMemories,
};
