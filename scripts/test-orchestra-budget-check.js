#!/usr/bin/env node
"use strict";

/**
 * Verification test for scripts/orchestra-budget.js --check / --json (Track C).
 * Temp state dir only; read-only --check never mutates the ledger.
 */

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const SCRIPT = path.join(__dirname, "orchestra-budget.js");
let fails = 0;
const ok = (name, cond, detail = "") => {
  if (cond) console.log(`PASS  ${name}`);
  else { fails++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
};

const run = (args, dir) => {
  const env = { ...process.env, HOME: os.homedir() };
  // Point --db at a nonexistent temp path so countOpenCodeCalls() returns null
  // (db unavailable) and sync consistency is skipped — keeps the suite hermetic
  // (no dependence on the real opencode.db).
  const fullArgs = ["--check", "--db", path.join(os.tmpdir(), "pcore-budget-nonexistent.db"), ...args];
  return spawnSync(process.execPath, [SCRIPT, ...fullArgs], { env, encoding: "utf8", cwd: dir || __dirname });
};

const makeDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "bb-test-"));

// --- Case A: clean state dir -> --check passes exit 0 ---
const dirA = makeDir();
const rA = run(["--dir", path.join(dirA, "state")]);
ok("budget --check: clean state passes", rA.status === 0, `status=${rA.status}`);
ok("budget --check: clean state prints PASS", /PASS/.test(rA.stdout), rA.stdout);

// --- Case B: --check --json valid ---
const rB = run(["--check", "--json", "--dir", path.join(dirA, "state")]);
ok("budget --check --json: exit 0", rB.status === 0, `status=${rB.status}`);
let jsonB = null;
try { jsonB = JSON.parse(rB.stdout); } catch { /* keep null */ }
ok("budget --check --json: valid JSON", jsonB !== null, rB.stdout);
ok("budget --check --json: ok true", jsonB && jsonB.ok === true, JSON.stringify(jsonB));
ok("budget --check --json: mode check", jsonB && jsonB.mode === "check", JSON.stringify(jsonB));

// --- Case C: corrupt ledger -> --check fails exit 1 ---
const dirC = makeDir();
fs.mkdirSync(path.join(dirC, "state"), { recursive: true });
const corruptLedgerC = path.join(dirC, "state", "request-budget.json");
fs.writeFileSync(corruptLedgerC, "{ not json");
const corruptBeforeC = fs.readFileSync(corruptLedgerC);
const rC = run(["--dir", path.join(dirC, "state")]);
ok("budget --check: corrupt ledger fails", rC.status === 1, `status=${rC.status}`);
ok("budget --check: corrupt ledger prints FAIL", /FAIL/.test(rC.stdout), rC.stdout);
ok("budget --check: corrupt ledger remains byte-identical",
  Buffer.compare(corruptBeforeC, fs.readFileSync(corruptLedgerC)) === 0);
ok("budget --check: corrupt ledger is not quarantined",
  !fs.readdirSync(path.join(dirC, "state")).some((name) => name.includes(".corrupt-")));

// --- Case D: corrupt ledger --json ok:false ---
const dirD = makeDir();
fs.mkdirSync(path.join(dirD, "state"), { recursive: true });
fs.writeFileSync(path.join(dirD, "state", "request-budget.json"), "{ not json");
const rD = run(["--json", "--dir", path.join(dirD, "state")]);
ok("budget --check --json: corrupt ok false", rD.status === 1, `status=${rD.status}`);
// stdout may carry a quarantine notice line ahead of the JSON; parse from the first "{" to end.
const jsonStart = rD.stdout.indexOf("{");
let jsonD = null;
try { jsonD = JSON.parse(rD.stdout.slice(jsonStart)); } catch { /* keep null */ }
ok("budget --check --json: corrupt ok:false", jsonD && jsonD.ok === false, JSON.stringify(jsonD));

// --- Case E: --check does not mutate (no saveLedger) ---
const dirE = makeDir();
fs.mkdirSync(path.join(dirE, "state"), { recursive: true });
fs.writeFileSync(path.join(dirE, "state", "request-budget.json"), JSON.stringify({ version: 1, day: "2026-12-29", pools: {}, attempts: {}, latched: {} }));
const before = fs.readFileSync(path.join(dirE, "state", "request-budget.json"), "utf8");
const rE = run(["--check", "--dir", path.join(dirE, "state")]);
const after = fs.readFileSync(path.join(dirE, "state", "request-budget.json"), "utf8");
ok("budget --check: does not mutate ledger", before === after, "ledger changed");
ok("budget --check: valid ledger passes", rE.status === 0, `status=${rE.status}`);

for (const d of [dirA, dirC, dirD, dirE]) fs.rmSync(d, { recursive: true, force: true });

console.log(`\n${fails === 0 ? "All orchestra-budget-check tests passed." : `${fails} FAILED`}`);
process.exit(fails === 0 ? 0 : 1);
