#!/usr/bin/env node
"use strict";

/**
 * Verification test for scripts/health-claude.js --check / --json (Track C).
 * Temp HOME only; never touches ~/.claude.
 */

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const SCRIPT = path.join(__dirname, "health-claude.js");
let fails = 0;
const ok = (name, cond, detail = "") => {
  if (cond) console.log(`PASS  ${name}`);
  else { fails++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
};

const run = (args, envExtra = {}) => {
  const env = { ...process.env, HOME: envExtra.home || os.homedir(), ...envExtra };
  return spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: "utf8" });
};

const makeHome = (sub) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "hc-test-"));
  if (sub) fs.mkdirSync(path.join(home, sub), { recursive: true });
  return home;
};

// --- Case A: no config dir at all -> FAIL, exit 1 ---
const homeA = makeHome();
const rA = run(["--check"], { home: homeA });
ok("claude --check: missing config dir fails", rA.status === 1, `status=${rA.status}`);
ok("claude --check: missing config dir prints FAIL", /FAIL/.test(rA.stdout), rA.stdout);

// --- Case B: full install -> PASS, exit 0 ---
const homeB = makeHome();
fs.mkdirSync(path.join(homeB, ".claude"), { recursive: true });
fs.mkdirSync(path.join(homeB, ".claude", "agents"), { recursive: true });
fs.mkdirSync(path.join(homeB, ".claude", "hooks"), { recursive: true });
fs.mkdirSync(path.join(homeB, ".claude", "hooks", "lib"), { recursive: true });
fs.mkdirSync(path.join(homeB, ".claude", "skills", "orchestra-loop"), { recursive: true });
["orchestra.md", "orchestra-planner.md", "orchestra-implementer.md", "orchestra-verifier.md", "orchestra-reviewer.md"].forEach((f) =>
  fs.writeFileSync(path.join(homeB, ".claude", "agents", f), ""));
["hooks/orchestra-prompt.js", "hooks/orchestra-subagent-stop.js", "hooks/orchestra-stop.js", "hooks/lib/io.js", "hooks/lib/state-manager.js"].forEach((f) =>
  fs.writeFileSync(path.join(homeB, ".claude", f), ""));
fs.writeFileSync(path.join(homeB, ".claude", "skills", "orchestra-loop", "SKILL.md"), "# skill");
fs.writeFileSync(path.join(homeB, ".claude", "ORCHESTRA.md"), "# doc");
fs.writeFileSync(path.join(homeB, ".claude", "settings.json"), JSON.stringify({
  hooks: { SessionStart: [{ command: "x" }], UserPromptSubmit: [{ command: "x" }], SubagentStop: [{ command: "x" }], Stop: [{ command: "x" }] }
}));

const rB = run(["--check", "--home", path.join(homeB, ".claude")]);
ok("claude --check: full install passes", rB.status === 0, `status=${rB.status}`);
ok("claude --check: full install prints PASS", /PASS/.test(rB.stdout) && /VERDICT: PASS/.test(rB.stdout), rB.stdout);

// --- Case C: --json machine-readable ---
const rC = run(["--check", "--json", "--home", path.join(homeB, ".claude")]);
ok("claude --check --json: exit 0", rC.status === 0, `status=${rC.status}`);
let jsonC = null;
try { jsonC = JSON.parse(rC.stdout); } catch { /* keep null */ }
ok("claude --check --json: valid JSON", jsonC !== null, rC.stdout);
ok("claude --check --json: passed true", jsonC && jsonC.passed === true, JSON.stringify(jsonC));
ok("claude --check --json: mode check", jsonC && jsonC.mode === "check", JSON.stringify(jsonC));

// --- Case D: missing one required agent -> FAIL exit 1 ---
const homeD = makeHome();
fs.mkdirSync(path.join(homeD, ".claude", "agents"), { recursive: true });
fs.mkdirSync(path.join(homeD, ".claude", "hooks"), { recursive: true });
fs.mkdirSync(path.join(homeD, ".claude", "hooks", "lib"), { recursive: true });
fs.writeFileSync(path.join(homeD, ".claude", "settings.json"), "{}");
["orchestra-planner.md", "orchestra-implementer.md", "orchestra-verifier.md", "orchestra-reviewer.md"].forEach((f) =>
  fs.writeFileSync(path.join(homeD, ".claude", "agents", f), ""));
// deliberately omit orchestra.md
const rD = run(["--check", "--home", path.join(homeD, ".claude")]);
ok("claude --check: missing required agent fails", rD.status === 1, `status=${rD.status}`);

// cleanup
for (const h of [homeA, homeB, homeD]) fs.rmSync(h, { recursive: true, force: true });

console.log(`\n${fails === 0 ? "All health-claude-check tests passed." : `${fails} FAILED`}`);
process.exit(fails === 0 ? 0 : 1);
