#!/usr/bin/env node
"use strict";

/**
 * Track D e2e contract: budget/quota/registry hardening.
 *
 * Sandboxed under a writable PCORE_STATE_DIR (temp dir) — never touches host
 * state. Exercises:
 *   1. Duplicate block      -> orchestra-budget check exits 2
 *   2. Quota block          -> orchestra-budget check exits 3 (latched pool)
 *   3. Sync-opencode ground truth -> sync-opencode reconciles ledger to db counts
 *   4. --verify read-only   -> orchestra-budget --verify exits 0, ledger unmutated
 *   5. Corruption recovery  -> corrupt ledger -> fail-open empty ledger + quarantine
 *
 * Track A foundation (cases 1-3) uses shipped code and should pass now.
 * Track D contract (cases 4-5) references functions implemented in BUILD;
 * they report FAIL with a clear "not yet implemented" message until BUILD.
 *
 * Usage: node scripts/test-budget-hardening.js
 *   PCORE_STATE_DIR=<tmp>   override sandbox dir (default: os.tmpdir()/pcore-bd-<pid>)
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync, execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const SANDBOX = process.env.PCORE_STATE_DIR ||
  path.join(os.tmpdir(), `pcore-bd-${process.pid}`);
const LEDGER = path.join(SANDBOX, "request-budget.json");

let fails = 0;
let passes = 0;
const checks = [];

function check(name, cond, detail = "") {
  checks.push({ name, cond, detail });
  if (cond) { passes++; console.log(`PASS  ${name}`); }
  else { fails++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}

function runBudget(args, envExtra = {}) {
  const env = { ...process.env, PCORE_STATE_DIR: SANDBOX, ...envExtra };
  const res = spawnSync(process.execPath, [path.join(ROOT, "scripts/orchestra-budget.js"), ...args], {
    encoding: "utf8", env, timeout: 30000,
  });
  return { status: res.status, stdout: res.stdout || "", stderr: res.stderr || "" };
}

function requireLedger() {
  try {
    return JSON.parse(fs.readFileSync(LEDGER, "utf8"));
  } catch { return null; }
}

function resetSandbox() {
  fs.mkdirSync(SANDBOX, { recursive: true });
  try { fs.rmSync(LEDGER, { force: true }); } catch {}
  // clear any corrupt siblings
  for (const f of fs.readdirSync(SANDBOX)) {
    if (f.startsWith("request-budget.json.corrupt-")) fs.rmSync(path.join(SANDBOX, f), { force: true });
  }
}

// ---------------------------------------------------------------- mirrors
const rbPath = path.join(ROOT, "bundle/hooks/lib/request-budget.js");
const mirrorPath = path.join(ROOT, "bundle/opencode/hooks/lib/request-budget.js");
try {
  const base = fs.readFileSync(rbPath);
  const mir = fs.readFileSync(mirrorPath);
  check("request-budget cursor == opencode byte-identical (invariant 18)",
    Buffer.compare(base, mir) === 0);
} catch (err) {
  check("request-budget mirror readable", false, err.message);
}

// ---------------------------------------------------------------- SECTION A — Track A foundation (should pass now)
resetSandbox();

const AGENT = "t-agent";
const TASK = "same brief for hardening e2e";

const c1 = runBudget(["check", "--agent", AGENT, "--task", TASK]);
check("check #1 records attempt, exits 0", c1.status === 0, `status=${c1.status}`);

const c2 = runBudget(["check", "--agent", AGENT, "--task", TASK]);
check("check #2 same work, still under duplicate limit, exits 0", c2.status === 0, `status=${c2.status}`);

const c2b = runBudget(["check", "--agent", AGENT, "--task", TASK]);
check("check #3 same work -> duplicate work already dispatched today, exits 2",
  c2b.status === 2, `status=${c2b.status}`);

// Quota block: observe a quota-day rejection on a pool, latch it, then check.
const POOL = "opencode/nemotron-3.5-super-vl-free";
const o = runBudget(["observe", "--pool", POOL, "--message", "Rate limit exceeded: free-models-per-day-high-balance"]);
check("observe quota-day error latches pool", o.status === 2 || o.status === 0, `status=${o.status}`);

const led = requireLedger();
check("ledger written after observe", led && led.latched && led.latched[POOL], `latched=${JSON.stringify(led && led.latched)}`);

const c3 = runBudget(["check", "--agent", AGENT, "--task", "different task to test quota block"]);
check("check against latched pool -> quota blocked, exits 3", c3.status === 3, `status=${c3.status}`);

// ---------------------------------------------------------------- SECTION B — Track D contract (BUILD implements)
resetSandbox();

// 4. --verify read-only
const before = fs.existsSync(LEDGER) ? fs.readFileSync(LEDGER) : null;
const v = runBudget(["--verify"]);
check("--verify exits 0 on clean tree", v.status === 0, `status=${v.status} stderr=${v.stderr.trim().slice(0,120)}`);
const after = fs.existsSync(LEDGER) ? fs.readFileSync(LEDGER) : null;
check("--verify read-only: ledger unmutated",
  Buffer.compare(before || Buffer.alloc(0), after || Buffer.alloc(0)) === 0,
  "ledger changed by --verify");

// 5. verifyWrite / verifyLedger contract (module functions, BUILD)
let rb;
try { rb = require(path.join(ROOT, "bundle/hooks/lib/request-budget.js")); }
catch (err) { rb = null; console.log(`NOTE  could not require request-budget lib: ${err.message}`); }

if (rb && typeof rb.verifyLedger === "function") {
  // healthy ledger
  fs.writeFileSync(LEDGER, JSON.stringify({ version: 1, day: "2026-12-29", pools: {}, attempts: {}, latched: {} }, null, 2));
  const vl = rb.verifyLedger(SANDBOX);
  check("verifyLedger accepts healthy ledger", vl.ok === true, `problems=${JSON.stringify(vl.problems)}`);
} else {
  check("verifyLedger exported (BUILD contract)", false, "rb.verifyLedger not yet implemented");
}

if (rb && typeof rb.verifyWrite === "function") {
  fs.writeFileSync(LEDGER, JSON.stringify({ version: 1, day: "2026-12-29", pools: { p: { calls: 3 } }, attempts: {}, latched: {} }, null, 2));
  const vw = rb.verifyWrite(SANDBOX, { version: 1, day: "2026-12-29", pools: { p: { calls: 3 } }, attempts: {}, latched: {} });
  check("verifyWrite round-trips a healthy ledger", vw.verified === true, `reason=${vw.reason || ""}`);
} else {
  check("verifyWrite exported (BUILD contract)", false, "rb.verifyWrite not yet implemented");
}

// corruption recovery
fs.writeFileSync(LEDGER, "{ not valid json {{{");
const rb2 = require(path.join(ROOT, "bundle/hooks/lib/request-budget.js"));
let recovered = null;
try { recovered = rb2.readLedger(SANDBOX); } catch { /* fail-open */ }
const corruptSiblings = fs.readdirSync(SANDBOX).filter((f) => f.startsWith("request-budget.json.corrupt-"));
check("corrupt ledger -> fail-open empty ledger (readLedger)",
  recovered && recovered.day && recovered.version === 1, `day=${recovered && recovered.day}`);
check("corrupt ledger -> quarantined to .corrupt-<ts>", corruptSiblings.length >= 1, `siblings=${JSON.stringify(corruptSiblings)}`);

// sync-opencode ground truth (best-effort; skip if sqlite3/db unavailable)
try {
  execFileSync("sqlite3", ["--version"], { encoding: "utf8", stdio: "pipe" });
  const dbPath = path.join(SANDBOX, "opencode.db");
  fs.writeFileSync(dbPath, "fixture-placeholder"); // real DB created by test harness in BUILD
  const s = runBudget(["sync-opencode", "--db", dbPath]);
  check("sync-opencode runs against a db (skip-reasonable if unavailable)",
    s.status === 0, `status=${s.status} out=${s.stdout.trim().slice(0,120)}`);
} catch {
  check("sync-opencode ground truth (sqlite3 unavailable -> skip)", true, "skipped: sqlite3 not present");
}

// ---------------------------------------------------------------- summary
console.log("");
console.log(`=== budget-hardening contract: ${passes} pass, ${fails} fail ===`);
process.exit(fails === 0 ? 0 : 1);

if (require.main === module) { /* main runs at load */ }
