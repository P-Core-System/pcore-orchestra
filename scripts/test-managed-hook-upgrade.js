#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { buildHooks } = require("./merge-qoder-settings.js");
const {
  parseManagedCommand,
  serializeManagedHook,
  mergeFlatEntries,
  mergeNestedGroups,
  partitionNestedGroups,
} = require("./lib/managed-hooks.js");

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

function testAdversarialOwnership() {
  const incoming = [{ command: "node ./hooks/orchestra-stop.js", matcher: "current" }];
  const foreign = [
    { command: "node /opt/user/orchestra-stop.js" },
    { command: "printf ./hooks/orchestra-stop.js" },
    { command: "node ./hooks/orchestra-stop.js; touch /tmp/spoof" },
    { command: "node \"./hooks/orchestra-stop.js$(touch /tmp/spoof)\"" },
    { command: "node ./hooks/user-stop.js" },
    { command: "node ./HOOKS/orchestra-stop.js" },
    { command: "node ./hooks/ORCHESTRA-STOP.JS" },
  ];
  const stale = [
    { command: "node ./hooks/orchestra-stop.js --legacy" },
    { command: "NODE.EXE .\\HOOKS\\ORCHESTRA-STOP.JS --legacy" },
    { command: "node hooks/orchestra-stop.js" },
    { command: "node ./hooks/../hooks/orchestra-stop.js --legacy" },
  ];
  const merged = mergeFlatEntries([...foreign, ...stale, ...stale], incoming);
  assert(foreign.every((entry) => merged.includes(entry)), "foreign same-basename, launcher, root, and metacharacter spoofs survive");
  assert(stale.every((entry) => !merged.includes(entry)), "trusted relative commands with legacy args, Windows separators/case, and duplicates are replaced");
  assert(merged.some((entry) => entry.command === "node ./HOOKS/orchestra-stop.js"), "wrong-case slash-based POSIX relative path remains foreign");
  assert(merged.filter((entry) => entry.command === incoming[0].command).length === 1, "managed replacement is singular and deterministic");
  assert(parseManagedCommand("node ./hooks/orchestra-stop.js --legacy")?.args[0] === "--legacy", "safe tokenizer exposes benign trailing arguments without executing them");
  assert(parseManagedCommand("printf ./hooks/orchestra-stop.js") === null, "unknown launcher is foreign");
  assert(parseManagedCommand("node ./hooks/orchestra-stop.js && bad") === null, "shell control operators are rejected");
  assert(parseManagedCommand('node "./hooks/orchestra-stop.js`bad`"') === null, "quoted command substitution is rejected");
  assert(parseManagedCommand('node "./hooks/orchestra-stop.js') === null, "unterminated quoting is rejected");

  for (const [home, label] of [
    ["/home/user name/.qoder", "POSIX"],
    ["C:\\Users\\User Name\\.qoder", "Windows drive"],
    ["\\\\Server Name\\Share\\.qoder", "UNC"],
  ]) {
    const command = buildHooks(SOURCE, home).Stop[0].hooks[0].command;
    const parsed = parseManagedCommand(command);
    assert(parsed?.args.length === 0 && parsed.script === "orchestra-stop.js", `${label} generator output parses as managed ownership`);
    assert(mergeNestedGroups([{ hooks: [{ command: `${command} --legacy` }] }], [{ hooks: [{ command }] }]).length === 1, `${label} generated target upgrades stale ownership once`);
  }
  assert(serializeManagedHook("/tmp/bad;touch /tmp/x", "orchestra-stop.js") === null, "serializer rejects shell syntax without executing it");
  assert(serializeManagedHook("/tmp/bad\npath", "orchestra-stop.js") === null, "serializer rejects control characters");

  const posixIncoming = [{ hooks: [{ command: 'node "/home/user name/.qoder/hooks/orchestra-stop.js"' }] }];
  const posixStale = [{ hooks: [{ command: 'node "/home/user name/.qoder/hooks/orchestra-stop.js" --legacy' }] }];
  assert(mergeNestedGroups(posixStale, posixIncoming).length === 1, "quoted POSIX managed path with spaces replaces its legacy-argument form");

  const windowsIncoming = [{ hooks: [{ command: "node C:/Users/Test/.qoder/hooks/orchestra-stop.js" }] }];
  const windowsStale = [{ hooks: [{ command: "NODE.EXE c:\\users\\test\\.QODER\\HOOKS\\ORCHESTRA-STOP.JS --legacy" }] }];
  assert(mergeNestedGroups(windowsStale, windowsIncoming).length === 1, "Windows drive, separator, and case variants normalize to the trusted target");

  const uncIncoming = [{ hooks: [{ command: 'node "\\\\Server Name\\Share\\hooks\\orchestra-stop.js"' }] }];
  const uncStale = [{ hooks: [{ command: 'NODE.EXE "\\\\server name/SHARE/hooks/ORCHESTRA-STOP.JS" --legacy' }] }];
  assert(mergeNestedGroups(uncStale, uncIncoming).length === 1, "Windows UNC separator and case variants normalize to the trusted target");
  const posixDoubleSlash = [{ hooks: [{ command: 'node "//server name/Share/hooks/orchestra-stop.js"' }] }];
  assert(mergeNestedGroups(posixDoubleSlash, uncIncoming).includes(posixDoubleSlash[0]), "POSIX double-slash target cannot collide with UNC identity");
  assert(parseManagedCommand('node "\\\\?\\C:\\hooks\\orchestra-stop.js"') === null, "unsupported extended Windows prefix remains foreign");
  assert(parseManagedCommand('node "//?/C:/hooks/orchestra-stop.js"') === null, "forward-slash extended Windows prefix remains foreign");

  const mixed = [{ hooks: [
    { command: "node ./hooks/orchestra-stop.js --legacy" },
    { command: "node /opt/user/foreign.js" },
  ] }];
  const partition = partitionNestedGroups(mixed, [{ hooks: incoming }]);
  assert(partition.ambiguous.length === 1, "mixed normalized managed and foreign commands remain explicitly ambiguous");
  assert(mergeNestedGroups(mixed, [{ hooks: incoming }]).includes(mixed[0]), "mixed group is preserved rather than deleted");
}

try {
  testAdversarialOwnership();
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
