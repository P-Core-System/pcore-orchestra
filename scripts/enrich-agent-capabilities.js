#!/usr/bin/env node
"use strict";

/**
 * Capability enricher — makes every agent's tool surface explicit.
 *
 * Source of truth stays in bundle/agents (Cursor tree). Policy derived from
 * fields that already exist there:
 *   - mode: primary conductors → no tools key (inherit everything, incl. Agent)
 *   - readonly: true           → Bash, Read, Grep, Glob, WebFetch, WebSearch
 *   - writable (no readonly)   → Bash, Read, Write, Edit, Glob, Grep, WebFetch, WebSearch
 *
 * Writes `tools:` into each agent's frontmatter (idempotent; existing value is
 * corrected to match policy). Derived trees are regenerated afterwards with
 * scripts/sync-qoder-agents.js + scripts/sync-opencode-agents.js.
 *
 * Usage: node scripts/enrich-agent-capabilities.js [--check]
 *   --check  exit 1 listing every file whose tools value drifts from policy
 */
const fs = require("node:fs");
const path = require("node:path");

const { clampSteps, maxStepsFor, stepsWithinCeiling } = require("./lib/context-budget.js");

const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "bundle", "agents");
/** Derived mirrors to validate against the Cursor source of truth. */
const MIRRORS = [
  path.join(ROOT, "bundle", "qoder", "agents"),
  path.join(ROOT, "bundle", "claude", "agents"),
  path.join(ROOT, "bundle", "codex", "agents"),
];

const READONLY_TOOLS = "Bash, Read, Grep, Glob, WebFetch, WebSearch";
const WRITABLE_TOOLS = "Bash, Read, Write, Edit, Glob, Grep, WebFetch, WebSearch";

/** Conductors must inherit full access (they spawn subagents). */
const INHERIT = new Set(["orchestra.md", "workflow-orchestrator.md"]);

function listAgents() {
  const out = [];
  for (const entry of fs.readdirSync(SRC, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== "references") {
      for (const f of fs.readdirSync(path.join(SRC, entry.name))) {
        if (f.endsWith(".md")) out.push(path.join(SRC, entry.name, f));
      }
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      out.push(path.join(SRC, entry.name));
    }
  }
  return out.sort();
}

function fmRange(lines) {
  if (!lines[0] || lines[0].trim() !== "---") return null;
  for (let i = 1; i < lines.length; i++) if (lines[i].trim() === "---") return { start: 1, end: i };
  return null;
}

function fieldOf(fmLines, key) {
  const re = new RegExp(`^${key}:\\s*(.*)$`);
  for (const l of fmLines) {
    const m = l.match(re);
    if (m) return m[1].trim();
  }
  return null;
}

function policy(file) {
  if (INHERIT.has(path.basename(file))) return null;
  const raw = fs.readFileSync(file, "utf8");
  const lines = raw.split(/\r?\n/);
  const fm = fmRange(lines);
  if (!fm) return undefined; // no frontmatter — skip
  const fmLines = lines.slice(fm.start, fm.end);
  const readonly = fieldOf(fmLines, "readonly") === "true";
  return { lines, fm, want: readonly ? READONLY_TOOLS : WRITABLE_TOOLS };
}

/** Map of agent basename (e.g. "engineer.md") -> Cursor source-of-truth file path. */
const sourceByBasename = new Map();
for (const f of listAgents()) {
  sourceByBasename.set(path.basename(f), f);
}

/**
 * Check one mirror agent file against its Cursor source-of-truth policy.
 * Returns drift messages (empty when in sync).
 * @param {string} mirrorFile
 * @param {object|null|undefined} sourcePolicy — output of policy(sourceFile), or null/undefined
 */
function checkMirror(mirrorFile, sourcePolicy) {
  const messages = [];
  const raw = fs.readFileSync(mirrorFile, "utf8");
  const lines = raw.split(/\r?\n/);
  const fm = fmRange(lines);
  if (!fm) return messages; // no frontmatter — skip (e.g. codex .toml files have no frontmatter)
  const fmLines = lines.slice(fm.start, fm.end);
  const agentName = fieldOf(fmLines, "name") || path.basename(mirrorFile).replace(/\.(md|toml)$/, "");
  const agentMode = fieldOf(fmLines, "mode");

  if (sourcePolicy === null) {
    // conductor: mirror must inherit (no tools key)
    const existingIdx = fmLines.findIndex((l) => /^tools:/.test(l));
    if (existingIdx !== -1) {
      messages.push(`${mirrorFile} (conductor must inherit; has tools)`);
    }
  } else if (sourcePolicy !== undefined) {
    const existingIdx = fmLines.findIndex((l) => /^tools:/.test(l));
    const existing = existingIdx !== -1 ? fmLines[existingIdx].replace(/^tools:\s*/, "").trim() : null;
    if (existing !== sourcePolicy.want) {
      messages.push(`${mirrorFile} (tools: ${existing || "missing"} → want ${sourcePolicy.want})`);
    }
  }

  // Step-ceiling guard: mirror steps must stay within the role ceiling.
  const stepsField = fieldOf(fmLines, "steps");
  if (agentMode !== "primary" && stepsField !== null && stepsField !== undefined && !stepsWithinCeiling(agentName, stepsField)) {
    messages.push(`${mirrorFile} (steps: ${stepsField} > ceiling ${clampSteps(agentName, stepsField)} for ${agentName})`);
  }

  return messages;
}

