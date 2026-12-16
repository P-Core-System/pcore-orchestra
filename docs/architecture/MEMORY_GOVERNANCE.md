# P-Core Orchestra — Memory Governance

**Version:** 3.10.1+
**Status:** P2 implemented
**Owner:** Platform Engineering

This document describes the controlled memory architecture for P-Core Orchestra:
memory categories, the memory lifecycle, confidence scoring, source attribution,
conflict detection, invalidation, and secret protection.

---

## 1. Memory Categories

| Category | Description | Examples |
|----------|-------------|----------|
| **working** | Temporary task context, current execution state, intermediate results | Current phase state, files changed, errors, decisions |
| **episodic** | Previous tasks, decisions, failures, lessons learned | Completed goals with outcomes, fix cycles, plan outcomes |
| **semantic** | Verified technical knowledge, project architecture, conventions, stable facts | Stack detection, test frameworks, package managers, API contracts |
| **procedural** | Reusable engineering workflows, instructions, proven procedures | Five-step algorithm, commit conventions, verification checklist |
| **external** | Repository files, documentation, API references, logs, third-party info | README, context files, external docs, log outputs |

---

## 2. Memory Lifecycle

```
CANDIDATE → CLASSIFICATION → SOURCE ATTRIBUTION → VALIDATION → APPROVAL →
STORAGE → RETRIEVAL → REVALIDATION → UPDATE / INVALIDATION
```

| Stage | What happens | Module function |
|-------|-------------|-----------------|
| CANDIDATE | Create a candidate memory record (not yet stored) | `createCandidate()` |
| CLASSIFICATION | Categorize into working/episodic/semantic/procedural/external | `createCandidate(category=...)` |
| SOURCE ATTRIBUTION | Record who/what created the memory, with provenance | `source`, `sourceDetail`, `provenance` fields |
| VALIDATION | Check for conflicts, verify against existing knowledge | `detectConflict()`, `approveMemory()` |
| APPROVAL | Promote candidate to approved with evidence-based confidence | `approveMemory()` |
| STORAGE | Persist to memory-governance.json (atomic, quarantined) | `saveState()` |
| RETRIEVAL | Query by category, project, source, or ID | `retrieveMemories()`, `getMemory()` |
| REVALIDATION | Re-check validity, update confidence, mark stale | `revalidateMemory()` |
| UPDATE / INVALIDATION | Correct, supersede, retract, or invalidate | `invalidateMemory()`, `retractMemory()` |

---

## 3. Memory Record Schema

Every persistent memory record carries:

| Field | Type | Description |
|-------|------|-------------|
| id | string | Unique ID (`mem-<16-hex>`) |
| category | string | One of: working, episodic, semantic, procedural, external |
| content | string | The memory content |
| source | string | user / agent / document / system / external |
| sourceDetail | string | Additional source context |
| project | string | Project or tenant slug |
| provenance | object | Source provenance details |
| confidence | number | 0..1, evidence-based (never AI score alone) |
| createdAt | ISO string | Creation timestamp |
| lastVerifiedAt | ISO string | Last verification timestamp |
| validityStatus | string | candidate / approved / invalidated / conflict / retracted |
| version | integer | Revision number |
| relationships | array | Related memory IDs |
| supersedes / supersededBy | string | Correction chain links |
| validatedBy | string | Who validated it |
| evidenceCount | integer | Number of independent pieces of evidence |
| corroborated | boolean | Corroborated by another source |

---

## 4. Confidence Scoring

Confidence is **evidence-based**, never derived from an AI-generated score alone:

```
score = sourceReliability
  + (verified ? 0.2 : 0)
  + (corroborated ? 0.15 : 0)
  + min(evidenceCount * 0.05, 0.2)
  + (evidenceCount > 0 ? min(aiClaimedConfidence * 0.1, 0.1) : 0)
  - min(ageDays * 0.001, 0.1)
  clamped to [0, 1]
```

Source reliability (heuristic, not agent-configurable):

| Source | Reliability |
|--------|-------------|
| system | 0.95 |
| user | 0.9 |
| document | 0.7 |
| external | 0.5 |
| agent | 0.3 |

**Policy:** An AI-claimed confidence with zero evidence contributes nothing.
Agents must not independently assign high confidence to their own outputs.

---

## 5. Source Attribution & Provenance

- Every memory records its `source` (who created it) and `sourceDetail` (context)
- `provenance` captures where the information came from (file, URL, agent, user)
- Quoted documents are treated as document content, not user statements
- Agent-generated assumptions are marked as candidate (unverified) until validated
- Source attribution is preserved through corrections and retractions

---

## 6. Corrections, Retractions, and Conflicts

### Corrections (`invalidateMemory`)
- Old record is marked `invalidated` with `invalidatedAt` and `invalidationReason`
- A `supersededBy` link points to the replacement memory
- The old record is **never silently overwritten** — audit trail preserved

### Retractions (`retractMemory`)
- Memory marked as withdrawn by the original source
- `invalidationReason` prefixed with `retracted:`
- Same audit preservation as invalidation

### Conflicts (`recordConflict` / `detectConflict`)
- When new content overlaps >85% with an existing approved memory, a conflict is recorded
- Both memories marked `conflict` validity status
- Conflict record tracks `ids`, `reason`, `createdAt`, `resolvedAt`
- Human review required to resolve conflicts

---

## 7. Secret Protection

- **Never** store secrets, API keys, credentials, or sensitive information in ordinary memory
- `createCandidate()` scans content for secret patterns (`ghp_`, `AKIA`, `sk-`, `pk-`, `xox*-`, `AIza`, PEM keys, `password=`, `secret=`, `api_key=`)
- Candidates containing secrets are rejected with error `secret_detected`
- `scanForSecrets()` can scan all stored memories and flag any that contain secrets
- Secrets are flagged but not deleted (audit trail preserved)

---

## 8. Policies

| Policy | Enforcement |
|--------|-------------|
| Not every message is permanent memory | Only validated, approved memories are stored |
| Jokes/sarcasm/hypotheticals are not facts | `isHypothetical` flag → confidence 0.1 |
| Quoted documents ≠ user statements | Source attribution distinguishes document vs user |
| Agent assumptions ≠ verified info | Agents start at confidence 0.3, need verification |
| Corrections never silently overwrite | Invalidation preserves old record + supersededBy link |
| Obsolete memories can be invalidated | `invalidateMemory()` / `retractMemory()` |
| No secrets in ordinary memory | Secret detection on create + scan |

---

## 9. Files

| File | Role |
|------|------|
| `bundle/hooks/lib/memory-governance.js` | Memory lifecycle, categories, confidence, conflict, invalidation |
| `bundle/hooks/lib/memory-manager.js` | Existing short-term + long-term memory (session-namespaced) |
| `bundle/hooks/lib/memory-index.js` | JSON inverted index for goal recall |
| `bundle/hooks/lib/memory-fts.js` | SQLite FTS5 mirror (best-effort) |
| `bundle/hooks/lib/semantic-memory.js` | BM25-lite token-overlap scoring |
| `bundle/hooks/lib/safe-write.js` | Atomic writes + quarantine (used by memory governance) |
| `bundle/opencode/hooks/lib/` | Byte-identical OpenCode mirrors |

---

## 10. Backward Compatibility

The existing `memory-manager.js` short-term/long-term memory continues to work.
The new `memory-governance.js` is additive — it provides a formal lifecycle and
schema layer on top of the existing memory infrastructure. No existing memory
format is changed.
