#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const MEMORY_PATH = path.join(__dirname, "state", "orchestra-memory.json");
const { loadState } = require("./lib/state-manager.js");
const { classifyPrompt } = require("./lib/prompt-classifier.js");
const { loadProjectIdentity, validateProjectIdentity, findProjectIdentity } = require("./lib/project-identity.js");

const HOOKS_DIR = __dirname;
const ROOT = path.join(HOOKS_DIR, "..");

// Walk-up limit when searching for the repo sentinel from the installed location
const REPO_WALK_MAX_LEVELS = 4;
const REPO_SENTINEL = path.join("scripts", "session-claims.sh");

/**
 * Locate the pcore-orchestra source repository.
 * Order: PCORE_ORCHESTRA_REPO env → walk up from __dirname → process.cwd().
 * Returns null when not found (callers must degrade to INFO, never fail).
 */
function findRepoRoot() {
  if (process.env.PCORE_ORCHESTRA_REPO) {
    const envRoot = process.env.PCORE_ORCHESTRA_REPO;
    if (fs.existsSync(path.join(envRoot, REPO_SENTINEL))) return envRoot;
  }
  let dir = __dirname;
  for (let i = 0; i < REPO_WALK_MAX_LEVELS; i++) {
    if (fs.existsSync(path.join(dir, REPO_SENTINEL))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (fs.existsSync(path.join(process.cwd(), REPO_SENTINEL))) return process.cwd();
  return null;
}

const REPO_ROOT = findRepoRoot();
const SESSION_CLAIMS_SCRIPT = REPO_ROOT
  ? path.join(REPO_ROOT, "scripts", "session-claims.sh")
  : null;

const SCRIPTS = [
  "orchestra-lib.js",
  "orchestra-prompt.js",
  "orchestra-session-start.js",
  "orchestra-subagent-stop.js",
  "orchestra-stop.js",
  "orchestra-enable.js",
  "orchestra-heartbeat.js",
  "orchestra-lifecycle.js",
  "orchestra-memory.js",
  "orchestra-quality-gate.js",
];

const LIBS = [
  "constants.js", "io.js", "state-manager.js", "prompt-classifier.js",
  "phase-engine.js", "lifecycle-recorder.js", "heartbeat-monitor.js",
  "memory-manager.js", "history-recorder.js", "checkpoint-manager.js",
  "context-detector.js", "version-manager.js", "project-manager.js",
  "daily-planner.js", "quality-gate.js", "observability.js",
  "self-improvement.js", "devops.js", "security-scanner.js",
  "project-identity.js", "evidence-runner.js", "token-tracker.js",
  "orchestra-config.js", "handoff-enforcer.js", "metrics-report.js", "workspace-identity.js",
  "semantic-memory.js", "plan-artifact.js", "cycle-report.js", "memory-index.js",
  "phase-commit-gate.js", "greenfield-intake.js", "greenfield-scaffold.js",
  "spawn-adapter.js", "orchestra-spawn-matrix.js", "phase-outcome.js",
  "request-budget.js",
];

const AGENT_NAMES = [
  "orchestra-planner.md",
  "orchestra-implementer.md",
  "orchestra-verifier.md",
  "orchestra-reviewer.md",
  "01-idea/business-analyst.md",
  "02-requirements/product-manager.md",
  "03-architecture/architect.md",
  "03-architecture/tech-lead.md",
  "04-planning/project-manager.md",
  "05-implementation/backend-engineer.md",
  "05-implementation/frontend-engineer.md",
  "05-implementation/full-stack-engineer.md",
  "05-implementation/database-engineer.md",
  "06-testing/qa-engineer.md",
  "06-testing/automation-engineer.md",
  "06-testing/performance-engineer.md",
  "06-testing/accessibility-reviewer.md",
  "07-security/security-engineer.md",
  "08-deployment/documentation-writer.md",
  "08-deployment/release-manager.md",
  "08-deployment/devops-engineer.md",
  "08-deployment/platform-engineer.md",
  "08-deployment/cloud-engineer.md",
  "08-deployment/infrastructure-engineer.md",
  "09-observability/sre.md",
  "09-observability/observer.md",
  "10-review/code-reviewer.md",
];

const CLASSIFICATION_SAMPLES = [
  ["fix import error", true],
  ["what is asyncio", false],
  ["what is the best way to fix login", true],
  ["explain how hooks work", false],
  ["deploy to VPS", true],
  ["no orchestra just explain", false],
];

let ok = true;

function checkScripts() {
  console.log("=== Enterprise health check ===\n");
  for (const s of SCRIPTS) {
    const p = path.join(HOOKS_DIR, s);
    const exists = fs.existsSync(p);
    console.log(exists ? "OK " : "MISSING ", s);
    if (!exists) ok = false;
  }
}

function checkLibs() {
  const libDir = path.join(HOOKS_DIR, "lib");
  console.log("\n=== Lib modules ===");
  for (const l of LIBS) {
    const p = path.join(libDir, l);
    const exists = fs.existsSync(p);
    console.log(exists ? "OK " : "MISSING ", l);
    if (!exists) ok = false;
  }
}

/** True when this health script is installed in a Kiro config home. */
function isKiroHome() {
  const root = path.resolve(ROOT);
  if (path.basename(root) === ".kiro") return true;
  try {
    if (fs.existsSync(path.join(root, "hooks", "orchestra-hooks.json"))) return true;
    return Boolean(
      process.env.KIRO_CONFIG_DIR &&
        path.resolve(process.env.KIRO_CONFIG_DIR) === root
    );
  } catch {
    return false;
  }
}

/**
 * Phase/stage agents the conductor actually delegates to. This mirrors the
 * registry SSOT: core + enterprise SDLC + 7-stage entry/approval agents +
 * delivery/P-Core agents. Kiro's SubagentStop hooks must cover all of them.
 */
function conductorHookAgents() {
  try {
    const {
      CORE_PHASES,
      SDLC_PHASES,
      SDLC_7STAGE_PHASES,
      DELIVERY_EXTRA_AGENTS,
      PCORE_AGENTS,
    } = require("./lib/constants.js");
    const names = new Set();
    for (const phase of CORE_PHASES || []) names.add(phase.agent);
    for (const phase of SDLC_PHASES || []) names.add(phase.agent);
    for (const phase of SDLC_7STAGE_PHASES || []) {
      names.add(phase.agent);
      for (const approval of phase.approvalAgents || []) names.add(approval);
    }
    for (const name of [...(DELIVERY_EXTRA_AGENTS || []), ...(PCORE_AGENTS || [])]) {
      names.add(name);
    }
    return [...names].sort();
  } catch {
    return [];
  }
}

function hookCommand(hook) {
  return hook && hook.action && hook.action.type === "command"
    ? hook.action.command
    : null;
}

function matcherNames(hook) {
  return typeof hook?.matcher === "string"
    ? hook.matcher.split("|").filter(Boolean)
    : [];
}

function hooksMatchingAgent(hooks, agent) {
  return hooks.filter((hook) => matcherNames(hook).includes(agent));
}

/**
 * Kiro CLI V3 loads global hooks from ~/.kiro/hooks/*.json. Validate the
 * orchestra-owned standalone document rather than Cursor's hooks.json shape.
 */
function checkKiroHooks() {
  const file = path.join(ROOT, "hooks", "orchestra-hooks.json");
  console.log("\n=== Kiro global hooks ===");
  if (!fs.existsSync(file)) {
    console.log("MISSING hooks/orchestra-hooks.json");
    ok = false;
    return;
  }
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    console.log("BAD orchestra-hooks.json parse:", e.message);
    ok = false;
    return;
  }
  if (!doc || doc.version !== "v1" || !Array.isArray(doc.hooks)) {
    console.log("BAD orchestra-hooks.json: expected { version: \"v1\", hooks: [] }");
    ok = false;
    return;
  }
  console.log("OK  hooks/orchestra-hooks.json");
  const hooks = doc.hooks.filter((h) => h && typeof h === "object");
  const triggers = new Set(hooks.map((h) => h.trigger));
  const required = ["SessionStart", "UserPromptSubmit", "SubagentStop", "Stop"];
  for (const trigger of required) {
    const present = triggers.has(trigger);
    console.log(present ? "OK  " : "MISSING ", `trigger ${trigger}`);
    if (!present) ok = false;
  }
  const commands = hooks
    .map((h) => (h.action && h.action.type === "command" ? h.action.command : null))
    .filter((c) => typeof c === "string");
  const absolute = commands.length > 0 &&
    commands.every((c) => c.startsWith("node ") && !c.includes("./hooks/"));
  console.log(absolute ? "OK  " : "FAIL ", "commands are absolute node invocations");
  if (!absolute) ok = false;
  const subagentHooks = hooks.filter((h) => h.trigger === "SubagentStop");
  const stopHooks = hooks.filter((h) => h.trigger === "Stop");
  const commandOf = (hook) => hookCommand(hook) || "";
  const has = (list, name) => list.some((h) => commandOf(h).includes(name));
  const hasLifecycle = has(subagentHooks, "orchestra-lifecycle");
  const hasMemory = has(subagentHooks, "orchestra-memory");
  const hasHeartbeat = has(stopHooks, "orchestra-heartbeat");
  const hasQualityGate = has(subagentHooks, "orchestra-quality-gate");
  console.log("    lifecycle hook:", hasLifecycle ? "OK" : "MISSING");
  console.log("    memory hook:", hasMemory ? "OK" : "MISSING");
  console.log("    heartbeat hook:", hasHeartbeat ? "OK" : "MISSING");
  console.log("    quality gate hook:", hasQualityGate ? "OK" : "MISSING");
  if (!hasLifecycle || !hasMemory || !hasHeartbeat) ok = false;

  const matchers = subagentHooks.flatMap(matcherNames);
  console.log("    subagent patterns:", matchers.length);
  if (matchers.length === 0) ok = false;

  // Every phase/stage agent the conductor can delegate to must have both
  // the SubagentStop continuation hook and lifecycle bookkeeping. A matcher
  // that only covers the old core/enterprise list silently skips stages.
  const requiredAgents = conductorHookAgents();
  const continuation = subagentHooks.filter((h) =>
    commandOf(h).includes("orchestra-subagent-stop.js")
  );
  const lifecycle = subagentHooks.filter((h) =>
    commandOf(h).includes("orchestra-lifecycle.js")
  );
  const missingContinuation = requiredAgents.filter(
    (name) => hooksMatchingAgent(continuation, name).length === 0
  );
  const missingLifecycle = requiredAgents.filter(
    (name) => hooksMatchingAgent(lifecycle, name).length === 0
  );
  console.log(
    missingContinuation.length ? "FAIL" : "OK  ",
    `SubagentStop stage coverage (${requiredAgents.length - missingContinuation.length}/${requiredAgents.length})`
  );
  if (missingContinuation.length) {
    console.log("    MISSING continuation:", missingContinuation.join(", "));
    ok = false;
  }
  if (missingLifecycle.length) {
    console.log("    MISSING lifecycle:", missingLifecycle.join(", "));
    ok = false;
  }

  const qualityGate = subagentHooks.filter((h) =>
    commandOf(h).includes("orchestra-quality-gate.js")
  );
  const missingQuality = ["review-agent", "release-agent"].filter(
    (name) => hooksMatchingAgent(qualityGate, name).length === 0
  );
  console.log(
    missingQuality.length ? "FAIL" : "OK  ",
    "quality gate covers stage reviewer/releaser"
  );
  if (missingQuality.length) {
    console.log("    MISSING quality gate:", missingQuality.join(", "));
    ok = false;
  }

  try {
    const conductor = JSON.parse(
      fs.readFileSync(path.join(ROOT, "agents", "orchestra.json"), "utf8")
    );
    const tools = Array.isArray(conductor.tools) ? conductor.tools : [];
    const missingTools = requiredAgents.filter(
      (name) => !tools.includes(`subagent/${name}`)
    );
    console.log(
      missingTools.length ? "FAIL" : "OK  ",
      "conductor exposes native tools for every stage agent"
    );
    if (missingTools.length) {
      console.log("    MISSING conductor tools:", missingTools.slice(0, 12).join(", "));
      ok = false;
    }
  } catch (e) {
    console.log("FAIL agents/orchestra.json:", e.message);
    ok = false;
  }
  const unsupported = JSON.stringify(doc).includes("loop_limit");
  console.log(unsupported ? "FAIL" : "OK  ", "no unsupported loop_limit field");
  if (unsupported) ok = false;
}

function checkHooksJson() {
  if (isKiroHome()) {
    checkKiroHooks();
    return;
  }
  const hooksJson = path.join(ROOT, "hooks.json");
  const settingsJson = path.join(ROOT, "settings.json");
  if (fs.existsSync(hooksJson)) {
    console.log("OK  hooks.json");
    try {
      const cfg = JSON.parse(fs.readFileSync(hooksJson, "utf8"));
      const events = Object.keys(cfg.hooks || {});
      console.log("    events:", events.join(", "));
      const subagentHooks = cfg.hooks?.subagentStop || [];
      const stopHooks = cfg.hooks?.stop || [];
      const hasLifecycle = subagentHooks.some((h) => h.command?.includes("orchestra-lifecycle"));
      const hasMemory = subagentHooks.some((h) => h.command?.includes("orchestra-memory"));
      const hasHeartbeat = stopHooks.some((h) => h.command?.includes("orchestra-heartbeat"));
      const hasQualityGate = subagentHooks.some((h) => h.command?.includes("orchestra-quality-gate"));
      console.log("    lifecycle hook:", hasLifecycle ? "OK" : "MISSING");
      console.log("    memory hook:", hasMemory ? "OK" : "MISSING");
      console.log("    heartbeat hook:", hasHeartbeat ? "OK" : "MISSING");
      console.log("    quality gate hook:", hasQualityGate ? "OK" : "MISSING");
      const agentPatterns = cfg.hooks?.subagentStop?.[0]?.matcher || "";
      const agentCount = agentPatterns.split("|").length;
      console.log("    subagent patterns:", agentCount);
      if (!hasLifecycle || !hasMemory || !hasHeartbeat) ok = false;
    } catch (e) {
      console.log("BAD hooks.json parse:", e.message);
      ok = false;
    }
  } else if (fs.existsSync(settingsJson)) {
    console.log("OK  settings.json (Qoder)");
    try {
      const cfg = JSON.parse(fs.readFileSync(settingsJson, "utf8"));
      const events = cfg.hooks || {};
      console.log("    events:", Object.keys(events).join(", "));
      const flatten = (event) =>
        (events[event] || []).flatMap((entry) =>
          entry.hooks ? entry.hooks.map((h) => ({ ...h, matcher: entry.matcher })) : [entry]);
      const subagentHooks = flatten("SubagentStop");
      const stopHooks = flatten("Stop");
      const hasLifecycle = subagentHooks.some((h) => h.command?.includes("orchestra-lifecycle"));
      const hasMemory = subagentHooks.some((h) => h.command?.includes("orchestra-memory"));
      const hasHeartbeat = stopHooks.some((h) => h.command?.includes("orchestra-heartbeat"));
      const hasQualityGate = subagentHooks.some((h) => h.command?.includes("orchestra-quality-gate"));
      console.log("    lifecycle hook:", hasLifecycle ? "OK" : "MISSING");
      console.log("    memory hook:", hasMemory ? "OK" : "MISSING");
      console.log("    heartbeat hook:", hasHeartbeat ? "OK" : "MISSING");
      console.log("    quality gate hook:", hasQualityGate ? "OK" : "MISSING");
      const agentPatterns = (events.SubagentStop?.[0]?.matcher) || "";
      const agentCount = agentPatterns.split("|").length;
      console.log("    subagent patterns:", agentCount);
      if (!hasLifecycle || !hasMemory || !hasHeartbeat) ok = false;
    } catch (e) {
      console.log("BAD settings.json parse:", e.message);
      ok = false;
    }
  } else {
    console.log("MISSING hooks.json / settings.json");
    ok = false;
  }
}

function checkState() {
  const state = loadState();
  console.log("\n=== State ===");
  console.log("    version:", state.version);
  console.log("    active:", state.active);
  console.log("    phase:", state.currentPhase);
  console.log("    ambient:", state.ambient);
  console.log("    project:", state.project ? "present" : "MISSING");
  console.log("    versioning:", state.versioning ? "present" : "MISSING");
  console.log("    qualityGates:", state.qualityGates ? "present" : "MISSING");
  console.log("    heartbeat:", state.heartbeat ? "present" : "MISSING");
  console.log("    lifecycle:", state.lifecycle ? "present" : "MISSING");
  console.log("    memory:", state.memory ? "present" : "MISSING");
  console.log("    resumable:", state.resumable ? "present" : "MISSING");
}

function checkMemory() {
  console.log("\n=== Long-term Memory ===");
  const memExists = fs.existsSync(MEMORY_PATH);
  if (memExists) {
    console.log("OK  ", "state/orchestra-memory.json");
    try {
      const mem = JSON.parse(fs.readFileSync(MEMORY_PATH, "utf8"));
      console.log(`    completed_goals: ${mem.completed_goals?.length || 0}`);
      console.log(`    recent_files: ${mem.recent_files?.length || 0}`);
      console.log(`    error_patterns: ${mem.error_patterns?.length || 0}`);
    } catch (e) {
      console.log("    WARN: memory file is invalid JSON:", e.message);
    }
  } else {
    // #25: the memory file is created lazily by orchestra-memory.js on the first
    // completed run, so its absence right after a clean install is normal — treat
    // it as informational, not a failure.
    console.log("INFO ", "state/orchestra-memory.json — created on first run (not yet present)");
  }
}

function checkClassification() {
  const state = loadState();
  console.log("\n=== Classification samples ===");
  for (const [text, expect] of CLASSIFICATION_SAMPLES) {
    const r = classifyPrompt(text, state);
    const pass = r.activate === expect;
    console.log(pass ? "OK " : "FAIL", JSON.stringify(text), "->", r.activate, `(${r.reason})`);
    if (!pass) ok = false;
  }
}

// #25: the full agent list lives in the generated registry (bundle/agent-registry.json),
// which is NOT copied into the host config dir. Locate the clone (env → walk-up → cwd)
// so health can cross-check every agent, and degrade to the core-hook subset when the
// clone isn't present (a plain installed host without the source repo).
function locateRegistry() {
  const rel = path.join("bundle", "agent-registry.json");
  const cand = [];
  if (process.env.PCORE_ORCHESTRA_REPO) cand.push(path.join(process.env.PCORE_ORCHESTRA_REPO, rel));
  let dir = HOOKS_DIR;
  for (let i = 0; i < 6; i++) {
    cand.push(path.join(dir, rel));
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  cand.push(path.join(process.cwd(), rel));
  for (const p of cand) {
    try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  return null;
}

function listAgentBasenames(agentsDir) {
  const have = new Set();
  (function walk(d) {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".md") || e.name.endsWith(".json")) {
        have.add(e.name.replace(/\.(md|json)$/, ""));
      }
    }
  })(agentsDir);
  return have;
}

