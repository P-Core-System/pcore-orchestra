#!/usr/bin/env node
"use strict";
/**
 * Self-check for memory-governance.js module.
 * Temp-dir only; never touches the real state dir.
 */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const mg = require("../bundle/hooks/lib/memory-governance.js");

let fails = 0;
const ok = (name, cond, detail = "") => {
  if (cond) console.log(`PASS  ${name}`);
  else {
    fails++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

// Redirect state dir to temp
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "orchestra-memgov-test-"));
process.env.PCORE_STATE_DIR = TMP;

// ---- Categories ----
ok("CAT_WORKING = working", mg.CAT_WORKING === "working");
ok("CAT_EPISODIC = episodic", mg.CAT_EPISODIC === "episodic");
ok("CAT_SEMANTIC = semantic", mg.CAT_SEMANTIC === "semantic");
ok("CAT_PROCEDURAL = procedural", mg.CAT_PROCEDURAL === "procedural");
ok("CAT_EXTERNAL = external", mg.CAT_EXTERNAL === "external");
ok("ALL_CATEGORIES has 5", mg.ALL_CATEGORIES.length === 5);

// ---- Validity statuses ----
ok("VALIDITY_CANDIDATE = candidate", mg.VALIDITY_CANDIDATE === "candidate");
ok("VALIDITY_APPROVED = approved", mg.VALIDITY_APPROVED === "approved");
ok("VALIDITY_INVALIDATED = invalidated", mg.VALIDITY_INVALIDATED === "invalidated");

// ---- Score confidence ----
ok("scoreConfidence system source high", mg.scoreConfidence({ source: mg.SRC_SYSTEM }) > 0.8);
ok("scoreConfidence agent source low", mg.scoreConfidence({ source: mg.SRC_AGENT }) < 0.5);
ok("scoreConfidence verified boosts", mg.scoreConfidence({ source: mg.SRC_AGENT, verified: true }) > mg.scoreConfidence({ source: mg.SRC_AGENT }));
ok("scoreConfidence corroborated boosts", mg.scoreConfidence({ source: mg.SRC_AGENT, corroborated: true }) > mg.scoreConfidence({ source: mg.SRC_AGENT }));
ok("scoreConfidence 0..1 range", mg.scoreConfidence({ source: mg.SRC_AGENT }) >= 0 && mg.scoreConfidence({ source: mg.SRC_AGENT }) <= 1);
ok("scoreConfidence clamped at 1", mg.scoreConfidence({ source: mg.SRC_SYSTEM, verified: true, corroborated: true, evidenceCount: 100 }) <= 1);

// ---- Create candidate ----
const cand = mg.createCandidate({
  content: "The login endpoint uses JWT authentication",
  category: mg.CAT_SEMANTIC,
  source: mg.SRC_AGENT,
  projectSlug: "proj-alpha",
});
ok("candidate has id", typeof cand.id === "string" && cand.id.startsWith("mem-"));
ok("candidate category", cand.category === "semantic");
ok("candidate validity candidate", cand.validityStatus === "candidate");
ok("candidate confidence 0..1", cand.confidence >= 0 && cand.confidence <= 1);
ok("candidate has createdAt", typeof cand.createdAt === "string");

// ---- Secret detection ----
const secretCand = mg.createCandidate({
  content: "The API key is sk-1234567890abcdef",
  category: mg.CAT_SEMANTIC,
  source: mg.SRC_AGENT,
  projectSlug: "proj-alpha",
});
ok("secret candidate rejected", secretCand.error === "secret_detected");

// ---- Approve memory ----
const state = {};
const approved = mg.approveMemory(state, cand, { validatedBy: mg.SRC_SYSTEM, evidenceCount: 3, corroborated: true });
ok("approveMemory ok", approved.ok === true);
ok("approveMemory returns memoryId", typeof approved.memoryId === "string");
ok("approveMemory record validity approved", approved.record.validityStatus === "approved");
ok("approveMemory record lastVerifiedAt set", typeof approved.record.lastVerifiedAt === "string");

