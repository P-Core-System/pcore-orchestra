#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { buildHooks } = require("./merge-qoder-settings.js");

const ROOT = path.join(__dirname, "..");
const SOURCE_FILE = path.join(ROOT, "bundle", "hooks.json");
const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "pre-uat-hook-upgrade.json"), "utf8"));
const SOURCE = JSON.parse(fs.readFileSync(SOURCE_FILE, "utf8"));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "managed-hook-upgrade-"));
let passed = 0;

function assert(value, message) {
  if (!value) throw new Error(message);
  console.log(`  ✓ ${message}`);
  passed++;
}

function staleMatcher(value) {
  return value.endsWith(FIXTURE.staleMatcherSuffix)
    ? value.slice(0, -FIXTURE.staleMatcherSuffix.length)
    : value;
}

function staleNested(home) {
  const hooks = buildHooks(SOURCE, home);
  const groups = [...hooks.SubagentStop].reverse();
  for (const group of groups) {
    if (group.matcher) group.matcher = staleMatcher(group.matcher);
  }
  groups.unshift({ hooks: [{ type: "command", command: FIXTURE.foreignCommand }] });
  groups.unshift({
    matcher: "mixed-user-group",
    hooks: [
      { type: "command", command: buildHooks(SOURCE, home).SubagentStop[0].hooks[0].command },
      { type: "command", command: FIXTURE.foreignCommand },
    ],
  });
  return { ...FIXTURE.unrelated, hooks: { SubagentStop: groups } };
}

function runNested(host, script, flag) {
  const home = path.join(work, host);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "settings.json"), `${JSON.stringify(staleNested(home), null, 2)}\n`);
  const output = execFileSync(process.execPath, [path.join(ROOT, "scripts", script), flag, home], { encoding: "utf8" });
  const first = fs.readFileSync(path.join(home, "settings.json"), "utf8");
  const value = JSON.parse(first);
  const managed = value.hooks.SubagentStop.filter((group) =>
    group.hooks.length === 1 && group.hooks[0].command.includes("orchestra-subagent-stop.js"));
  assert(managed.length === 1 && managed[0].matcher.includes("uat-agent"), `${host} refreshes the stale managed matcher`);
  assert(value.model === FIXTURE.unrelated.model && value.theme === FIXTURE.unrelated.theme, `${host} preserves unrelated settings`);
  assert(value.hooks.SubagentStop.some((group) => group.hooks.some((hook) => hook.command === FIXTURE.foreignCommand)), `${host} preserves foreign and mixed groups`);
  assert(output.includes("ambiguous"), `${host} reports the ambiguous mixed group`);
  execFileSync(process.execPath, [path.join(ROOT, "scripts", script), flag, home]);
  assert(fs.readFileSync(path.join(home, "settings.json"), "utf8") === first, `${host} reinstall is deterministic`);
}

try {
  const cursor = path.join(work, "cursor");
  fs.mkdirSync(cursor, { recursive: true });
  const stale = JSON.parse(JSON.stringify(SOURCE));
  stale.theme = FIXTURE.unrelated.theme;
  stale.hooks.subagentStop.reverse();
  for (const entry of stale.hooks.subagentStop) if (entry.matcher) entry.matcher = staleMatcher(entry.matcher);
  stale.hooks.subagentStop.unshift({ command: FIXTURE.foreignCommand, matcher: "foreign" });
  fs.writeFileSync(path.join(cursor, "hooks.json"), `${JSON.stringify(stale, null, 2)}\n`);
  execFileSync(process.execPath, [path.join(ROOT, "scripts", "merge-cursor-hooks.js"), cursor, SOURCE_FILE]);
  const first = fs.readFileSync(path.join(cursor, "hooks.json"), "utf8");
  const value = JSON.parse(first);
  assert(value.hooks.subagentStop.find((entry) => entry.command.includes("orchestra-subagent-stop.js")).matcher.includes("uat-agent"), "Cursor refreshes the stale managed matcher");
  assert(value.hooks.subagentStop.some((entry) => entry.command === FIXTURE.foreignCommand) && value.theme === FIXTURE.unrelated.theme, "Cursor preserves foreign hooks and top-level settings");
  execFileSync(process.execPath, [path.join(ROOT, "scripts", "merge-cursor-hooks.js"), cursor, SOURCE_FILE]);
  assert(fs.readFileSync(path.join(cursor, "hooks.json"), "utf8") === first, "Cursor reinstall is deterministic");

  runNested("qoder", "merge-qoder-settings.js", "--qoder-home");
  runNested("kiro", "merge-kiro-settings.js", "--kiro-home");
  runNested("claude", "merge-claude-settings.js", "--claude-home");
  console.log(`\n=== Results: ${passed} passed ===`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
