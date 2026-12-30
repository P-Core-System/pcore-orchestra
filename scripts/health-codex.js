#!/usr/bin/env node
"use strict";

/**
 * Codex CLI installation health check.
 * Usage: node scripts/health-codex.js [--home DIR] [--check] [--json]
 * Env:   CODEX_HOME (default ~/.codex)
 * --check  explicit read-only validation mode (default behavior; exit 0 pass, 1 required-fail)
 * --json   emit machine-readable results instead of PASS/FAIL text
 * Exits 1 when a required check fails; warnings/info never fail.
 */

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const CORE_AGENTS = [
  "orchestra.toml",
  "orchestra-planner.toml",
  "orchestra-implementer.toml",
  "orchestra-verifier.toml",
  "orchestra-reviewer.toml",
];
const managedSource = path.join(__dirname, "..", "bundle", "codex", "agents");
const MANAGED_AGENTS = new Set(CORE_AGENTS);
try {
  for (const file of fs.readdirSync(managedSource)) {
    if (file.endsWith(".toml")) MANAGED_AGENTS.add(file);
  }
} catch {
  // Installed health may run without the source clone; core names remain strict.
}

function parseHome(argv) {
  const i = argv.indexOf("--home");
  if (i !== -1) {
    if (!argv[i + 1]) {
      console.error("--home requires a directory");
      process.exit(2);
    }
    return argv[i + 1];
  }
  return process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
}

const args = process.argv.slice(2);
const home = parseHome(args);
const skillsDir = process.env.AGENTS_SKILLS || path.join(os.homedir(), ".agents", "skills");
const wantJson = args.includes("--json");
const wantCheck = args.includes("--check"); // recognized; check behavior is the default

let failed = 0;
const rows = [];

function pass(label) {
  if (wantJson) rows.push({ label, ok: true });
  else console.log(`  PASS  ${label}`);
}
function fail(label) {
  failed++;
  if (wantJson) rows.push({ label, ok: false });
  else console.log(`  FAIL  ${label}`);
}
function info(label) {
  if (wantJson) rows.push({ label, ok: null, info: true });
  else console.log(`  INFO  ${label}`);
}
function warn(label) {
  if (wantJson) rows.push({ label, ok: null, warning: true });
  else console.log(`  WARN  ${label}`);
}
function check(ok, label) {
  if (ok) pass(label); else fail(label);
}

if (!wantJson) console.log(`Codex CLI health — ${home}`);

check(fs.existsSync(home), "config directory exists");

const agentsDir = path.join(home, "agents");
const agentFiles = fs.existsSync(agentsDir)
  ? fs.readdirSync(agentsDir).filter((f) => f.endsWith(".toml"))
  : [];
for (const agent of CORE_AGENTS) {
  check(agentFiles.includes(agent), `agent ${agent}`);
}
info(`${agentFiles.length} agent file(s) installed`);

let invalid = [];
let invalidForeign = [];
for (const file of agentFiles) {
  const raw = fs.readFileSync(path.join(agentsDir, file), "utf8");
  if (!/^name\s*=\s*"/m.test(raw) || !/^description\s*=\s*"/m.test(raw) || !/^developer_instructions\s*=\s*/m.test(raw)) {
    if (MANAGED_AGENTS.has(file)) invalid.push(file);
    else invalidForeign.push(file);
  }
}
check(invalid.length === 0, `managed agent TOML shape valid${invalid.length ? ` (bad: ${invalid.slice(0, 3).join(", ")})` : ""}`);
if (invalidForeign.length) warn(`foreign agent TOML malformed; left untouched (${invalidForeign.slice(0, 3).join(", ")})`);

if (!fs.existsSync(path.join(home, "ORCHESTRA.md"))) {
  info("ORCHESTRA.md missing — optional entry doc");
}
if (!fs.existsSync(path.join(skillsDir, "orchestra-loop", "SKILL.md"))) {
  info(`shared skill missing: ${path.join(skillsDir, "orchestra-loop", "SKILL.md")}`);
}
info("hooks are not wired for Codex (features.hooks is gated); the conductor drives phases with markers");

if (wantJson) {
  console.log(JSON.stringify({
    check: "health-codex",
    home,
    mode: wantCheck ? "check" : "default",
    passed: failed === 0,
    failed,
    rows,
  }, null, 2));
} else {
  if (failed > 0) {
    console.log(`\nVERDICT: FAIL (${failed} check(s))`);
    process.exit(1);
  }
  console.log("\nVERDICT: PASS");
}