const check = process.argv.includes("--check");
const drift = [];
let changed = 0;

for (const file of listAgents()) {
  const p = policy(file);
  if (p === undefined) continue;
  if (p === null) {
    // conductor: ensure NO tools key
    const cl = fs.readFileSync(file, "utf8").split(/\r?\n/);
    const cf = fmRange(cl);
    if (!cf) continue;
    const existingIdx = cl.slice(cf.start, cf.end).findIndex((l) => /^tools:/.test(l));
    if (existingIdx !== -1) {
      if (check) { drift.push(file + " (conductor must inherit; has tools)"); continue; }
      cl.splice(cf.start + existingIdx, 1);
      fs.writeFileSync(file, cl.join("\n"));
      changed++;
    }
    continue;
  }
  const { lines, fm } = p;
  const fmLines = lines.slice(fm.start, fm.end);
  const existingIdx = fmLines.findIndex((l) => /^tools:/.test(l));
  const existing = existingIdx !== -1 ? fmLines[existingIdx].replace(/^tools:\s*/, "").trim() : null;

  // Step-ceiling guard: no agent may ship steps above its role ceiling
  // (conductor 80 / phase+stage 40 / specialist 20). A `steps: 500` agent
  // burns a whole day's quota on one runaway subagent.
  const agentName = fieldOf(fmLines, "name") || path.basename(file, ".md");
  const agentMode = fieldOf(fmLines, "mode");
  // Conductor-level (mode: primary) agents set their own step budget in the
  // autonomy profile; clampSteps/ceilings apply to spawned subagents only.
  const stepsField = fieldOf(fmLines, "steps");
  const stepsDrift = agentMode !== "primary" && stepsField !== null && stepsField !== undefined && !stepsWithinCeiling(agentName, stepsField);
  const stepsWant = stepsDrift ? clampSteps(agentName, stepsField) : null;

  if (existing === p.want && !stepsDrift) continue;
  if (check) {
    if (existing !== p.want) drift.push(`${file} (tools: ${existing || "missing"} → want ${p.want})`);
    if (stepsDrift) drift.push(`${file} (steps: ${stepsField} > ceiling ${stepsWant} for ${agentName})`);
    continue;
  }
  if (existingIdx !== -1) lines[fm.start + existingIdx] = `tools: ${p.want}`;
  else lines.splice(fm.end, 0, `tools: ${p.want}`);
  if (stepsDrift) {
    const sIdx = fmLines.findIndex((l) => /^steps:/.test(l));
    const replacement = `steps: ${stepsWant}`;
    if (sIdx !== -1) lines[fm.start + sIdx] = replacement;
    else lines.splice(fm.end, 0, replacement);
  }
  fs.writeFileSync(file, lines.join("\n"));
  changed++;
}

// ---------------------------------------------------------------- mirror checks
// Validate derived mirrors (qoder, claude, codex) against the Cursor SSOT.
for (const mirrorDir of MIRRORS) {
  let mirrorFiles;
  try {
    mirrorFiles = fs.readdirSync(mirrorDir);
  } catch {
    continue; // mirror not present — skip
  }
  for (const name of mirrorFiles.sort()) {
    if (!name.endsWith(".md") && !name.endsWith(".toml")) continue;
    const mirrorFile = path.join(mirrorDir, name);
    // codex .toml files map to .md basename in source; qoder/claude .md map directly.
    const sourceBasename = name.endsWith(".toml") ? name.replace(/\.toml$/, ".md") : name;
    const sourceFile = sourceByBasename.get(sourceBasename);
    const sourcePolicy = sourceFile ? policy(sourceFile) : undefined;
    drift.push(...checkMirror(mirrorFile, sourcePolicy));
  }
}

if (check) {
  if (drift.length) {
    console.error(`agent-capabilities drift (${drift.length}):`);
    drift.forEach((d) => console.error("  " + d));
    process.exit(1);
  }
  console.log("agent capabilities: in sync (all hosts)");
} else {
  const total = listAgents().length;
  console.log(`enriched ${changed} files (of ${total} agents)`);
}