/** Kiro V3 discovers flat agents/*.json; user nested files are not installs. */
function listFlatAgentBasenames(agentsDir, extension = ".json") {
  const have = new Set();
  let entries;
  try {
    entries = fs.readdirSync(agentsDir, { withFileTypes: true });
  } catch {
    return have;
  }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(extension)) {
      have.add(entry.name.slice(0, -extension.length));
    }
  }
  return have;
}

function validateKiroAgents(agentsDir, expected) {
  let invalid = 0;
  for (const name of expected) {
    const file = path.join(agentsDir, `${name}.json`);
    if (!fs.existsSync(file)) continue;
    let config;
    try {
      config = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      console.log(`    INVALID ${name}.json: ${e.message}`);
      invalid++;
      continue;
    }
    const problems = [];
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      problems.push("not an object");
    } else {
      if (typeof config.name !== "string" || !config.name) problems.push("name");
      if (typeof config.description !== "string" || !config.description) {
        problems.push("description");
      }
      if (typeof config.prompt !== "string" || !config.prompt) problems.push("prompt");
      if (!Array.isArray(config.tools) || config.tools.length === 0) {
        problems.push("tools");
      }
      if (!config.permissions || !Array.isArray(config.permissions.rules)) {
        problems.push("permissions.rules");
      }
      for (const legacy of ["allowedTools", "toolAliases", "toolsSettings"]) {
        if (legacy in config) problems.push(`legacy ${legacy}`);
      }
    }
    if (problems.length) {
      console.log(`    INVALID ${name}.json: ${problems.join(", ")}`);
      invalid++;
    }
  }
  if (invalid === 0) {
    console.log("    flat V3 schema: OK");
  } else {
    console.log(`    flat V3 schema: ${invalid} invalid agent file(s)`);
    ok = false;
  }
}

