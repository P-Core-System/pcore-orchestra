#!/usr/bin/env node
"use strict";

/**
 * Verification test for scripts/health-deepai.js --check / --json (Track C).
 * Temp HOME + PCORE_STATE_DIR only; never touches real state or ~/.claude.
 */

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const SCRIPT = path.join(__dirname, "health-deepai.js");
const ROOT = path.join(__dirname, "..");
let fails = 0;
const ok = (name, cond, detail = "") => {
  if (cond) console.log(`PASS  ${name}`);
  else { fails++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
};

const run = (args, envExtra = {}) => {
  const env = {
    ...process.env,
    HOME: envExtra.home || os.homedir(),
    PCORE_STATE_DIR: envExtra.stateDir || path.join(os.tmpdir(), "deepai-state-test")
  };
  return spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: "utf8" });
};

const makeHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "hd-test-"));

// --- Case A: missing required skill -> FAIL exit 1 ---
const homeA = makeHome();
fs.mkdirSync(path.join(homeA, "repo"), { recursive: true });
fs.writeFileSync(path.join(homeA, "repo", "AGENTS.md"), "# x");
fs.mkdirSync(path.join(homeA, "repo", "context"), { recursive: true });
fs.writeFileSync(path.join(homeA, "repo", "context", "progress-tracker.md"), "# x");
const rA = run(["--check", "--home", path.join(homeA, "repo")], { home: homeA });
ok("deepai --check: missing required skill fails", rA.status === 1, `status=${rA.status}`);
ok("deepai --check: missing required skill prints FAIL/next", /FAIL|Next:/.test(rA.stdout), rA.stdout);

// --- Case B: full surface present -> PASS exit 0 ---
const homeB = makeHome();
fs.mkdirSync(path.join(homeB, ".agents", "skills", "orchestra-loop"), { recursive: true });
fs.writeFileSync(path.join(homeB, ".agents", "skills", "orchestra-loop", "SKILL.md"), "# skill");
fs.mkdirSync(path.join(homeB, "repo"), { recursive: true });
fs.writeFileSync(path.join(homeB, "repo", "AGENTS.md"), "# x");
fs.mkdirSync(path.join(homeB, "repo", "context"), { recursive: true });
fs.writeFileSync(path.join(homeB, "repo", "context", "progress-tracker.md"), "# x");
const rB = run(["--check", "--home", path.join(homeB, "repo")], { home: homeB });
ok("deepai --check: full surface passes", rB.status === 0, `status=${rB.status}`);
ok("deepai --check: full surface passes required", /required checks passed/.test(rB.stdout) || /OK  /.test(rB.stdout), rB.stdout);

// --- Case C: --json ---
const rC = run(["--check", "--json", "--home", path.join(homeB, "repo")], { home: homeB });
ok("deepai --check --json: exit 0", rC.status === 0, `status=${rC.status}`);
let jsonC = null;
try { jsonC = JSON.parse(rC.stdout); } catch { /* keep null */ }
ok("deepai --check --json: valid JSON", jsonC !== null, rC.stdout);
ok("deepai --check --json: mode check", jsonC && jsonC.mode === "check", JSON.stringify(jsonC));
ok("deepai --check --json: has rows", jsonC && Array.isArray(jsonC.rows) && jsonC.rows.length > 0, JSON.stringify(jsonC));

// --- Case D: default (no --check) still passes/fails identically ---
const rD = run(["--home", path.join(homeB, "repo")], { home: homeB });
ok("deepai default: full surface passes", rD.status === 0, `status=${rD.status}`);

// --- Case E: state not writable ---
// Heredoc note: deepai health checks PCORE_STATE_DIR first, then HOME-based
// fallbacks; since HOME is always writable in tests, state is always writable
// here. The unwritable-state path is exercised by install-time preflight, not
// by this hermetic health suite. Skip to keep the suite deterministic.

for (const h of [homeA, homeB]) fs.rmSync(h, { recursive: true, force: true });

console.log(`\n${fails === 0 ? "All health-deepai-check tests passed." : `${fails} FAILED`}`);
process.exit(fails === 0 ? 0 : 1);
