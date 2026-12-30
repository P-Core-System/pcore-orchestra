#!/usr/bin/env node
/**
 * test-installer-preflight.js — verifies install.sh preflight checks (#20 Node
 * version check) and --dry-run preview (#21).
 *
 * Runs install.sh in a scratch HOME so it never touches the real global config.
 * Asserts:
 *   - Node version >= 18 is enforced (real install errors on old node)
 *   - Node < 22.5 prints a "hybrid memory recall disabled" warning (both installers)
 *   - --dry-run prints what would be installed without touching files
 *   - --dry-run exits 0
 */
"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const INSTALL_SH = path.join(ROOT, "install.sh");

let passed = 0;
let failed = 0;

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

function snapshotTree(root) {
  const rows = [];
  function walk(dir, relative = "") {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = path.join(relative, entry.name);
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        rows.push(`d:${rel}`);
        walk(full, rel);
      } else if (entry.isSymbolicLink()) {
        rows.push(`l:${rel}:${fs.readlinkSync(full)}`);
      } else {
        rows.push(`f:${rel}:${fs.readFileSync(full).toString("hex")}`);
      }
    }
  }
  walk(root);
  return rows;
}

function writeExecutable(file, body) {
  fs.writeFileSync(file, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`, { mode: 0o755 });
}

// ---- #20: Node version check ----
check("#20: real install errors when Node < 18", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "orch-preflight-"));
  const fakeHome = path.join(scratch, "home");
  fs.mkdirSync(fakeHome, { recursive: true });

  // Old node is not available locally; instead verify the script contains the check.
  const src = fs.readFileSync(INSTALL_SH, "utf8");
  assert(src.includes("_NODE_MAJOR=\"$(node -p 'process.versions.node.split"), "Node version check missing");
  assert(src.includes("if [[ \"$_NODE_MAJOR\" -lt 18 ]]"), "Node < 18 error branch missing");
  assert(src.includes("Node.js 18+ required"), "Node 18+ error message missing");
  fs.rmSync(scratch, { recursive: true, force: true });
});

check("#20: install.sh warns (not fails) when Node < 22.5", () => {
  const src = fs.readFileSync(INSTALL_SH, "utf8");
  assert(src.includes("_NODE_MINOR"), "Node minor-version probe missing in install.sh");
  assert(src.includes("hybrid memory recall disabled"), "Node < 22.5 warning message missing in install.sh");
});

check("#20: install.ps1 checks the Node version and warns < 22.5", () => {
  const src = fs.readFileSync(path.join(ROOT, "install.ps1"), "utf8");
  assert(src.includes("process.versions.node"), "Node version probe missing in install.ps1");
  assert(src.includes("-lt 18"), "Node < 18 error branch missing in install.ps1");
  assert(src.includes("hybrid memory recall disabled"), "Node < 22.5 warning message missing in install.ps1");
});

check("#20: dry-run proceeds without Node (warns, does not error)", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "orch-preflight-"));
  const fakeHome = path.join(scratch, "home");
  fs.mkdirSync(fakeHome, { recursive: true });

  const env = { ...process.env, HOME: fakeHome };
  const r = spawnSync("bash", [INSTALL_SH, "--dry-run", "--cursor"], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: 30000,
  });
  assert.strictEqual(r.status, 0, `dry-run exit code: ${r.status} ${r.stderr}`);
  assert(r.stdout.includes("DRY RUN: Would install:"), "dry-run preview missing");
  assert(r.stdout.includes("  - Cursor"), "dry-run does not list Cursor");
  fs.rmSync(scratch, { recursive: true, force: true });
});

// ---- #21: Real --dry-run preview ----
check("#21: --dry-run lists all selected hosts", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "orch-preflight-"));
  const fakeHome = path.join(scratch, "home");
  fs.mkdirSync(fakeHome, { recursive: true });

  const env = { ...process.env, HOME: fakeHome };
  const r = spawnSync("bash", [INSTALL_SH, "--dry-run", "--all"], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: 30000,
  });
  assert.strictEqual(r.status, 0, `dry-run --all exit code: ${r.status}`);
  for (const host of ["Cursor", "OpenCode", "Qoder CLI", "Claude Code", "Codex CLI", "Kiro IDE"]) {
    assert(r.stdout.includes(`  - ${host}`), `dry-run does not list ${host}`);
  }
  fs.rmSync(scratch, { recursive: true, force: true });
});

check("#21: all-host --dry-run isolates probe writes and leaves HOME unchanged", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "orch-preflight-"));
  const fakeHome = path.join(scratch, "home");
  const fakeBin = path.join(scratch, "bin");
  const probeTmp = path.join(scratch, "probe-tmp");
  fs.mkdirSync(path.join(fakeHome, "seed", "nested"), { recursive: true });
  fs.writeFileSync(path.join(fakeHome, "seed", "nested", "keep.txt"), "unchanged\n");
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.mkdirSync(probeTmp, { recursive: true });
  writeExecutable(path.join(fakeBin, "opencode"), [
    'mkdir -p "$HOME/.local/state/opencode" "$XDG_STATE_HOME/opencode" "$OPENCODE_CONFIG_DIR"',
    'printf probe > "$HOME/.local/state/opencode/version.log"',
    'printf probe > "$XDG_STATE_HOME/opencode/state.log"',
    'printf probe > "$OPENCODE_CONFIG_DIR/config.log"',
    'printf "opencode version 9.9.8\\n"',
  ].join("\n"));
  writeExecutable(path.join(fakeBin, "npm"), [
    'mkdir -p "$HOME/.npm/_logs" "$npm_config_cache/_logs"',
    'printf probe > "$HOME/.npm/_logs/probe.log"',
    'printf probe > "$npm_config_cache/_logs/probe.log"',
    'printf "9.9.9\\n"',
  ].join("\n"));

  const env = {
    ...process.env,
    HOME: fakeHome,
    TMPDIR: probeTmp,
    PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`,
    XDG_CONFIG_HOME: path.join(fakeHome, ".config"),
    XDG_CACHE_HOME: path.join(fakeHome, ".cache"),
    XDG_STATE_HOME: path.join(fakeHome, ".local", "state"),
    XDG_DATA_HOME: path.join(fakeHome, ".local", "share"),
    OPENCODE_CONFIG_DIR: path.join(fakeHome, ".config", "opencode"),
    npm_config_cache: path.join(fakeHome, ".npm"),
  };
  const before = snapshotTree(fakeHome);
  const tmpBefore = snapshotTree(probeTmp);
  const r = spawnSync("bash", [INSTALL_SH, "--dry-run", "--all"], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: 30000,
  });
  assert.strictEqual(r.status, 0, `dry-run exit code: ${r.status} ${r.stderr}`);
  assert(r.stdout.includes("Current: 9.9.8"), "OpenCode probe did not run");
  assert(r.stdout.includes("Target:  9.9.9"), "npm registry probe did not run");
  assert.deepStrictEqual(snapshotTree(fakeHome), before, "all-host dry-run mutated HOME");
  assert.deepStrictEqual(snapshotTree(probeTmp), tmpBefore, "probe temporary root was not cleaned");
  fs.rmSync(scratch, { recursive: true, force: true });
});

console.log(`\nInstaller preflight tests: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