function checkKiroAgents(agentsDir) {
  const regPath = locateRegistry();
  let expected = null;
  if (regPath) {
    try {
      const reg = JSON.parse(fs.readFileSync(regPath, "utf8"));
      if (Array.isArray(reg.agents)) expected = reg.agents;
    } catch (e) {
      console.log("    WARN: could not parse agent-registry.json:", e.message);
    }
  }
  if (!expected) {
    expected = [...new Set([
      ...conductorHookAgents(),
      ...AGENT_NAMES.map((name) => name.replace(/\.md$/, "").split("/").pop()),
    ])].sort();
  }

  const installed = listFlatAgentBasenames(agentsDir, ".json");
  const missing = expected.filter((name) => !installed.has(name));
  console.log(`    source: ${regPath || "stage/core fallback"}`);
  console.log(
    `    Kiro flat agents: ${expected.length - missing.length}/${expected.length} present`
  );
  if (missing.length) {
    console.log(
      "    MISSING:",
      missing.slice(0, 12).join(", ") + (missing.length > 12 ? ` … +${missing.length - 12} more` : "")
    );
    ok = false;
  }
  validateKiroAgents(agentsDir, expected);
}

function checkAgents() {
  const agentsDir = path.join(ROOT, "agents");
  if (!fs.existsSync(agentsDir)) {
    if (isKiroHome()) {
      console.log("\n=== Agents ===");
      console.log("MISSING agents/ (Kiro flat V3 configs are required)");
      ok = false;
    }
    return;
  }
  console.log("\n=== Agents ===");
  if (isKiroHome()) {
    checkKiroAgents(agentsDir);
    return;
  }
  const installed = listAgentBasenames(agentsDir);
  const regPath = locateRegistry();
  if (regPath) {
    let expected = null;
    try {
      const reg = JSON.parse(fs.readFileSync(regPath, "utf8"));
      if (Array.isArray(reg.agents)) expected = reg.agents;
    } catch (e) {
      console.log("    WARN: could not parse agent-registry.json:", e.message);
    }
    if (expected) {
      const missing = expected.filter((n) => !installed.has(n));
      console.log(`    source: ${regPath}`);
      console.log(`    Agents: ${expected.length - missing.length}/${expected.length} present (full registry)`);
      if (missing.length) {
        console.log("    MISSING:", missing.slice(0, 12).join(", ") + (missing.length > 12 ? ` … +${missing.length - 12} more` : ""));
        ok = false;
      }
      return;
    }
  }
  // Registry not locatable: report the installed count and still gate on the core
  // hook agents every install must contain (#25 fallback).
  console.log(`    Agents: ${installed.size} installed (agent-registry.json not found — set PCORE_ORCHESTRA_REPO for a full cross-check)`);
  let coreMiss = 0;
  for (const name of AGENT_NAMES) {
    const base = name.replace(/\.md$/, "").split("/").pop();
    if (!installed.has(base)) { console.log("    MISSING ", name); coreMiss++; ok = false; }
  }
  if (coreMiss === 0) console.log("    core hook agents: all present");
}