// ---- Retrieve ----
const retrieved = mg.retrieveMemories({ category: mg.CAT_SEMANTIC });
ok("retrieveMemories ok", retrieved.ok === true);
ok("retrieveMemories returns memories", Array.isArray(retrieved.memories));
ok("retrieveMemories has our memory", retrieved.memories.some((m) => m.id === approved.memoryId));

// ---- Get by ID ----
const byId = mg.getMemory(approved.memoryId);
ok("getMemory ok", byId.ok === true);
ok("getMemory returns memory", byId.memory !== null);
ok("getMemory id matches", byId.memory.id === approved.memoryId);

// ---- Project filter ----
const betaCandidate = mg.createCandidate({
  content: "The billing endpoint uses signed requests",
  category: mg.CAT_SEMANTIC,
  source: mg.SRC_AGENT,
  projectSlug: "proj-beta",
});
const betaApproved = mg.approveMemory(state, betaCandidate, {
  validatedBy: mg.SRC_SYSTEM,
  evidenceCount: 3,
  corroborated: true,
});
ok("second project memory approved", betaApproved.ok === true);

const projMem = mg.getProjectMemories("proj-alpha");
ok("getProjectMemories ok", projMem.ok === true);
ok("getProjectMemories has our memory", projMem.memories.some((m) => m.id === approved.memoryId));
ok("getProjectMemories excludes foreign project", !projMem.memories.some((m) => m.id === betaApproved.memoryId));

// ---- Semantic filter ----
const semMem = mg.getSemanticMemories("proj-alpha");
ok("getSemanticMemories ok", semMem.ok === true);
ok("getSemanticMemories has project semantic memory", semMem.memories.some((m) => m.id === approved.memoryId));
ok("getSemanticMemories excludes foreign project", !semMem.memories.some((m) => m.id === betaApproved.memoryId));

// ---- Combined filters preserve project boundary ----
const combined = mg.retrieveMemories({
  ids: [approved.memoryId, betaApproved.memoryId],
  projectSlug: "proj-alpha",
  category: mg.CAT_SEMANTIC,
  source: mg.SRC_AGENT,
});
ok("combined filters retain matching project memory", combined.memories.some((m) => m.id === approved.memoryId));
ok("combined filters reject explicit foreign ID", !combined.memories.some((m) => m.id === betaApproved.memoryId));

// Explicit-ID membership stays bounded and preserves duplicate candidates.
const largeIds = Array.from({ length: 4096 }, (_, index) => `stale-${index}`);
largeIds.splice(1024, 0, approved.memoryId);
largeIds.splice(2048, 0, betaApproved.memoryId);
largeIds.splice(3072, 0, approved.memoryId);
const originalArrayIncludes = Array.prototype.includes;
const originalSetHas = Set.prototype.has;
let arrayIncludesCalls = 0;
let setHasCalls = 0;
let largeExplicit;
try {
  Array.prototype.includes = function countedIncludes(...args) {
    arrayIncludesCalls++;
    return Reflect.apply(originalArrayIncludes, this, args);
  };
  Set.prototype.has = function countedHas(...args) {
    setHasCalls++;
    return Reflect.apply(originalSetHas, this, args);
  };
  largeExplicit = mg.retrieveMemories({
    ids: largeIds,
    projectSlug: "proj-alpha",
    category: mg.CAT_SEMANTIC,
    source: mg.SRC_AGENT,
    limit: largeIds.length,
  });
} finally {
  Array.prototype.includes = originalArrayIncludes;
  Set.prototype.has = originalSetHas;
}
ok("large explicit-ID retrieval avoids linear array membership scans", arrayIncludesCalls === 0, `includes calls: ${arrayIncludesCalls}`);
ok("large explicit-ID membership work is bounded by candidate count", setHasCalls <= largeIds.length, `Set.has calls: ${setHasCalls}`);
ok("large explicit-ID retrieval preserves duplicate candidates", largeExplicit.memories.filter((m) => m.id === approved.memoryId).length === 2);
ok("large explicit-ID retrieval rejects stale and foreign IDs", largeExplicit.memories.length === 2);

