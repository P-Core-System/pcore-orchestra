#!/usr/bin/env node
"use strict";

/**
 * Verification test for scripts/health-codex.js --check / --json (Track C).
 * Temp HOME only; never touches ~/.codex.
 */

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const SCRIPT = path.join(__dirname, "health-codex.js");
let fails = 0;
const ok = (name, cond, detail = "") => {
  if (cond) console.log(`PASS  ${name}`);
  else { fails++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
};

const run = (args, envExtra = {}) => {
  const env = { ...process.env, HOME: envExtra.home || os.homedir(), ...envExtra };
  return spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: "utf8" });
};

const makeHome = () => fs.mkdtempSync(path.join(os.tmpdir(), "hx-test-"));

// --- Case A: no config dir -> FAIL exit 1 ---
const homeA = makeHome();
const rA = run(["--check"], { home: homeA });
ok("codex --check: missing config dir fails", rA.status === 1, `status=${rA.status}`);
ok("codex --check: missing config dir prints FAIL", /FAIL/.test(rA.stdout), rA.stdout);

// --- Case B: full install -> PASS exit 0 ---
const homeB = makeHome();
fs.mkdirSync(path.join(homeB, ".codex"), { recursive: true });
fs.mkdirSync(path.join(homeB, ".codex", "agents"), { recursive: true });
["orchestra.toml", "orchestra-planner.toml", "orchestra-implementer.toml", "orchestra-verifier.toml", "orchestra-reviewer.toml"].forEach((f) =>
  fs.writeFileSync(path.join(homeB, ".codex", "agents", f), 'name = "x"\ndescription = "x"\ndeveloper_instructions = "x"\n'));
fs.writeFileSync(path.join(homeB, ".codex", "ORCHESTRA.md"), "# doc");
fs.mkdirSync(path.join(homeB, ".agents", "skills", "orchestra-loop"), { recursive: true });
fs.writeFileSync(path.join(homeB, ".agents", "skills", "orchestra-loop", "SKILL.md"), "# skill");

const rB = run(["--check", "--home", path.join(homeB, ".codex")]);
ok("codex --check: full install passes", rB.status === 0, `status=${rB.status}`);
ok("codex --check: full install prints PASS", /PASS/.test(rB.stdout) && /VERDICT: PASS/.test(rB.stdout), rB.stdout);

// --- Case C: --json ---
const rC = run(["--check", "--json", "--home", path.join(homeB, ".codex")]);
ok("codex --check --json: exit 0", rC.status === 0, `status=${rC.status}`);
let jsonC = null;
try { jsonC = JSON.parse(rC.stdout); } catch { /* keep null */ }
ok("codex --check --json: valid JSON", jsonC !== null, rC.stdout);
ok("codex --check --json: passed true", jsonC && jsonC.passed === true, JSON.stringify(jsonC));
ok("codex --check --json: mode check", jsonC && jsonC.mode === "check", JSON.stringify(jsonC));

// --- Case D: bad TOML shape (missing developer_instructions) -> FAIL ---
const homeD = makeHome();
fs.mkdirSync(path.join(homeD, ".codex", "agents"), { recursive: true });
fs.writeFileSync(path.join(homeD, ".codex", "agents", "orchestra.toml"), 'name = "x"\ndescription = "x"\n');
["orchestra-planner.toml", "orchestra-implementer.toml", "orchestra-verifier.toml", "orchestra-reviewer.toml"].forEach((f) =>
  fs.writeFileSync(path.join(homeD, ".codex", "agents", f), 'name = "x"\ndescription = "x"\ndeveloper_instructions = "x"\n'));
const rD = run(["--check", "--home", path.join(homeD, ".codex")]);
ok("codex --check: bad TOML shape fails", rD.status === 1, `status=${rD.status}`);

const foreign = path.join(homeB, ".codex", "agents", "user-custom.toml");
fs.writeFileSync(foreign, "this is not valid TOML = [");
const foreignBefore = fs.readFileSync(foreign, "utf8");
const rE = run(["--check", "--home", path.join(homeB, ".codex")]);
ok("codex --check: malformed foreign TOML is non-blocking", rE.status === 0, `status=${rE.status}`);
ok("codex --check: malformed foreign TOML warns", /WARN.*foreign agent TOML malformed/.test(rE.stdout), rE.stdout);
ok("codex --check: malformed foreign TOML is untouched", fs.readFileSync(foreign, "utf8") === foreignBefore);

fs.writeFileSync(path.join(homeB, ".codex", "agents", "architect.toml"), "malformed = [");
const rF = run(["--check", "--home", path.join(homeB, ".codex")]);
ok("codex --check: malformed managed non-core TOML blocks", rF.status === 1, `status=${rF.status}`);

for (const h of [homeA, homeB, homeD]) fs.rmSync(h, { recursive: true, force: true });

console.log(`\n${fails === 0 ? "All health-codex-check tests passed." : `${fails} FAILED`}`);
process.exit(fails === 0 ? 0 : 1);