function checkProjectFiles() {
  console.log("\n=== Enterprise State Files ===");
  const stateDir = path.join(HOOKS_DIR, "state");
  const files = [
    "orchestra-project.json",
    "orchestra-version.json",
    "orchestra-daily.json",
    "orchestra-metrics.json",
  ];
  for (const f of files) {
    const p = path.join(stateDir, f);
    const exists = fs.existsSync(p);
    console.log(exists ? "OK  " : "INIT ", f);
  }
}

function checkProjectIdentityTemplate() {
  console.log("\n=== Project Identity System ===");
  const templateDir = REPO_ROOT ? path.join(REPO_ROOT, "templates") : null;
  const templateYaml = templateDir
    ? path.join(templateDir, "project.yaml")
    : null;
  const templateExists = templateYaml && fs.existsSync(templateYaml);
  if (!templateExists) {
    console.log("INFO templates/project.yaml not found (source repo not located) — skipping identity validation");
    return;
  }
  console.log("OK  ", "templates/project.yaml");

  try {
    const identity = loadProjectIdentity(templateDir);
    if (identity) {
      const validation = validateProjectIdentity(identity);
      console.log("    project.identity: loaded OK");
      if (validation.errors.length > 0) {
        console.log("    validation errors:", validation.errors.join("; "));
      }
      if (validation.warnings.length > 0) {
        console.log("    validation warnings:", validation.warnings.join("; "));
      }
      console.log(`    project.identity.lib: project-identity.js`);
    } else {
      console.log("    project.identity: FAILED to load");
      ok = false;
    }
  } catch (e) {
    console.log("    project.identity: ERROR", e.message);
    ok = false;
  }
}