const categoryOnly = mg.retrieveMemories({ category: mg.CAT_SEMANTIC });
ok("category-only retrieval remains cross-project", [approved.memoryId, betaApproved.memoryId].every((id) => categoryOnly.memories.some((m) => m.id === id)));
const unscoped = mg.retrieveMemories();
ok("unscoped retrieval remains cross-project", [approved.memoryId, betaApproved.memoryId].every((id) => unscoped.memories.some((m) => m.id === id)));

// ---- Invalidation ----
const invalidated = mg.invalidateMemory(state, approved.memoryId, "superseded by new info", "mem-replacement");
ok("invalidateMemory ok", invalidated.ok === true);
ok("invalidateMemory validity invalidated", invalidated.memory.validityStatus === "invalidated");
ok("invalidateMemory supersededBy", invalidated.memory.supersededBy === "mem-replacement");

// ---- Retraction ----
const cand2 = mg.createCandidate({
  content: "The database uses PostgreSQL 14",
  category: mg.CAT_SEMANTIC,
  source: mg.SRC_AGENT,
  projectSlug: "proj-alpha",
});
const approved2 = mg.approveMemory(state, cand2, { validatedBy: mg.SRC_SYSTEM });
const retracted = mg.retractMemory(state, approved2.memoryId, "wrong version");
ok("retractMemory ok", retracted.ok === true);
ok("retractMemory validity invalidated", retracted.memory.validityStatus === "invalidated");
ok("retractMemory reason", retracted.memory.invalidationReason.includes("retracted:"));

// ---- Revalidation ----
const cand3 = mg.createCandidate({
  content: "The cache uses Redis",
  category: mg.CAT_SEMANTIC,
  source: mg.SRC_AGENT,
  projectSlug: "proj-alpha",
});
const approved3 = mg.approveMemory(state, cand3, { validatedBy: mg.SRC_SYSTEM });
const revalidated = mg.revalidateMemory(state, approved3.memoryId, { revalidatedBy: mg.SRC_SYSTEM, stillValid: true });
ok("revalidateMemory ok", revalidated.ok === true);
ok("revalidateMemory lastVerifiedAt updated", typeof revalidated.memory.lastVerifiedAt === "string");

// ---- Conflict detection ----
const cand4a = mg.createCandidate({
  content: "The API endpoint is /v1/users",
  category: mg.CAT_SEMANTIC,
  source: mg.SRC_AGENT,
  projectSlug: "proj-beta",
});
const approved4a = mg.approveMemory(state, cand4a, { validatedBy: mg.SRC_SYSTEM });
const cand4b = mg.createCandidate({
  content: "The API endpoint is /v1/users",
  category: mg.CAT_SEMANTIC,
  source: mg.SRC_AGENT,
  projectSlug: "proj-beta",
});
const conflictResult = mg.approveMemory(state, cand4b, { validatedBy: mg.SRC_SYSTEM });
ok("conflict detected", conflictResult.ok === false);
ok("conflict error", conflictResult.error === "conflict");

// ---- Scan for secrets ----
const secretState = {};
mg.createCandidate({ content: "normal content", category: mg.CAT_SEMANTIC, source: mg.SRC_AGENT, projectSlug: "p" });
// We can't easily add a secret to state since createCandidate rejects it.
// But scanForSecrets should work on empty state.
const scan = mg.scanForSecrets(state);
ok("scanForSecrets ok", scan.ok === true);
ok("scanForSecrets returns flagged array", Array.isArray(scan.flagged));

// ---- List all categories retrievable ----
for (const cat of mg.ALL_CATEGORIES) {
  const r = mg.retrieveMemories({ category: cat });
  ok(`retrieve category ${cat} ok`, r.ok === true);
}

// ---- Unknown category returns empty ----
const rUnknown = mg.retrieveMemories({ category: "nonexistent" });
ok("unknown category returns empty", rUnknown.memories.length === 0);

// Teardown
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}

console.log(fails === 0 ? "\nALL memory-governance tests passed" : `\n${fails} test(s) FAILED`);
process.exit(fails === 0 ? 0 : 1);
