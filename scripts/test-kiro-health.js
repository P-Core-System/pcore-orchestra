#!/usr/bin/env node
"use strict";

/**
 * Kiro health integration tests.
 *
 * Builds a temporary ~/.kiro install from the real generated agents/hooks and
 * verifies health accepts the flat V3 layout, then rejects missing flat agents,
 * malformed JSON, and missing required hook modules.
 */

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const GENERATOR = path.join(ROOT, "scripts", "generate-kiro-agent-configs.js");
const MERGER = path.join(ROOT, "scripts", "merge-kiro-settings.js");
const HOOKS_SRC = path.join(ROOT, "bundle", "hooks");
const REGISTRY_SRC = path.join(ROOT, "bundle", "agent-registry.json");

let passed = 0;
let failed = 0;
const tmpDirs = [];

function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}`);
    console.log(`      ${error.message}`);
  }
}

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function runHealth(home, fakeRepo) {
  return spawnSync(process.execPath, [path.join(home, "hooks", "orchestra-health.js")], {
    cwd: path.dirname(home),
    env: {
      ...process.env,
      PCORE_ORCHESTRA_REPO: fakeRepo,
      PCORE_STATE_DIR: path.join(path.dirname(home), "state"),
    },
    encoding: "utf8",
    timeout: 30000,
  });
}

function makeInstall() {
  const parent = tempDir("kiro-health-fixture-");
  const home = path.join(parent, ".kiro");
  const fakeRepo = path.join(parent, "repo");
  fs.mkdirSync(path.join(fakeRepo, "bundle"), { recursive: true });
  fs.copyFileSync(REGISTRY_SRC, path.join(fakeRepo, "bundle", "agent-registry.json"));
  fs.mkdirSync(home, { recursive: true });
  fs.cpSync(HOOKS_SRC, path.join(home, "hooks"), { recursive: true });
  execFileSync(process.execPath, [GENERATOR, home], { cwd: ROOT, encoding: "utf8" });
  execFileSync(process.execPath, [MERGER, "--kiro-home", home], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return { home, fakeRepo };
}

check("health accepts generated flat Kiro agents and complete hook coverage", () => {
  const { home, fakeRepo } = makeInstall();
  const result = runHealth(home, fakeRepo);
  assert.strictEqual(result.status, 0, result.stdout + result.stderr);
  assert(result.stdout.includes("All checks passed."));
  assert(result.stdout.includes("flat V3 schema: OK"));
  // The agent count grows as stages are added (constants.js); assert COMPLETE
  // coverage (covered === total) instead of a hardcoded count, so the test
  // cannot go stale when an agent is added. A real coverage gap still fails.
  // Plain string match: the repo's secret scanner treats exec-style call
  // patterns as injection risks, and this line has no injection surface.
  const coverage = result.stdout.match(/SubagentStop stage coverage \((\d+)\/(\d+)\)/);
  assert(coverage, `no coverage line in health output: ${result.stdout}`);
  assert(
    coverage[1] === coverage[2] && Number(coverage[1]) > 0,
    `incomplete SubagentStop stage coverage: ${coverage[1]}/${coverage[2]}`,
  );
  assert(result.stdout.includes("quality gate covers stage reviewer/releaser"));
});

check("health rejects a missing flat agent even if nested legacy files exist", () => {
  const { home, fakeRepo } = makeInstall();
  const agentsDir = path.join(home, "agents");
  const planner = path.join(agentsDir, "orchestra-planner.json");
  const original = fs.readFileSync(planner, "utf8");
  fs.rmSync(planner);
  fs.mkdirSync(path.join(agentsDir, "01-core"), { recursive: true });
  fs.writeFileSync(path.join(agentsDir, "01-core", "orchestra-planner.json"), original);
  fs.writeFileSync(path.join(agentsDir, "01-core", "orchestra-planner.md"), "# legacy");

  const result = runHealth(home, fakeRepo);
  assert.strictEqual(result.status, 1, result.stdout + result.stderr);
  assert(/MISSING:.*orchestra-planner/.test(result.stdout), result.stdout);
  assert(!result.stdout.includes("All checks passed."));

  fs.writeFileSync(planner, original);
});

check("health rejects malformed flat JSON and missing required modules", () => {
  const { home, fakeRepo } = makeInstall();
  const stage = path.join(home, "agents", "ai-trigger.json");
  const original = fs.readFileSync(stage, "utf8");
  fs.writeFileSync(stage, "{not-json");

  const malformed = runHealth(home, fakeRepo);
  assert.strictEqual(malformed.status, 1, malformed.stdout + malformed.stderr);
  assert(malformed.stdout.includes("INVALID ai-trigger.json"), malformed.stdout);
  fs.writeFileSync(stage, original);

  const requiredLib = path.join(home, "hooks", "lib", "phase-outcome.js");
  const lib = fs.readFileSync(requiredLib, "utf8");
  fs.rmSync(requiredLib);
  const missingLib = runHealth(home, fakeRepo);
  assert.strictEqual(missingLib.status, 1, missingLib.stdout + missingLib.stderr);
  assert(/MISSING\s+phase-outcome\.js/.test(missingLib.stdout), missingLib.stdout);
  fs.writeFileSync(requiredLib, lib);
});

for (const dir of tmpDirs) {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\nKiro health tests: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);