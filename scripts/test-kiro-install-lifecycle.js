#!/usr/bin/env node
"use strict";

/**
 * Kiro installer/uninstaller ownership tests.
 *
 * Runs the real Bash installer with temporary HOME/KIRO_CONFIG_DIR/project
 * paths (including spaces) to verify:
 *   - no workspace .kiro/agents symlink is created,
 *   - generated flat V3 agents and quoted standalone hooks are installed,
 *   - uninstall preserves user settings, crew files, runtime state, and nested
 *     user agents while removing only source-mapped legacy agent files.
 */

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const INSTALL = path.join(ROOT, "install.sh");
const { parseManagedCommand } = require(path.join(ROOT, "scripts", "lib", "managed-hooks.js"));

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

function runInstaller(args, env, cwd) {
  return spawnSync("bash", [INSTALL, ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 120000,
  });
}

check("Kiro install has no workspace symlink side effect and uninstall preserves user files", () => {
  if (process.platform === "win32") {
    console.log("SKIP  Bash installer lifecycle is covered on POSIX CI");
    return;
  }

  const parent = tempDir("kiro lifecycle home ");
  const home = path.join(parent, "home");
  const kiro = path.join(parent, "kiro config with spaces");
  const project = path.join(parent, "project");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });

  const env = {
    ...process.env,
    HOME: home,
    KIRO_CONFIG_DIR: kiro,
    AGENTS_SKILLS: path.join(home, ".agents", "skills"),
  };

  const installed = runInstaller(["--kiro"], env, project);
  assert.strictEqual(
    installed.status,
    0,
    `${installed.stdout}\n${installed.stderr}`
  );
  assert(
    !fs.existsSync(path.join(project, ".kiro", "agents")),
    "installer does not create a workspace .kiro/agents symlink"
  );
  assert(fs.existsSync(path.join(kiro, "agents", "orchestra.json")));
  assert(fs.existsSync(path.join(kiro, "agents", "orchestra-planner.json")));
  assert(fs.existsSync(path.join(kiro, "hooks", "orchestra-hooks.json")));

  // Kiro V3 uses generated agent-scoped permissions.rules, not the obsolete
  // Cursor-style autonomy profiles, YAML selectors, or built-in crew config.
  for (const legacyPath of [
    "kiro.yaml",
    "cli-config.json",
    "permissions.json",
    "sandbox.json",
    path.join("crew", "orchestra-crew.yaml"),
  ]) {
    assert(
      !fs.existsSync(path.join(kiro, legacyPath)),
      `fresh Kiro V3 install does not create ${legacyPath}`
    );
  }
  assert(
    !fs.existsSync(path.join(kiro, "crew")),
    "fresh Kiro V3 install does not create a crew directory"
  );

  const orchestra = JSON.parse(
    fs.readFileSync(path.join(kiro, "agents", "orchestra.json"), "utf8")
  );
  assert(Array.isArray(orchestra.permissions.rules));
  assert(
    !orchestra.permissions.rules.some(
      (rule) => rule.capability === "all" || rule.effect === "evaluate"
    ),
    "generated conductor has no blanket or approve-for-me rule"
  );
  assert(!orchestra.tools.includes("write"), "conductor has no direct write tool");
  assert(
    orchestra.permissions.rules.some(
      (rule) =>
        rule.capability === "fs_write" &&
        rule.effect === "allow" &&
        Array.isArray(rule.match) &&
        rule.match.includes("./**")
    ),
    "conductor keeps the workspace-only child write bridge"
  );
  const planner = JSON.parse(
    fs.readFileSync(path.join(kiro, "agents", "orchestra-planner.json"), "utf8")
  );
  assert(
    planner.permissions.rules.some(
      (rule) => rule.capability === "fs_write" && rule.effect === "deny"
    ),
    "read-only planner keeps fs_write deny"
  );

  const hookDoc = JSON.parse(
    fs.readFileSync(path.join(kiro, "hooks", "orchestra-hooks.json"), "utf8")
  );
  const hook = hookDoc.hooks.find((entry) =>
    entry.action.command.includes("orchestra-subagent-stop.js")
  );
  assert(parseManagedCommand(hook.action.command)?.target.startsWith(`${kiro.replace(/\\/g, "/")}/hooks/`), hook.action.command);

  // User-owned additions made after install must survive uninstall.
  const settingsPath = path.join(kiro, "settings.json");
  const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  settings.model = "user-model";
  settings.mcpServers = { user: { command: "user-mcp" } };
  settings.hooks = settings.hooks || {};
  settings.hooks.UserPromptSubmit = settings.hooks.UserPromptSubmit || [];
  settings.hooks.UserPromptSubmit.push({
    hooks: [{ type: "command", command: "node /user/custom-hook.js" }],
  });
  settings.hooks.SubagentStop = settings.hooks.SubagentStop || [];
  settings.hooks.SubagentStop.push({
    hooks: [
      {
        type: "command",
        command: `node "${kiro}/hooks/orchestra-subagent-stop.js"`,
      },
      { type: "command", command: "node /user/mixed-hook.js" },
    ],
  });
  fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  fs.copyFileSync(settingsPath, `${settingsPath}.bak-20260101`);

  fs.mkdirSync(path.join(kiro, "crew"), { recursive: true });
  fs.writeFileSync(
    path.join(kiro, "crew", "user-crew.yaml"),
    "name: user-owned crew\n"
  );
  // Simulate the legacy Orchestra-owned crew file so uninstall cleanup of
  // pre-V3 installs remains covered now that fresh installs no longer add it.
  fs.writeFileSync(
    path.join(kiro, "crew", "orchestra-crew.yaml"),
    "name: legacy orchestra crew\n"
  );
  fs.mkdirSync(path.join(kiro, "hooks", "state"), { recursive: true });
  fs.writeFileSync(
    path.join(kiro, "hooks", "state", "orchestra.json"),
    '{"user":"runtime-state"}\n'
  );
  fs.writeFileSync(
    path.join(kiro, "agents", "business-strategist.md"),
    "# user-owned root agent for a nested source name\n"
  );

  // Simulate legacy nested output from the old installer. Only these
  // source-mapped paths are orchestra-owned; a sibling user file is not.
  const legacyCategory = path.join(kiro, "agents", "00-business");
  fs.mkdirSync(legacyCategory, { recursive: true });
  fs.writeFileSync(
    path.join(legacyCategory, "business-strategist.json"),
    '{"legacy":"nested json"}\n'
  );
  fs.writeFileSync(
    path.join(legacyCategory, "business-strategist.md"),
    "# legacy orchestra Markdown copy\n"
  );
  const userCategory = path.join(kiro, "agents", "03-architecture");
  fs.mkdirSync(userCategory, { recursive: true });
  fs.writeFileSync(
    path.join(userCategory, "user-custom.json"),
    '{"user":"owned nested agent"}\n'
  );

  const uninstalled = runInstaller(["--uninstall", "--kiro"], env, project);
  assert.strictEqual(
    uninstalled.status,
    0,
    `${uninstalled.stdout}\n${uninstalled.stderr}`
  );

  assert(fs.existsSync(settingsPath), "settings.json is not deleted");
  const after = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  assert.strictEqual(after.model, "user-model");
  assert.deepStrictEqual(after.mcpServers, { user: { command: "user-mcp" } });
  assert(
    after.hooks.UserPromptSubmit.some((group) =>
      group.hooks.some((hook) => hook.command === "node /user/custom-hook.js")
    ),
    "user hook survives"
  );
  assert(
    !JSON.stringify(after).includes("orchestra-subagent-stop"),
    "orchestra hook groups are stripped"
  );
  assert(
    after.hooks.SubagentStop.some((group) =>
      group.hooks.some((hook) => hook.command === "node /user/mixed-hook.js")
    ),
    "a user hook sharing a group with orchestra is preserved"
  );

  assert(fs.existsSync(path.join(kiro, "crew", "user-crew.yaml")));
  assert(!fs.existsSync(path.join(kiro, "crew", "orchestra-crew.yaml")));
  assert(fs.existsSync(path.join(kiro, "hooks", "state", "orchestra.json")));
  assert(!fs.existsSync(path.join(kiro, "hooks", "orchestra-hooks.json")));
  assert(fs.existsSync(path.join(kiro, "agents", "business-strategist.md")));
  assert(!fs.existsSync(path.join(kiro, "agents", "business-strategist.json")));
  assert(
    !fs.existsSync(path.join(legacyCategory, "business-strategist.json")),
    "legacy nested generated JSON is removed"
  );
  assert(
    !fs.existsSync(path.join(legacyCategory, "business-strategist.md")),
    "legacy nested generated Markdown is removed"
  );
  assert(
    fs.existsSync(legacyCategory),
    "category directories are not recursively deleted"
  );
  assert(fs.existsSync(userCategory), "a category with user files is not removed");
  assert(
    fs.existsSync(path.join(userCategory, "user-custom.json")),
    "nested user agent survives uninstall"
  );
  assert.strictEqual(
    fs.readFileSync(path.join(userCategory, "user-custom.json"), "utf8"),
    '{"user":"owned nested agent"}\n',
    "nested user agent contents are unchanged"
  );
});

for (const dir of tmpDirs) {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\nKiro install lifecycle tests: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
