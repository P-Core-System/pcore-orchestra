#!/usr/bin/env node
"use strict";

/**
 * Orchestra request-budget CLI — the per-DAY REQUEST meter for free model pools.
 *
 * Free OpenCode pools reject with `free-models-per-day-*`, which counts
 * requests, not tokens. This CLI is how the conductor and the hooks know
 * whether another model call is worth making.
 *
 * Usage:
 *   node scripts/orchestra-budget.js status [--pool P] [--json]
 *   node scripts/orchestra-budget.js charge [--n N] [--pool P] [--session S]
 *   node scripts/orchestra-budget.js observe [--message M] [--pool P]
 *   node scripts/orchestra-budget.js check --agent A --task "..." [--files a,b] [--pool P]
 *   node scripts/orchestra-budget.js sync-opencode [--db PATH]
 *
 * `sync-opencode` is the accurate source on OpenCode hosts: it counts real
 * assistant calls for today straight out of opencode.db instead of trusting
 * spawn bookkeeping. Other hosts fall back to charge-per-spawn.
 */

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const rb = require("../bundle/hooks/lib/request-budget.js");
const { homeDir } = require("./lib/context-budget.js");
const DEFAULT_DB = path.join(process.env.XDG_DATA_HOME || path.join(homeDir(), ".local/share"), "opencode", "opencode.db");

function flag(argv, name, dflt) {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return dflt;
  return argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[i + 1] : true;
}

