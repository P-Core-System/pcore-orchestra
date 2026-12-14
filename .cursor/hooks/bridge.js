#!/usr/bin/env node
"use strict";
/** Bridge: run a global ~/.cursor/hooks script from a project .cursor/hooks.json */
const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { warn, error: logError } = require("../bundle/hooks/lib/structured-logger.js");

const scriptName = process.argv[2];
if (!scriptName) {
  process.stdout.write("{}");
  process.exit(0);
}

// S-01: Reject any scriptName with path separators or traversal (.., /, \).
// Only bare script filenames (e.g. orchestra-subagent-stop.js) are allowed.
const basename = path.basename(scriptName);
if (basename !== scriptName || scriptName.includes("..") || scriptName.includes("/") || scriptName.includes("\\")) {
  process.stdout.write("{}");
  process.exit(0);
}

const ALLOWED_SCRIPTS = new Set([
  "orchestra-subagent-stop.js",
  "orchestra-lifecycle.js",
  "orchestra-memory.js",
  "orchestra-quality-gate.js",
  "orchestra-stop.js",
  "orchestra-heartbeat.js",
  "orchestra-enable.js",
  "orchestra-prompt.js",
  "orchestra-session-start.js",
]);
if (!ALLOWED_SCRIPTS.has(scriptName)) {
  process.stdout.write("{}");
  process.exit(0);
}


const home = process.env.USERPROFILE || process.env.HOME || "";
const target = path.join(home, ".cursor", "hooks", scriptName);

if (!fs.existsSync(target)) {
  process.stdout.write("{}");
  process.exit(0);
}

let data = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  data += c;
});
process.stdin.on("end", () => {
  let r;
  try {
    r = cp.spawnSync(process.execPath, [target], {
      input: data,
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
      timeout: 30000, // S-17: 30s timeout so a stuck hook can't hang the bridge
    });
  } catch (e) {
    // S-18: Don't swallow errors — log and emit empty result
    logError("bridge", "spawn_failed", { script: scriptName, error: e.message });
    process.stdout.write("{}");
    process.exit(0);
  }
  if (r.status === null && r.signal) {
    // S-17: Hook was killed by signal (likely timeout)
    warn("bridge", "hook_killed", { script: scriptName, signal: r.signal });
    process.stdout.write("{}");
    process.exit(0);
  }
  if (r.error) {
    // S-18: Surface spawn errors instead of swallowing
    logError("bridge", "spawn_error", { script: scriptName, error: r.error.message });
    process.stdout.write("{}");
    process.exit(0);
  }
  if (r.stdout) process.stdout.write(r.stdout);
  else process.stdout.write("{}");
});
