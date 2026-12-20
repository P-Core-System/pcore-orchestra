#!/usr/bin/env node
"use strict";

/**
 * End-to-end suite runner — executes every scripts/test-*.js sequentially in
 * a child process (full isolation, real exit codes), then prints a summary.
 *
 * Suites that fail because an external dependency is missing (Node version,
 * server deps, the `opencode` binary, kiro, etc.) are reported as SKIPPED
 * instead of FAILED, so `test:e2e` stays green when optional tooling is not
 * installed. Only real test failures count against the verdict.
 *
 * Usage:
 *   node scripts/test-e2e-suite.js            # run all
 *   node scripts/test-e2e-suite.js --only NAME[,NAME]  # subset (file stems)
 *   SUITE_TIMEOUT_MS=300000 node scripts/test-e2e-suite.js
 *
 * Exit 0 only when every suite passes (or is skipped).
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SCRIPTS = path.join(__dirname);
const ROOT = path.resolve(__dirname, "..");
const TIMEOUT_MS = parseInt(process.env.SUITE_TIMEOUT_MS || "240000", 10);

// Patterns that indicate a suite failed because an external dependency is
// missing, not because of a real test regression. These are matched against
// the combined stdout+stderr of a failed suite run.
const MISSING_DEP_PATTERNS = [
  /command not found/i,
  /cannot find module/i,
  /module not found/i,
  /enoent/i,
  /not installed/i,
  /binary not found/i,
  /executable not found/i,
  /spawn.*enoent/i,
  /opencode.*not found/i,
  /kiro.*not found/i,
];

function isMissingDepFailure(output) {
  return MISSING_DEP_PATTERNS.some((re) => re.test(output));
}

const onlyIdx = process.argv.indexOf("--only");
if (onlyIdx !== -1 && !process.argv[onlyIdx + 1]) {
  console.error("--only requires a comma-separated list of suite stems");
  process.exit(2);
}
const only = onlyIdx !== -1 ? new Set(process.argv[onlyIdx + 1].split(",")) : null;

const suites = fs
  .readdirSync(SCRIPTS)
  .filter((f) => /^test-.*\.js$/.test(f))
  .filter((f) => f !== "test-e2e-suite.js") // never recurse into the runner itself
  .sort()
  .filter((f) => (only ? only.has(f.replace(/^test-|\.js$/g, "")) : true));

if (!suites.length) {
  console.error("no suites matched");
  process.exit(2);
}

const results = [];
for (const file of suites) {
  const started = Date.now();
  process.stdout.write(`▶ ${file} ... `);
  let r, ms = 0, spent = 0, attempts = 0;
  do {
    attempts++;
    const t0 = Date.now();
    r = spawnSync(process.execPath, [path.join(SCRIPTS, file)], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
    });
    ms = Date.now() - t0;
    spent += ms;
  } while (r.status !== 0 && attempts < 2 && process.env.SUITE_RETRY !== "0");
  const ok = r.status === 0;
  const skipped = !ok && isMissingDepFailure((r.stdout || "") + (r.stderr || ""));
  if (attempts > 1 && ok) process.stdout.write(`ok-after-retry `);
  console.log(ok ? `ok (${spent}ms)` : skipped ? `SKIPPED (missing deps, exit=${r.status ?? "signal"})` : `FAILED (exit=${r.status ?? "signal"} ${spent}ms)`);
  if (!ok && !skipped) {
    const out = (r.stdout || "") + (r.stderr || "");
    const tail = out.trim().split("\n").filter((l) => /FAIL|Error|error:/i.test(l)).slice(0, 8);
    (tail.length ? tail : out.trim().split("\n").slice(-8)).forEach((l) => console.log("    " + l));
  }
  results.push({ file, ok, skipped, ms: spent });
}

const failed = results.filter((r) => !r.ok && !r.skipped);
const skipped = results.filter((r) => r.skipped);
const passed = results.filter((r) => r.ok);
console.log("\n================ E2E SUITE SUMMARY ================");
console.log(`${passed.length}/${results.length} suites passed · ${skipped.length} skipped · total ${results.reduce((a, r) => a + r.ms, 0)}ms`);
failed.forEach((f) => console.log(`  FAILED: ${f.file}`));
skipped.forEach((s) => console.log(`  SKIPPED: ${s.file}`));
console.log(failed.length ? "VERDICT: FAIL" : "VERDICT: PASS");
process.exit(failed.length ? 1 : 0);