function parseDate(v) {
  if (!v || v === true) return new Date();
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

/**
 * Count assistant messages per model for one UTC day, straight from the
 * OpenCode store. Returns null when sqlite or the DB is unavailable.
 * @param {{db?:string, at?:Date}} [opts]
 * @returns {{byPool:Record<string,number>, total:number, day:string}|null}
 */
function countOpenCodeCalls(opts = {}) {
  const db = opts.db || DEFAULT_DB;
  const at = opts.at || new Date();
  if (!fs.existsSync(db)) return null;
  const day = rb.dayKey(at);
  // Whole UTC day boundaries in epoch milliseconds.
  const start = Date.parse(`${day}T00:00:00.000Z`);
  const end = start + 86400000;
  const sql =
    `select json_extract(data,'$.model.providerID')||'/'||lower(json_extract(data,'$.model.id')) pool,` +
    `count(*) n from session_message where type='assistant' ` +
    `and time_created>=${start} and time_created<${end} group by pool;`;
  let out;
  try {
    out = spawnSync("sqlite3", ["-noheader", "-separator", "|", db, sql], { encoding: "utf8", timeout: 20000 });
  } catch {
    return null;
  }
  if (!out || out.status !== 0 || !out.stdout) return null;
  const byPool = {};
  let total = 0;
  for (const line of out.stdout.split("\n")) {
    const idx = line.lastIndexOf("|");
    if (idx < 0) continue;
    const pool = line.slice(0, idx).trim();
    const n = Number.parseInt(line.slice(idx + 1), 10);
    if (!pool || !Number.isFinite(n)) continue;
    byPool[pool] = n;
    total += n;
  }
  return { byPool, total, day };
}

/**
 * Write observed counts into the ledger so hooks and the conductor agree.
 * @param {{db?:string, at?:Date, dir?:string}} [opts]
 */
function syncOpenCode(opts = {}) {
  const at = opts.at || new Date();
  const counted = countOpenCodeCalls({ db: opts.db, at });
  if (!counted) return { ok: false, reason: "opencode.db or sqlite3 unavailable" };
  let led = rb.readLedger(opts.dir, at);
  // Replace counts with ground truth (do not add on top of spawn bookkeeping).
  for (const [pool, n] of Object.entries(counted.byPool)) {
    led = rb.chargeCall(led, { pool, n: Math.max(0, n - ((led.pools[pool] && led.pools[pool].calls) || 0)), at });
  }
  rb.saveLedger(opts.dir, led);
  return { ok: true, day: counted.day, total: counted.total, byPool: counted.byPool };
}

/**
 * Read-only budget hardening gate. Never writes to the ledger or state dir.
 * Exit codes: 0 = clean, 1 = inconsistency found, 2 = usage error.
 * @param {{dir?:string, at?:Date, json?:boolean}} opts
 */
function runVerify(opts = {}) {
  const { dir, at, json } = opts;
  const problems = [];
  const warnings = [];
  let exitCode = 0;
  const report = (msg) => { problems.push(msg); exitCode = 1; };
  const warn = (msg) => warnings.push(msg);

  // Read the ledger directly (read-only: never quarantines, never mutates).
  const ledgerFile = rb.ledgerPath(dir);
  let led;
  try {
    led = JSON.parse(fs.readFileSync(ledgerFile, "utf8"));
  } catch {
    led = null; // no ledger yet is valid
  }

  // 1. Ledger structure — verifyLedger is read-only (direct parse, no quarantine).
  const vl = rb.verifyLedger(dir, at);
  if (!vl.ok) {
    vl.problems.forEach((p) => report(`ledger: ${p}`));
  }

  // 2. Mirror byte-identity (invariant 18).
  const root = path.resolve(__dirname, "..");
  const cursorLib = path.join(root, "bundle", "hooks", "lib", "request-budget.js");
  const opencodeLib = path.join(root, "bundle", "opencode", "hooks", "lib", "request-budget.js");
  try {
    const base = fs.readFileSync(cursorLib);
    const mir = fs.readFileSync(opencodeLib);
    if (Buffer.compare(base, mir) !== 0) {
      report("mirror drift: bundle/hooks/lib/request-budget.js != bundle/opencode/hooks/lib/request-budget.js");
    }
  } catch (err) {
    report(`mirror: cannot read request-budget.js files: ${err.message}`);
  }

  // 3. Count reconciliation (best-effort, fail-open — drift is a warning, not a failure).
  const counted = countOpenCodeCalls({ at });
  if (counted && led && led.pools) {
    for (const [poolKey, n] of Object.entries(counted.byPool)) {
      const ledCalls = (led.pools[poolKey] && led.pools[poolKey].calls) || 0;
      if (Math.abs(n - ledCalls) > 5) {
        warn(`reconcile: pool ${poolKey} opencode.db=${n} ledger=${ledCalls} (drift > 5, warning)`);
      }
    }
  } else if (!counted) {
    warn("reconcile: skipped (opencode.db or sqlite3 unavailable)");
  }

  // 4. Sanity — no negative calls, no future-dated attempts (read-only direct read).
  if (led && led.pools && typeof led.pools === "object") {
    for (const [key, poolObj] of Object.entries(led.pools)) {
      const calls = poolObj && poolObj.calls;
      if (Number.isFinite(calls) && calls < 0) {
        report(`sanity: pool ${key} has negative calls: ${calls}`);
      }
    }
  }
  if (led && led.attempts && typeof led.attempts === "object") {
    const now = Date.now();
    for (const [key, attempt] of Object.entries(led.attempts)) {
      if (attempt && attempt.last) {
        const last = Date.parse(attempt.last);
        if (Number.isFinite(last) && last > now + 86400000) {
          report(`sanity: attempt ${key} last is future-dated: ${attempt.last}`);
        }
      }
    }
  }

  const ok = exitCode === 0;
  const all = [...problems, ...warnings];
  if (json) {
    console.log(JSON.stringify({
      verify: "orchestra-budget",
      ok,
      day: led && led.day,
      problems,
      warnings,
      stateDir: dir || rb.defaultStateDir(),
    }, null, 2));
  } else {
    if (ok) {
      console.log("BUDGET VERIFY: PASS — ledger structure, mirror identity, and reconciliation OK");
    } else {
      console.log(`BUDGET VERIFY: FAIL — ${problems.join("; ")}`);
    }
    warnings.forEach((w) => console.log(`  warn: ${w}`));
  }
  return process.exit(ok ? 0 : exitCode);
}

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] && !argv[0].startsWith("--") ? argv[0] : "status";
  const json = argv.includes("--json");
  const wantCheck = argv.includes("--check"); // read-only validation: ledger parses + sync consistency, no mutation
  const at = parseDate(flag(argv, "at", null));
  const dir = flag(argv, "dir", undefined);
  const poolArg = flag(argv, "pool", null);
  const pool = poolArg && poolArg !== true ? poolArg : undefined;

  // --- read-only --check mode: validate ledger parses + sync consistency, no mutation ---
  if (wantCheck) {
    const problems = [];
    const stateDir = dir || rb.defaultStateDir();
    const ledgerFile = path.join(stateDir, "request-budget.json");

    // 1. ledger must parse (detect corrupt/unparseable ledger that readLedger would fail-open)
    if (fs.existsSync(ledgerFile)) {
      try {
        JSON.parse(fs.readFileSync(ledgerFile, "utf8"));
      } catch {
        problems.push("ledger file is corrupt or unparseable");
      }
    }

    // 2. ledger reads cleanly (fail-open shape)
    const led = rb.readLedger(dir, at);

    // 3. sync consistency vs opencode.db ground truth (read-only count, never mutates)
    const counted = countOpenCodeCalls({ db: flag(argv, "db", undefined) || undefined, at });
    if (counted) {
      for (const [poolKey, n] of Object.entries(counted.byPool)) {
        const ledCalls = (led.pools[poolKey] && led.pools[poolKey].calls) || 0;
        if (Math.abs(n - ledCalls) > 5) {
          problems.push(`pool ${poolKey}: opencode.db=${n} ledger=${ledCalls} (drift > 5)`);
        }
      }
      for (const poolKey of Object.keys(led.pools)) {
        if (!(poolKey in counted.byPool)) {
          const ledCalls = (led.pools[poolKey] && led.pools[poolKey].calls) || 0;
          if (ledCalls > 5) {
            problems.push(`pool ${poolKey}: in ledger (${ledCalls}) but not in opencode.db today`);
          }
        }
      }
    }
    // counted === null (db/sqlite unavailable): ledger-parse result stands; not drift.

    const ok = problems.length === 0;
    if (json) {
      console.log(JSON.stringify({ check: "orchestra-budget", mode: "check", ok, day: led.day, problems, stateDir }, null, 2));
    } else {
      console.log(ok
        ? `BUDGET CHECK: PASS — ledger parses, sync consistent (day ${led.day})`
        : `BUDGET CHECK: FAIL — ${problems.join("; ")}`);
    }
    return process.exit(ok ? 0 : 1);
  }

  // --- read-only --verify mode: full budget hardening gate (never mutates) ---
  if (flag(argv, "verify", false)) {
    return runVerify({ dir, at, json });
  }

  if (cmd === "charge") {
    const n = Number.parseInt(flag(argv, "n", "1"), 10) || 1;
    const st = rb.charge({ dir, pool, model: pool, n, at });
    if (json) return console.log(JSON.stringify(st));
    console.log(`${st.pool}: ${st.used}/${st.cap === null ? "uncapped" : st.cap} today (${st.state})`);
    const line = rb.formatBudgetLine(st);
    if (line) console.log(line);
    return;
  }

  if (cmd === "observe") {
    const message = flag(argv, "message", "") || "";
    const res = rb.observe({ dir, pool, model: pool, message, at });
    if (json) return console.log(JSON.stringify(res));
    console.log(res.latched ? `LATCHED ${res.status.pool} for the rest of ${rb.dayKey(at)}` : `not a quota-day error; pool ${res.status.pool} stays open (${res.status.state})`);
    const line = rb.formatBudgetLine(res.status);
    if (line) console.log(line);
    return process.exit(res.latched ? 2 : 0);
  }

  if (cmd === "check") {
    const agent = flag(argv, "agent", "") || "";
    const task = flag(argv, "task", "") || "";
    const files = String(flag(argv, "files", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
    const sig = rb.workSignature({ agent, task, files });
    const peekOnly = flag(argv, "peek", false);
    let led = rb.readLedger(dir, at);
    // Recording by default: asking "should I dispatch this?" from the conductor
    // means the dispatch is happening, and only a recorded dispatch can later
    // be recognized as the repeat that it is.
    const rec = peekOnly
      ? { ledger: led, ...rb.peekAttempt(led, { sig, at }) }
      : (() => { const r = rb.recordAttempt(led, { sig, at }); return { ledger: r.ledger, seen: r.seen, duplicate: r.duplicate }; })();
    led = rec.ledger;
    rb.saveLedger(dir, led);
    const st = pool ? rb.status(led, { at, pool }) : rb.worstStatus(led, { at });
    if (json) return console.log(JSON.stringify({ sig, seen: rec.seen, duplicate: rec.duplicate, budget: st }));
    console.log(`signature ${sig} seen ${rec.seen}x today${rec.duplicate ? " — DUPLICATE work, do not re-spawn" : ""}`);
    const line = rb.formatBudgetLine(st);
    if (line) console.log(line);
    // True pre-spawn gate: refuse to re-spawn duplicate work AND refuse to
    // spend calls against a latched/exhausted free-pool bucket. Exit codes:
    //   2 = duplicate work, 3 = quota blocked (latched/exhausted), 0 = ok.
    if (rec.duplicate) return process.exit(2);
    if (st.state === "latched" || st.state === "exhausted") {
      console.log("BLOCKED — " + st.state + ": " + rb.formatBudgetLine(st));
      return process.exit(3);
    }
    return process.exit(0);
  }

  if (cmd === "sync-opencode") {
    const res = syncOpenCode({ db: flag(argv, "db", undefined) || undefined, at, dir });
    if (json) return console.log(JSON.stringify(res));
    if (!res.ok) {
      console.log(`skip: ${res.reason}`);
      return process.exit(0);
    }
    console.log(`${res.day}: ${res.total} assistant calls counted from opencode.db`);
    for (const [p, n] of Object.entries(res.byPool).sort((a, b) => b[1] - a[1]).slice(0, 10)) {
      const s = rb.status(rb.readLedger(dir, at), { pool: p, at });
      console.log(`  ${n.toString().padStart(6)} ${p}${s.free ? "  [free]" : ""} -> ${s.state}`);
    }
    return;
  }

  // status (default)
  let led = rb.readLedger(dir, at);
  if (flag(argv, "sync", false)) syncOpenCode({ db: flag(argv, "db", undefined) || undefined, at, dir }), (led = rb.readLedger(dir, at));
  const pools = Object.keys(led.pools);
  const rows = pools.map((p) => rb.status(led, { pool: p, at }));
  if (pool) rows.unshift(rb.status(led, { pool, at }));
  if (json) return console.log(JSON.stringify({ day: led.day, pools: rows, latched: Object.keys(led.latched) }));
  console.log(`request budget for ${led.day} (free-pool cap ${rb.FREE_POOL_DAILY_CALL_CAP}, account-wide free cap ${rb.FREE_POOL_DAILY_ACCOUNT_CAP}, warn at ${Math.round(rb.WARN_RATIO * 100)}%)`);
  if (!rows.length) console.log("  no calls recorded yet today");
  for (const r of rows) {
    const usage = r.cap === null ? `${r.used.toString().padStart(6)}/uncapped` : `${r.used.toString().padStart(6)}/${r.cap}`;
    console.log(`  ${usage} ${r.state.padEnd(9)} ${r.pool}${r.free ? "  [free]" : "  [non-free]"}`);
  }
  const acc = rb.freePoolTotal(led);
  console.log(`  ${acc.used.toString().padStart(6)}/${acc.cap} ${acc.state.padEnd(9)} FREE-POOL ACCOUNT TOTAL (${acc.pools.length} free pools)`);
  const line = rb.formatBudgetLine(rb.worstStatus(led));
  if (line) console.log(line);
}

if (require.main === module) main();

module.exports = { countOpenCodeCalls, syncOpenCode };