function checkAdaptiveInstall() {
  console.log("\n=== Adaptive loop install ===");
  const libDir = path.join(HOOKS_DIR, "lib");
  const nested = path.join(libDir, "lib");
  if (fs.existsSync(nested)) {
    console.log("FAIL nested hooks/lib/lib (stale install) — re-run install.sh");
    ok = false;
  } else {
    console.log("OK  no nested hooks/lib/lib");
  }
  const sm = path.join(libDir, "state-manager.js");
  try {
    const text = fs.readFileSync(sm, "utf8");
    const hasMode = text.includes("LOOP_MODE_CORE");
    const startsPlan =
      /startPhase\s*=\s*route\s*===\s*LOOP_MODE_ENTERPRISE\s*\?\s*"idea"\s*:\s*"plan"/.test(text) ||
      /startPhase\s*=\s*route\s*===\s*LOOP_MODE_ENTERPRISE\s*\?\s*enterprisePhases\[0\]\.id\s*:\s*"plan"/.test(text);
    console.log(hasMode ? "OK  " : "FAIL", "LOOP_MODE_CORE in state-manager");
    console.log(startsPlan ? "OK  " : "FAIL", "core starts at plan");
    if (!hasMode || !startsPlan) ok = false;
  } catch (e) {
    console.log("FAIL read state-manager:", e.message);
    ok = false;
  }

  const state = { ambient: true };
  const vague = classifyPrompt("next improve", state);
  const informalOk =
    vague.activate &&
    vague.route === "core" &&
    !vague.clarifyNeeded &&
    vague.inferFromContext;
  console.log(
    informalOk ? "OK  " : "FAIL",
    'classify "next improve" informal_inferred=',
    informalOk
  );
  if (!informalOk) ok = false;

  const core = classifyPrompt("fix login bug in auth.js", state);
  console.log(
    core.route === "core" && core.activate ? "OK  " : "FAIL",
    'classify fix →',
    core.route
  );
  if (!(core.route === "core" && core.activate)) ok = false;
}

