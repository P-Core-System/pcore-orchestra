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
const DB = path.join(SANDBOX, "opencode.db");
const AT = new Date("2026-12-29T12:00:00.000Z");
const BIG_PICKLE = "opencode/big-pickle";
const BIG_PICKLE_FAST = `${BIG_PICKLE}#fast`;
const MIMO = "opencode/mimo-v2.6-flash-free";
const MIMO_FAST = `${MIMO}#fast`;
const NVIDIA = "nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b";
const KIRO = "kiro/gpt-5.6-sol-high";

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
  try { fs.rmSync(DB, { force: true }); } catch {}
  // clear any corrupt siblings
  for (const f of fs.readdirSync(SANDBOX)) {
    if (f.startsWith("request-budget.json.corrupt-")) fs.rmSync(path.join(SANDBOX, f), { force: true });
  }
}

function sqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function createDatabase(rows) {
  const start = Date.parse("2026-12-29T00:00:00.000Z");
  const statements = [
    "CREATE TABLE session_message (type TEXT, time_created INTEGER, data TEXT);",
  ];
  rows.forEach((row, index) => {
    const data = JSON.stringify({ model: { providerID: row.provider, id: row.id } });
    statements.push(
      `WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<${row.count}) ` +
      `INSERT INTO session_message SELECT 'assistant', ${start + index}, ${sqlString(data)} FROM n;`
    );
  });
  const result = spawnSync("sqlite3", [DB], { input: statements.join("\n"), encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || "sqlite fixture creation failed");
}

function writeLedger(pools, extra = {}) {
  fs.writeFileSync(LEDGER, JSON.stringify({
    version: 1,
    day: "2026-12-29",
    pools,
    attempts: extra.attempts || {},
    latched: extra.latched || {},
    ...(extra.rootMetadata ? { metadata: extra.rootMetadata } : {}),
  }, null, 2));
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
const unavailableDb = path.join(SANDBOX, "missing-opencode.db");
const v = runBudget(["--verify", "--db", unavailableDb, "--at", AT.toISOString()]);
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
  const vl = rb.verifyLedger(SANDBOX, AT);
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

if (rb) {
  const capped = rb.chargeCall(rb.emptyLedger(AT), { pool: BIG_PICKLE_FAST, n: 600, at: AT });
  check("big-pickle variants retain the 600-call pool cap",
    rb.canDispatch(capped, { pool: BIG_PICKLE, at: AT }).allowed === false);
  const accountCapped = rb.chargeCall(capped, { pool: "opencode/mimo-v2.6-flash-free", n: 600, at: AT });
  check("big-pickle retains the 1200-call free-account cap",
    rb.canDispatch(accountCapped, { pool: BIG_PICKLE, at: AT }).budget.account.used === 1200);
  for (const pool of [NVIDIA, KIRO]) {
    const uncapped = rb.chargeCall(rb.emptyLedger(AT), { pool, n: 601, at: AT });
    const decision = rb.canDispatch(uncapped, { pool, at: AT });
    check(`${pool.split("/")[0]} remains observed and uncapped`,
      decision.allowed === true && decision.budget.cap === null && decision.budget.used === 601);
  }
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

// sync-opencode canonical ground truth (hermetic SQLite fixture)
let sqliteAvailable = true;
try {
  execFileSync("sqlite3", ["--version"], { encoding: "utf8", stdio: "pipe" });
} catch {
  sqliteAvailable = false;
}
if (!sqliteAvailable) {
  check("sync-opencode ground truth (sqlite3 unavailable -> skip)", true, "skipped: sqlite3 not present");
} else {
  resetSandbox();
  createDatabase([
    { provider: "opencode", id: "big-pickle", count: 300 },
    { provider: "opencode", id: "big-pickle#fast", count: 300 },
  ]);
  writeLedger({
    [BIG_PICKLE]: { calls: 300, tokens: 10, cost: 1, metadata: { base: true } },
    [BIG_PICKLE_FAST]: { calls: 300, tokens: 20, cost: 2, metadata: { variant: true }, aliasNote: "keep" },
  });

  const budget = require(path.join(ROOT, "scripts/orchestra-budget.js"));
  const counted = budget.countOpenCodeCalls({ db: DB, at: AT });
  check("base + variant DB rows aggregate once under the canonical pool",
    counted && counted.total === 600 && counted.byPool[BIG_PICKLE] === 600 && Object.keys(counted.byPool).length === 1,
    JSON.stringify(counted));

  const sync = runBudget(["sync-opencode", "--db", DB, "--at", AT.toISOString()]);
  const synced = requireLedger();
  check("300 base + 300 legacy variant syncs to DB ground truth 600, not 900",
    sync.status === 0 && synced && synced.pools[BIG_PICKLE].calls === 600,
    `status=${sync.status} ledger=${JSON.stringify(synced && synced.pools)}`);
  check("sync removes the redundant alias and preserves accounting metadata",
    synced && !synced.pools[BIG_PICKLE_FAST]
      && synced.pools[BIG_PICKLE].tokens === 30
      && synced.pools[BIG_PICKLE].cost === 3
      && synced.pools[BIG_PICKLE].metadata.base === true
      && synced.pools[BIG_PICKLE].metadata.variant === true
      && synced.pools[BIG_PICKLE].aliasNote === "keep");

  const once = fs.readFileSync(LEDGER);
  const syncAgain = runBudget(["sync-opencode", "--db", DB, "--at", AT.toISOString()]);
  const twice = fs.readFileSync(LEDGER);
  check("repeated sync is byte-idempotent",
    syncAgain.status === 0 && Buffer.compare(once, twice) === 0,
    `status=${syncAgain.status}`);

  fs.rmSync(DB, { force: true });
  createDatabase([
    { provider: "opencode", id: "big-pickle", count: 6 },
    { provider: "opencode", id: "big-pickle#fast", count: 4 },
    { provider: "nvidia", id: "nvidia/nemotron-3.5-super-vl-120b-a12b", count: 8 },
    { provider: "kiro", id: "gpt-5.6-sol-high", count: 9 },
  ]);
  const mixedAttempt = { count: 2, last: "2026-12-29", metadata: { owner: "mixed" } };
  const mixedLatch = { at: AT.toISOString(), reason: "keep mixed latch", metadata: { source: "mixed" } };
  writeLedger({
    [BIG_PICKLE]: { calls: 4, tokens: 1, cost: 1, metadata: { base: true } },
    [BIG_PICKLE_FAST]: { calls: 6, tokens: 2, cost: 2, metadata: { variant: true } },
    [MIMO]: { calls: 40, tokens: 3, cost: 3, metadata: { base: true } },
    [MIMO_FAST]: { calls: 60, tokens: 4, cost: 4, metadata: { variant: true }, aliasNote: "keep-mimo" },
    [NVIDIA]: { calls: 701, tokens: 30, cost: 3, metadata: { scope: "manual-nvidia" } },
    [KIRO]: { calls: 702, tokens: 40, cost: 4, metadata: { scope: "manual-kiro" } },
  }, {
    attempts: { "mixed-attempt": mixedAttempt },
    latched: { [MIMO_FAST]: mixedLatch },
    rootMetadata: { owner: "mixed-fixture" },
  });
  const mixedCount = budget.countOpenCodeCalls({ db: DB, at: AT });
  check("database truth is scoped to canonical opencode pools",
    mixedCount && mixedCount.total === 10 && mixedCount.byPool[BIG_PICKLE] === 10
      && Object.keys(mixedCount.byPool).join() === BIG_PICKLE,
    JSON.stringify(mixedCount));
  const mixedBefore = runBudget(["--check", "--db", DB, "--at", AT.toISOString()]);
  check("mixed truth detects a disappeared canonical pool before sync",
    mixedBefore.status === 1 && /mimo-v2\.6-flash-free.*in ledger \(100\).*not in opencode\.db today/.test(mixedBefore.stdout),
    mixedBefore.stdout.trim());

  const mixedSync = runBudget(["sync-opencode", "--db", DB, "--at", AT.toISOString()]);
  const mixed = requireLedger();
  check("mixed sync owns present and disappeared canonical pools",
    mixedSync.status === 0 && mixed.pools[BIG_PICKLE].calls === 10
      && mixed.pools[MIMO].calls === 0
      && !mixed.pools[BIG_PICKLE_FAST] && !mixed.pools[MIMO_FAST],
    JSON.stringify(mixed && mixed.pools));
  check("mixed sync preserves aliases' metadata and all non-call state",
    mixed.pools[BIG_PICKLE].tokens === 3 && mixed.pools[BIG_PICKLE].cost === 3
      && mixed.pools[BIG_PICKLE].metadata.base && mixed.pools[BIG_PICKLE].metadata.variant
      && mixed.pools[MIMO].tokens === 7 && mixed.pools[MIMO].cost === 7
      && mixed.pools[MIMO].metadata.base && mixed.pools[MIMO].metadata.variant
      && mixed.pools[MIMO].aliasNote === "keep-mimo"
      && JSON.stringify(mixed.attempts["mixed-attempt"]) === JSON.stringify(mixedAttempt)
      && JSON.stringify(mixed.latched[MIMO_FAST]) === JSON.stringify(mixedLatch)
      && mixed.metadata.owner === "mixed-fixture",
    JSON.stringify(mixed));
  check("mixed sync preserves unrelated manual scopes despite database rows",
    mixed.pools[NVIDIA].calls === 701 && mixed.pools[NVIDIA].metadata.scope === "manual-nvidia"
      && mixed.pools[KIRO].calls === 702 && mixed.pools[KIRO].metadata.scope === "manual-kiro",
    JSON.stringify(mixed.pools));
  const mixedCheck = runBudget(["--check", "--db", DB, "--at", AT.toISOString()]);
  const mixedVerify = runBudget(["--verify", "--db", DB, "--at", AT.toISOString()]);
  check("mixed present/disappeared projection passes check after sync",
    mixedCheck.status === 0, mixedCheck.stdout.trim());
  check("mixed present/disappeared projection passes verify after sync",
    mixedVerify.status === 0 && !/warn: reconcile:/.test(mixedVerify.stdout), mixedVerify.stdout.trim());
  const mixedOnce = fs.readFileSync(LEDGER);
  const mixedSyncAgain = runBudget(["sync-opencode", "--db", DB, "--at", AT.toISOString()]);
  check("repeated mixed sync is byte-idempotent",
    mixedSyncAgain.status === 0 && Buffer.compare(mixedOnce, fs.readFileSync(LEDGER)) === 0,
    mixedSyncAgain.stdout.trim());

  const attempt = { count: 2, last: "2026-12-29", metadata: { owner: "manual" } };
  const latch = { at: AT.toISOString(), reason: "keep latch", metadata: { source: "manual" } };
  writeLedger({
    [BIG_PICKLE]: { calls: 300, tokens: 10, cost: 1, metadata: { base: true, nested: { left: 1 } } },
    [BIG_PICKLE_FAST]: { calls: 300, tokens: 20, cost: 2, metadata: { variant: true, nested: { right: 2 } }, aliasNote: "keep" },
    [NVIDIA]: { calls: 701, tokens: 30, cost: 3, metadata: { scope: "manual-nvidia" } },
    [KIRO]: { calls: 702, tokens: 40, cost: 4, metadata: { scope: "manual-kiro" } },
  }, {
    attempts: { "attempt-signature": attempt },
    latched: { [BIG_PICKLE_FAST]: latch },
    rootMetadata: { owner: "fixture", nested: { keep: true } },
  });
  fs.rmSync(DB, { force: true });
  createDatabase([]);

  const emptyCount = budget.countOpenCodeCalls({ db: DB, at: AT });
  check("successful SQLite with empty stdout is valid zero truth",
    emptyCount && emptyCount.total === 0 && emptyCount.day === "2026-12-29"
      && Object.keys(emptyCount.byPool).length === 0,
    JSON.stringify(emptyCount));

  const beforeEmptySync = fs.readFileSync(LEDGER);
  const unavailableCheckBeforeSync = runBudget([
    "--check", "--db", path.join(SANDBOX, "not-present.db"), "--at", AT.toISOString(),
  ]);
  const unavailableVerifyBeforeSync = runBudget([
    "--verify", "--db", path.join(SANDBOX, "not-present.db"), "--at", AT.toISOString(),
  ]);
  const emptyDriftCheck = runBudget(["--check", "--db", DB, "--at", AT.toISOString()]);
  const emptyDriftVerify = runBudget(["--verify", "--db", DB, "--at", AT.toISOString()]);
  check("check treats unavailable DB as unavailable rather than zero truth",
    unavailableCheckBeforeSync.status === 0, unavailableCheckBeforeSync.stdout.trim());
  check("verify reports unavailable DB instead of zero-truth drift",
    unavailableVerifyBeforeSync.status === 0
      && /reconcile: skipped.*unavailable/.test(unavailableVerifyBeforeSync.stdout)
      && !/in ledger \(600\)/.test(unavailableVerifyBeforeSync.stdout),
    unavailableVerifyBeforeSync.stdout.trim());
  check("valid empty DB truth detects stale canonical OpenCode calls",
    emptyDriftCheck.status === 1 && /in ledger \(600\) but not in opencode\.db today/.test(emptyDriftCheck.stdout),
    emptyDriftCheck.stdout.trim());
  check("verify warns for valid empty truth instead of reporting DB unavailable",
    emptyDriftVerify.status === 0
      && /warn: reconcile:.*in ledger \(600\) but not in opencode\.db today/.test(emptyDriftVerify.stdout)
      && !/reconcile: skipped/.test(emptyDriftVerify.stdout),
    emptyDriftVerify.stdout.trim());
  check("empty-truth check and verify remain byte-read-only",
    Buffer.compare(beforeEmptySync, fs.readFileSync(LEDGER)) === 0);

  const emptySync = runBudget(["sync-opencode", "--db", DB, "--at", AT.toISOString()]);
  const emptied = requireLedger();
  check("nonempty to empty sync reconciles canonical OpenCode calls to zero",
    emptySync.status === 0 && /0 assistant calls counted/.test(emptySync.stdout)
      && emptied.pools[BIG_PICKLE].calls === 0 && !emptied.pools[BIG_PICKLE_FAST],
    `status=${emptySync.status} ledger=${JSON.stringify(emptied && emptied.pools)}`);
  check("empty sync preserves tokens, cost, merged metadata, attempts, latches, and root metadata",
    emptied.pools[BIG_PICKLE].tokens === 30
      && emptied.pools[BIG_PICKLE].cost === 3
      && emptied.pools[BIG_PICKLE].metadata.base === true
      && emptied.pools[BIG_PICKLE].metadata.variant === true
      && emptied.pools[BIG_PICKLE].metadata.nested.left === 1
      && emptied.pools[BIG_PICKLE].metadata.nested.right === 2
      && emptied.pools[BIG_PICKLE].aliasNote === "keep"
      && JSON.stringify(emptied.attempts["attempt-signature"]) === JSON.stringify(attempt)
      && JSON.stringify(emptied.latched[BIG_PICKLE_FAST]) === JSON.stringify(latch)
      && emptied.metadata.owner === "fixture" && emptied.metadata.nested.keep === true,
    JSON.stringify(emptied));
  check("empty sync does not change unrelated manual NVIDIA or Kiro scopes",
    emptied.pools[NVIDIA].calls === 701 && emptied.pools[NVIDIA].tokens === 30
      && emptied.pools[NVIDIA].cost === 3 && emptied.pools[NVIDIA].metadata.scope === "manual-nvidia"
      && emptied.pools[KIRO].calls === 702 && emptied.pools[KIRO].tokens === 40
      && emptied.pools[KIRO].cost === 4 && emptied.pools[KIRO].metadata.scope === "manual-kiro",
    JSON.stringify(emptied.pools));

  const emptyOnce = fs.readFileSync(LEDGER);
  const emptySyncAgain = runBudget(["sync-opencode", "--db", DB, "--at", AT.toISOString()]);
  const emptyTwice = fs.readFileSync(LEDGER);
  check("repeated zero sync is byte-idempotent",
    emptySyncAgain.status === 0 && Buffer.compare(emptyOnce, emptyTwice) === 0,
    `status=${emptySyncAgain.status}`);
  const emptyCheckAfterSync = runBudget(["--check", "--db", DB, "--at", AT.toISOString()]);
  const emptyVerifyAfterSync = runBudget(["--verify", "--db", DB, "--at", AT.toISOString()]);
  check("check accepts zero-synced truth without false drift from manual scopes",
    emptyCheckAfterSync.status === 0, emptyCheckAfterSync.stdout.trim());
  check("verify accepts zero-synced truth without false drift or unavailable warning",
    emptyVerifyAfterSync.status === 0
      && !/drift|missing from ledger|not in opencode\.db|reconcile: skipped/.test(emptyVerifyAfterSync.stdout),
    emptyVerifyAfterSync.stdout.trim());

  const beforeUnavailable = fs.readFileSync(LEDGER);
  const missingDb = path.join(SANDBOX, "missing-opencode.db");
  const missingDbCount = budget.countOpenCodeCalls({ db: missingDb, at: AT });
  const missingDbSync = runBudget(["sync-opencode", "--db", missingDb, "--at", AT.toISOString()]);
  check("missing DB remains unavailable rather than valid empty truth",
    missingDbCount === null && missingDbSync.status === 0 && /skip:.*unavailable/.test(missingDbSync.stdout));
  check("missing DB sync does not mutate the ledger",
    Buffer.compare(beforeUnavailable, fs.readFileSync(LEDGER)) === 0);

  const noSqlitePath = path.join(SANDBOX, "no-sqlite-bin");
  fs.mkdirSync(noSqlitePath, { recursive: true });
  const sqliteMissingSync = runBudget(
    ["sync-opencode", "--db", DB, "--at", AT.toISOString()],
    { PATH: noSqlitePath }
  );
  const sqliteMissingVerify = runBudget(
    ["--verify", "--db", DB, "--at", AT.toISOString()],
    { PATH: noSqlitePath }
  );
  const sqliteMissingCheck = runBudget(
    ["--check", "--db", DB, "--at", AT.toISOString()],
    { PATH: noSqlitePath }
  );
  check("unavailable sqlite remains a skipped sync and preserves bytes",
    sqliteMissingSync.status === 0 && /skip:.*unavailable/.test(sqliteMissingSync.stdout)
      && Buffer.compare(beforeUnavailable, fs.readFileSync(LEDGER)) === 0,
    sqliteMissingSync.stdout.trim());
  check("check skips unavailable sqlite without false drift or writes",
    sqliteMissingCheck.status === 0 && Buffer.compare(beforeUnavailable, fs.readFileSync(LEDGER)) === 0,
    sqliteMissingCheck.stdout.trim());
  check("verify identifies unavailable sqlite and remains read-only",
    sqliteMissingVerify.status === 0 && /reconcile: skipped.*unavailable/.test(sqliteMissingVerify.stdout)
      && Buffer.compare(beforeUnavailable, fs.readFileSync(LEDGER)) === 0,
    sqliteMissingVerify.stdout.trim());

  fs.rmSync(DB, { force: true });
  createDatabase([
    { provider: "opencode", id: "big-pickle", count: 300 },
    { provider: "opencode", id: "big-pickle#fast", count: 300 },
  ]);
  writeLedger({
    [BIG_PICKLE]: { calls: 250, tokens: 0, cost: 0 },
    [BIG_PICKLE_FAST]: { calls: 350, tokens: 0, cost: 0 },
  });
  const aliasesBefore = fs.readFileSync(LEDGER);
  const aliasCheck = runBudget(["--check", "--db", DB, "--at", AT.toISOString()]);
  const aliasVerify = runBudget(["--verify", "--db", DB, "--at", AT.toISOString()]);
  const aliasesAfter = fs.readFileSync(LEDGER);
  check("read-only check accepts an equivalent normalized alias distribution",
    aliasCheck.status === 0, aliasCheck.stdout.trim());
  check("read-only verify accepts an equivalent normalized alias distribution",
    aliasVerify.status === 0 && !/drift|missing from ledger|not in opencode\.db/.test(aliasVerify.stdout),
    aliasVerify.stdout.trim());
  check("check and verify leave alias rows byte-identical",
    Buffer.compare(aliasesBefore, aliasesAfter) === 0);

  writeLedger({
    [BIG_PICKLE]: { calls: 300, tokens: 0, cost: 0 },
    [BIG_PICKLE_FAST]: { calls: 294, tokens: 0, cost: 0 },
  });
  const driftCheck = runBudget(["--check", "--db", DB, "--at", AT.toISOString()]);
  const driftVerify = runBudget(["--verify", "--db", DB, "--at", AT.toISOString()]);
  check("actual normalized drift greater than five fails check",
    driftCheck.status === 1 && /opencode\.db=600 ledger=594/.test(driftCheck.stdout),
    driftCheck.stdout.trim());
  check("actual normalized drift greater than five warns in verify",
    driftVerify.status === 0 && /warn: reconcile:.*opencode\.db=600 ledger=594/.test(driftVerify.stdout),
    driftVerify.stdout.trim());

  fs.rmSync(DB, { force: true });
  createDatabase([
    { provider: "opencode", id: "big-pickle", count: 300 },
    { provider: "opencode", id: "big-pickle#fast", count: 300 },
    { provider: "opencode", id: "mimo-v2.6-flash-free", count: 6 },
  ]);
  writeLedger({ [BIG_PICKLE]: { calls: 600, tokens: 0, cost: 0 } });
  const missingCheck = runBudget(["--check", "--db", DB, "--at", AT.toISOString()]);
  const missingVerify = runBudget(["--verify", "--db", DB, "--at", AT.toISOString()]);
  check("missing normalized pool greater than five fails check",
    missingCheck.status === 1 && /mimo-v2\.6-flash-free.*missing from ledger/.test(missingCheck.stdout),
    missingCheck.stdout.trim());
  check("missing normalized pool greater than five warns in verify",
    missingVerify.status === 0 && /warn: reconcile:.*mimo-v2\.6-flash-free.*missing from ledger/.test(missingVerify.stdout),
    missingVerify.stdout.trim());

  resetSandbox();
  const cappedRows = Array.from({ length: 35 }, (_, i) => ({
    provider: "opencode",
    id: `cap-${String(i).padStart(2, "0")}-free`,
    count: i + 10,
  }));
  createDatabase(cappedRows);
  writeLedger({});
  const cappedSync = runBudget(["sync-opencode", "--db", DB, "--at", AT.toISOString()]);
  const cappedLedger = requireLedger();
  const cappedKeys = Object.keys(cappedLedger.pools).sort();
  check("33+ database pools sync to the shared 32-pool projection",
    cappedSync.status === 0 && cappedKeys.length === rb.MAX_TRACKED_POOLS
      && !cappedLedger.pools["opencode/cap-00-free"]
      && !cappedLedger.pools["opencode/cap-01-free"]
      && !cappedLedger.pools["opencode/cap-02-free"]
      && cappedLedger.pools["opencode/cap-03-free"].calls === 13
      && cappedLedger.pools["opencode/cap-34-free"].calls === 44,
    JSON.stringify(cappedKeys));
  const cappedValidation = rb.verifyLedger(SANDBOX, AT);
  check("capped sync output passes verifyLedger",
    cappedValidation.ok === true, JSON.stringify(cappedValidation.problems));
  const cappedCheck = runBudget(["--check", "--db", DB, "--at", AT.toISOString()]);
  const cappedVerify = runBudget(["--verify", "--db", DB, "--at", AT.toISOString()]);
  check("check accepts the capped database projection without false missing pools",
    cappedCheck.status === 0 && !/missing|drift|excluded/.test(cappedCheck.stdout), cappedCheck.stdout.trim());
  check("verify accepts the capped database projection without false warnings",
    cappedVerify.status === 0 && !/warn: reconcile:|missing|drift|excluded/.test(cappedVerify.stdout), cappedVerify.stdout.trim());
  const cappedOnce = fs.readFileSync(LEDGER);
  const cappedSyncAgain = runBudget(["sync-opencode", "--db", DB, "--at", AT.toISOString()]);
  check("repeated capped sync is byte-idempotent",
    cappedSyncAgain.status === 0 && Buffer.compare(cappedOnce, fs.readFileSync(LEDGER)) === 0,
    cappedSyncAgain.stdout.trim());

  const retainedDrift = requireLedger();
  retainedDrift.pools["opencode/cap-34-free"].calls -= 6;
  fs.writeFileSync(LEDGER, JSON.stringify(retainedDrift, null, 2));
  const retainedDriftCheck = runBudget(["--check", "--db", DB, "--at", AT.toISOString()]);
  const retainedDriftVerify = runBudget(["--verify", "--db", DB, "--at", AT.toISOString()]);
  check("check still detects real drift in a retained capped pool",
    retainedDriftCheck.status === 1 && /cap-34-free.*opencode\.db=44 ledger=38/.test(retainedDriftCheck.stdout),
    retainedDriftCheck.stdout.trim());
  check("verify still warns on real drift in a retained capped pool",
    retainedDriftVerify.status === 0 && /warn: reconcile:.*cap-34-free.*opencode\.db=44 ledger=38/.test(retainedDriftVerify.stdout),
    retainedDriftVerify.stdout.trim());
}

// ---------------------------------------------------------------- summary
console.log("");
console.log(`=== budget-hardening contract: ${passes} pass, ${fails} fail ===`);
process.exit(fails === 0 ? 0 : 1);

if (require.main === module) { /* main runs at load */ }