checkScripts();
checkLibs();
checkHooksJson();
checkState();
checkMemory();
checkClassification();
checkAgents();
checkProjectFiles();
checkProjectIdentityTemplate();
checkAdaptiveInstall();

// --- Session-claims validation ---
function checkSessionClaims() {
  console.log("\n=== Session-claims ===");
  if (!SESSION_CLAIMS_SCRIPT) {
    console.log("INFO  session-claims.sh not found (source repo not located — set PCORE_ORCHESTRA_REPO to enable this check)");
    return;
  }
  if (fs.existsSync(SESSION_CLAIMS_SCRIPT)) {
    console.log("OK  session-claims.sh exists at", SESSION_CLAIMS_SCRIPT);
    try {
      const { spawnSync } = require("child_process");
      // Check for stale/active conflicts in current repo
      const result = spawnSync("bash", [SESSION_CLAIMS_SCRIPT, "check", "--json", process.cwd()], {
        encoding: "utf8",
        timeout: 10000,
      });
      if (result.status === 0) {
        try {
          const parsed = JSON.parse(result.stdout.trim());
          if (parsed.has_conflicts && parsed.conflicts.length > 0) {
            console.log("INFO  session-claims: live sessions on these paths:", parsed.conflicts.map(c => c.session_id).join(", "));
          } else {
            console.log("OK  check: no live conflicts in current repo");
          }
        } catch {
          console.log("OK  check completed (output parsing skipped)");
        }
      } else {
        console.log("WARN check: script error (exit", result.status, ")");
        console.log("     stderr:", result.stderr.trim());
      }
      // Also list stale claims in current repo
      const listResult = spawnSync("bash", [SESSION_CLAIMS_SCRIPT, "list", process.cwd()], {
        encoding: "utf8",
        timeout: 10000,
      });
      if (listResult.status === 0 && listResult.stdout.trim()) {
        const lines = listResult.stdout.trim().split("\n");
        const staleLines = lines.filter(l => l.startsWith("STALE"));
        if (staleLines.length > 0) {
          console.log("INFO stale claims in current repo:", staleLines.length);
          staleLines.forEach(l => console.log("     ", l.trim()));
        } else {
          console.log("OK  no stale claims in current repo");
        }
      }
    } catch (e) {
      console.log("WARN session-claims check failed:", e.message);
    }
  } else {
    console.log("WARN session-claims.sh not found at", SESSION_CLAIMS_SCRIPT);
  }
}

checkSessionClaims();

console.log(ok ? "\nAll checks passed." : "\nSome checks failed — review output above.");
process.exit(ok ? 0 : 1);
