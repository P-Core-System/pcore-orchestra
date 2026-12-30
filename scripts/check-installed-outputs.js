#!/usr/bin/env node
"use strict";

/**
 * Read-only validator for installer-managed host outputs.
 *
 * Both install.sh --check and install.ps1 -Check call this file so host
 * selection, managed-path ownership, and drift reporting cannot diverge.
 * Runtime state and user-owned files/JSON fields are deliberately excluded.
 */

const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { buildHooks: buildQoderHooks } = require("./merge-qoder-settings.js");
const { buildHooks: buildKiroHooks, buildStandaloneHooks } = require("./merge-kiro-settings.js");
const { run: checkKiroAgents } = require("./generate-kiro-agent-configs.js");
const { INDEXED_SKILLS, parseAgentFrontmatter } = require("./lib/context-budget.js");
const { migrateConfig } = require("./lib/opencode-v2.js");
const { buildLazySkillCatalog, buildManagedOpenCodeProfile, lazySkillRootKey, managedPermissionSlice } = require("./lib/opencode-managed-state.js");
const { getOpenCodeVersion } = require("./lib/opencode-version.js");
const {
  inspectManagedPath,
  quoteReportValue,
  statusKind,
} = require("./lib/safe-managed-path.js");

const HOSTS = new Set(["cursor", "opencode", "qoder", "claude", "codex", "kiro"]);
const byName = (left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);

function parseArgs(argv) {
  const options = { root: path.resolve(__dirname, ".."), hosts: new Map() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root" && argv[i + 1]) options.root = path.resolve(argv[++i]);
    else if (arg === "--user-home" && argv[i + 1]) options.userHome = path.resolve(argv[++i]);
    else if (arg.startsWith("--") && HOSTS.has(arg.slice(2)) && argv[i + 1]) {
      options.hosts.set(arg.slice(2), path.resolve(argv[++i]));
    } else throw new Error(`unknown or incomplete option: ${quoteReportValue(arg)}`);
  }
  if (!options.hosts.size) throw new Error("at least one selected host is required");
  return options;
}

function relativeLabel(state, target, source = false) {
  const root = source ? state.root : state.home;
  const relative = path.relative(root, target).split(path.sep).join("/") || ".";
  const label = source ? `source/${relative}` : relative;
  return `${state.host}: ${quoteReportValue(label)}`;
}

function addDrift(state, target, kind, source = false) {
  state.drift.push(`${relativeLabel(state, target, source)} (${quoteReportValue(kind)})`);
}

function addUnsafePath(state, status, source = false) {
  addDrift(state, status.path, statusKind(status), source);
}

function inspectFor(state, target, expectedType, source = false) {
  return inspectManagedPath(source ? state.root : state.targetRoot, target, expectedType);
}

function readJson(state, file, source = false) {
  const status = inspectFor(state, file, "file", source);
  if (!status.ok) {
    addUnsafePath(state, status, source);
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function readText(state, file, source = false) {
  const status = inspectFor(state, file, "file", source);
  if (!status.ok) {
    addUnsafePath(state, status, source);
    return null;
  }
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    addDrift(state, file, "unreadable path", source);
    return null;
  }
}

function listFiles(state, root, source = false) {
  const files = [];
  const rootStatus = inspectFor(state, root, "directory", source);
  if (!rootStatus.ok) {
    if (source || rootStatus.code !== "missing") addUnsafePath(state, rootStatus, source);
    return files;
  }
  const visit = (dir, prefix) => {
    const beforeRead = inspectFor(state, dir, "directory", source);
    if (!beforeRead.ok) {
      addUnsafePath(state, beforeRead, source);
      return;
    }
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort(byName);
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      const status = inspectFor(state, full, entry.isDirectory() ? "directory" : "file", source);
      if (!status.ok) {
        addUnsafePath(state, status, source);
      } else if (entry.isDirectory()) {
        visit(full, rel);
      } else {
        files.push(rel);
      }
    }
  };
  visit(root, "");
  return files;
}

function sameFile(source, target) {
  try {
    return fs.readFileSync(source).equals(fs.readFileSync(target));
  } catch {
    return false;
  }
}

function compareFile(state, source, target) {
  const sourceStatus = inspectFor(state, source, "file", true);
  if (!sourceStatus.ok) {
    addUnsafePath(state, sourceStatus, true);
    return;
  }
  const targetStatus = inspectFor(state, target, "file");
  if (!targetStatus.ok) {
    if (targetStatus.code === "missing") addDrift(state, target, "missing");
    else addUnsafePath(state, targetStatus);
    return;
  }
  if (!sameFile(source, target)) addDrift(state, target, "differs");
}

function compareTree(state, sourceRoot, targetRoot, options = {}) {
  const include = options.include || (() => true);
  const sourceFiles = listFiles(state, sourceRoot, true).filter(include);
  const expected = new Set(sourceFiles);
  for (const rel of sourceFiles) {
    compareFile(state, path.join(sourceRoot, rel), path.join(targetRoot, rel));
  }
  if (!options.exact) return;
  const allowedExtra = options.allowedExtra || new Set();
  for (const rel of listFiles(state, targetRoot)) {
    if (!expected.has(rel) && !allowedExtra.has(rel)) {
      addDrift(state, path.join(targetRoot, rel), "extra managed output");
    }
  }
}

function compareRootFiles(state, sourceRoot, targetRoot, predicate, options = {}) {
  const sourceStatus = inspectFor(state, sourceRoot, "directory", true);
  if (!sourceStatus.ok) {
    addUnsafePath(state, sourceStatus, true);
    return;
  }
  const names = [];
  for (const entry of fs.readdirSync(sourceRoot, { withFileTypes: true }).sort(byName)) {
    if (!predicate(entry.name)) continue;
    const status = inspectFor(state, path.join(sourceRoot, entry.name), "file", true);
    if (!status.ok) addUnsafePath(state, status, true);
    else names.push(entry.name);
  }
  const expected = new Set(names);
  for (const name of names) compareFile(state, path.join(sourceRoot, name), path.join(targetRoot, name));
  if (options.exact === false) return;
  const targetStatus = inspectFor(state, targetRoot, "directory");
  if (!targetStatus.ok) {
    if (targetStatus.code !== "missing") addUnsafePath(state, targetStatus);
    return;
  }
  for (const entry of fs.readdirSync(targetRoot, { withFileTypes: true }).sort(byName)) {
    if (!predicate(entry.name) || expected.has(entry.name)) continue;
    const target = path.join(targetRoot, entry.name);
    const status = inspectFor(state, target, "file");
    if (!status.ok) addUnsafePath(state, status);
    else addDrift(state, target, "extra managed output");
  }
}

function compareNamedTrees(state, sourceRoot, targetRoot, options = {}) {
  const sourceStatus = inspectFor(state, sourceRoot, "directory", true);
  if (!sourceStatus.ok) {
    addUnsafePath(state, sourceStatus, true);
    return;
  }
  const dirs = [];
  for (const entry of fs.readdirSync(sourceRoot, { withFileTypes: true }).sort(byName)) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const status = inspectFor(state, path.join(sourceRoot, entry.name), "directory", true);
    if (!status.ok) addUnsafePath(state, status, true);
    else dirs.push(entry);
  }
  for (const entry of dirs) {
    compareTree(state, path.join(sourceRoot, entry.name), path.join(targetRoot, entry.name), {
      exact: options.exact !== false,
    });
  }
}

function managedCommand(value) {
  return typeof value === "string" && /(?:^|[/\\])orchestra-[^/\\\s"']+\.js(?:["']|$)/.test(value);
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

function sameMultiset(left, right) {
  const serialize = (value) => JSON.stringify(canonical(value));
  return left.map(serialize).sort().join("\n") === right.map(serialize).sort().join("\n");
}

function groupIsManaged(group) {
  return Boolean(group && Array.isArray(group.hooks) && group.hooks.some((hook) => managedCommand(hook?.command)));
}

function checkMergedHooks(state, file, expectedHooks, nested) {
  const document = readJson(state, file);
  if (!document || !document.hooks || typeof document.hooks !== "object") {
    addDrift(state, file, "missing managed hooks");
    return;
  }
  const events = new Set([...Object.keys(expectedHooks), ...Object.keys(document.hooks)]);
  for (const event of [...events].sort()) {
    const expected = expectedHooks[event] || [];
    const actual = Array.isArray(document.hooks[event]) ? document.hooks[event] : [];
    const managed = nested
      ? actual.filter(groupIsManaged)
      : actual.filter((entry) => managedCommand(entry?.command));
    if (!sameMultiset(expected, managed)) addDrift(state, file, `managed hook drift: ${quoteReportValue(event)}`);
  }
}

function commonHooks(state, bundle, sourceKind = "cursor") {
  const source = sourceKind === "opencode" ? path.join(bundle, "opencode", "hooks") : path.join(bundle, "hooks");
  const target = path.join(state.home, "hooks");
  compareRootFiles(state, source, target, (name) => /^orchestra-.*\.js$/.test(name));
  const allowedExtra = sourceKind === "opencode"
    ? new Set(["opencode-config-sanitize.js", "opencode-v2.js", "opencode-version.js"])
    : new Set();
  compareTree(state, path.join(source, "lib"), path.join(target, "lib"), { exact: true, allowedExtra });
}

function commonSkills(state, bundle, sourceKind = "cursor") {
  const source = sourceKind === "opencode" ? path.join(bundle, "opencode", "skills") : path.join(bundle, "skills");
  compareNamedTrees(state, source, path.join(state.home, "skills"));
}

function sourceHooks(state, bundle) {
  return readJson(state, path.join(bundle, "hooks.json"), true) || { hooks: {} };
}

function checkCursorConfig(state, bundle) {
  checkMergedHooks(state, path.join(state.home, "hooks.json"), sourceHooks(state, bundle).hooks || {}, false);
  const configRoot = path.join(bundle, "config", "cursor");
  checkJsonSubset(state, path.join(configRoot, "cli-autonomy.json"), path.join(state.home, "cli-config.json"));
  checkJsonSubset(state, path.join(configRoot, "permissions.json"), path.join(state.home, "permissions.json"));
  checkJsonSubset(state, path.join(configRoot, "sandbox.json"), path.join(state.home, "sandbox.json"), true);
}

function subsetMatches(expected, actual, arraysAsSubset) {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return false;
    return arraysAsSubset
      ? expected.every((item) => actual.some((candidate) => isDeepStrictEqual(canonical(item), canonical(candidate))))
      : isDeepStrictEqual(canonical(expected), canonical(actual));
  }
  if (!expected || typeof expected !== "object") return isDeepStrictEqual(expected, actual);
  if (!actual || typeof actual !== "object") return false;
  return Object.entries(expected).every(([key, value]) => subsetMatches(value, actual[key], arraysAsSubset));
}

function expandHome(value, home) {
  if (Array.isArray(value)) return value.map((item) => expandHome(item, home));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandHome(item, home)]));
  }
  if (typeof value !== "string") return value;
  return value.replace(/\$HOME/g, home).replace(/^~(?=[/\\]|$)/, home);
}

function checkJsonSubset(state, source, target, expand = false) {
  const expectedRaw = readJson(state, source, true);
  const expected = expand ? expandHome(expectedRaw, state.userHome) : expectedRaw;
  const actual = readJson(state, target);
  if (!expected || !actual || !subsetMatches(expected, actual, true)) addDrift(state, target, "managed config drift");
}

function checkCursor(state, bundle) {
  commonHooks(state, bundle);
  compareRootFiles(state, path.join(bundle, "agents"), path.join(state.home, "agents"), (name) => name.endsWith(".md"), { exact: false });
  compareNamedTrees(state, path.join(bundle, "agents"), path.join(state.home, "agents"), { exact: false });
  commonSkills(state, bundle);
  compareNamedTrees(state, path.join(bundle, "skills-cursor"), path.join(state.home, "skills-cursor"));
  compareRootFiles(state, path.join(bundle, "rules"), path.join(state.home, "rules"), (name) => /^orchestra-.*\.mdc$/.test(name));
  compareFile(state, path.join(bundle, "ORCHESTRA.md"), path.join(state.home, "ORCHESTRA.md"));
  checkCursorConfig(state, bundle);
}

function checkQoder(state, bundle) {
  commonHooks(state, bundle);
  compareTree(state, path.join(bundle, "qoder", "agents"), path.join(state.home, "agents"), {
    exact: true,
    include: (rel) => !rel.startsWith("references/"),
  });
  commonSkills(state, bundle);
  compareFile(state, path.join(bundle, "ORCHESTRA.md"), path.join(state.home, "ORCHESTRA.md"));
  const expected = buildQoderHooks(sourceHooks(state, bundle), state.home);
  checkMergedHooks(state, path.join(state.home, "settings.json"), expected, true);
}

function checkKiro(state, bundle) {
  commonHooks(state, bundle);
  compareTree(state, path.join(bundle, "agents"), path.join(state.home, "orchestra-agent-src"), { exact: true });
  commonSkills(state, bundle);
  compareNamedTrees(state, path.join(bundle, "skills-cursor"), path.join(state.home, "skills-cursor"));
  compareRootFiles(state, path.join(bundle, "rules"), path.join(state.home, "rules"), (name) => /^orchestra-.*\.mdc$/.test(name));
  compareFile(state, path.join(bundle, "ORCHESTRA.md"), path.join(state.home, "ORCHESTRA.md"));
  checkMergedHooks(state, path.join(state.home, "hooks.json"), sourceHooks(state, bundle).hooks || {}, false);
  checkMergedHooks(state, path.join(state.home, "settings.json"), buildKiroHooks(sourceHooks(state, bundle), state.home), true);
  const standaloneFile = path.join(state.home, "hooks", "orchestra-hooks.json");
  const standalone = readJson(state, standaloneFile);
  if (!isDeepStrictEqual(canonical(standalone), canonical(buildStandaloneHooks(sourceHooks(state, bundle), state.home)))) {
    addDrift(state, standaloneFile, "managed config drift");
  }
  const result = checkKiroAgents({ kiroHome: state.home, sourceDir: path.join(bundle, "agents"), check: true });
  for (const item of result.drift) state.drift.push(`${state.host}: ${item}`);
}

function checkClaude(state, bundle) {
  commonHooks(state, bundle);
  compareRootFiles(state, path.join(bundle, "claude", "agents"), path.join(state.home, "agents"), (name) => name.endsWith(".md"), { exact: false });
  commonSkills(state, bundle);
  compareFile(state, path.join(bundle, "ORCHESTRA.md"), path.join(state.home, "ORCHESTRA.md"));
  const expected = buildQoderHooks(sourceHooks(state, bundle), state.home);
  checkMergedHooks(state, path.join(state.home, "settings.json"), expected, true);
}

function checkCodex(state, bundle) {
  compareRootFiles(state, path.join(bundle, "codex", "agents"), path.join(state.home, "agents"), (name) => name.endsWith(".toml"), { exact: false });
  compareFile(state, path.join(bundle, "ORCHESTRA.md"), path.join(state.home, "ORCHESTRA.md"));
}

function lazyRootKey(state) {
  return lazySkillRootKey(path.join(state.home, "skills"), state.userHome);
}

function checkOpenCodeSkills(state, bundle) {
  const sourceRoot = path.join(bundle, "opencode", "skills");
  const lazyRoot = path.join(state.home, "lazy", "skills", lazyRootKey(state));
  const sourceStatus = inspectFor(state, sourceRoot, "directory", true);
  if (!sourceStatus.ok) {
    addUnsafePath(state, sourceStatus, true);
    return;
  }
  const names = [];
  const sourceSkills = [];
  for (const entry of fs.readdirSync(sourceRoot, { withFileTypes: true }).sort(byName)) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const status = inspectFor(state, path.join(sourceRoot, entry.name), "directory", true);
    if (!status.ok) addUnsafePath(state, status, true);
    else {
      names.push(entry.name);
      const raw = readText(state, path.join(sourceRoot, entry.name, "SKILL.md"), true);
      const parsed = raw === null ? null : parseAgentFrontmatter(raw);
      sourceSkills.push({ name: entry.name, description: parsed?.description || "" });
    }
  }
  for (const name of names) {
    const targetRoot = INDEXED_SKILLS.has(name) ? path.join(state.home, "skills", name) : path.join(lazyRoot, name);
    compareTree(state, path.join(sourceRoot, name), targetRoot, { exact: true });
    const wrongRoot = INDEXED_SKILLS.has(name) ? path.join(lazyRoot, name) : path.join(state.home, "skills", name);
    const wrongStatus = inspectFor(state, wrongRoot, "directory");
    if (wrongStatus.ok) addDrift(state, wrongRoot, "extra managed output");
    else if (wrongStatus.code !== "missing") addUnsafePath(state, wrongStatus);
  }
  const catalogFile = path.join(state.home, "lazy", "skill-index.json");
  const catalog = readJson(state, catalogFile);
  const expectedCatalog = buildLazySkillCatalog(sourceSkills);
  if (!isDeepStrictEqual(canonical(expectedCatalog), canonical(catalog))) addDrift(state, catalogFile, "managed catalog drift");
}

function checkOpenCodeConfig(state, bundle) {
  const raw = readJson(state, path.join(bundle, "config", "opencode", "autonomy.json"), true) || {};
  const source = buildManagedOpenCodeProfile(raw, { version: getOpenCodeVersion() }).config;
  const actual = migrateConfig(readJson(state, path.join(state.home, "opencode.json")) || {});
  const stable = ["default_agent", "compaction", "tool_output", "watcher", "snapshots", "instructions", "providers"];
  for (const key of stable) {
    if (source[key] !== undefined && !subsetMatches(source[key], actual[key], true)) {
      addDrift(state, path.join(state.home, "opencode.json"), `managed config drift: ${key}`);
    }
  }
  const expectedPermissions = source.permissions || [];
  if (!isDeepStrictEqual(canonical(expectedPermissions), canonical(managedPermissionSlice(actual.permissions, expectedPermissions)))) {
    addDrift(state, path.join(state.home, "opencode.json"), "managed config drift: permissions");
  }
  for (const [name, config] of Object.entries(source.agents || {})) {
    if (name !== "orchestra" && !name.startsWith("orchestra-")) continue;
    const { model: _model, ...expected } = config;
    if (!subsetMatches(expected, actual.agents?.[name], true)) {
      addDrift(state, path.join(state.home, "opencode.json"), `managed config drift: agents.${quoteReportValue(name)}`);
    }
  }
}

function checkOpenCode(state, bundle) {
  commonHooks(state, bundle, "opencode");
  for (const name of ["opencode-config-sanitize.js", "opencode-v2.js", "opencode-version.js"]) {
    compareFile(state, path.join(state.root, "scripts", "lib", name), path.join(state.home, "hooks", "lib", name));
  }
  compareRootFiles(state, path.join(bundle, "opencode", "agents"), path.join(state.home, "agents"), (name) => name.endsWith(".md"), { exact: false });
  compareNamedTrees(state, path.join(bundle, "opencode", "agents"), path.join(state.home, "agents"), { exact: false });
  compareRootFiles(state, path.join(bundle, "opencode", "plugins"), path.join(state.home, "plugins"), (name) => /^orchestra-.*\.js$/.test(name));
  checkOpenCodeSkills(state, bundle);
  checkOpenCodeConfig(state, bundle);
}

const CHECKERS = { cursor: checkCursor, opencode: checkOpenCode, qoder: checkQoder, claude: checkClaude, codex: checkCodex, kiro: checkKiro };

function installationStarted(state) {
  const { host, home } = state;
  const homeStatus = inspectFor(state, home, "directory");
  if (!homeStatus.ok) {
    if (homeStatus.code === "missing") return false;
    addUnsafePath(state, homeStatus);
    return true;
  }
  const agentAnchor = host === "codex"
    ? path.join(home, "agents", "orchestra.toml")
    : path.join(home, "agents", host === "kiro" ? "orchestra.json" : "orchestra.md");
  const anchors = host === "codex"
    ? [path.join(home, "ORCHESTRA.md"), agentAnchor]
    : [path.join(home, "ORCHESTRA.md"), path.join(home, "hooks", "orchestra-prompt.js"), agentAnchor];
  let started = false;
  for (const anchor of anchors) {
    const status = inspectFor(state, anchor, "file");
    if (status.ok) started = true;
    else if (status.code !== "missing") {
      addUnsafePath(state, status);
      started = true;
    }
  }
  return started;
}

function run(options) {
  const bundle = path.join(options.root, "bundle");
  const drift = [];
  const clean = [];
  for (const [host, home] of [...options.hosts].sort(([a], [b]) => a.localeCompare(b))) {
    const userHome = options.userHome || path.dirname(home);
    const homeRelative = path.relative(userHome, home);
    const homeUnderUserRoot = homeRelative === "" || (!homeRelative.startsWith("..") && !path.isAbsolute(homeRelative));
    const state = {
      host,
      home,
      root: options.root,
      targetRoot: homeUnderUserRoot ? userHome : home,
      userHome,
      drift,
    };
    const sourceRoot = inspectFor(state, options.root, "directory", true);
    if (!sourceRoot.ok) {
      addUnsafePath(state, sourceRoot, true);
      continue;
    }
    const sourceDriftStart = drift.length;
    listFiles(state, bundle, true);
    for (const relative of [
      "scripts/enrich-agent-capabilities.js",
      "scripts/gen-agent-registry.js",
      `scripts/sync-${host}-agents.js`,
    ]) {
      const file = path.join(options.root, relative);
      const status = inspectFor(state, file, "file", true);
      if (!status.ok && status.code !== "missing") addUnsafePath(state, status, true);
    }
    if (drift.length !== sourceDriftStart) continue;
    if (!installationStarted(state)) {
      clean.push(`${host}: not installed (clean)`);
      continue;
    }
    CHECKERS[host](state, bundle);
    if (!drift.some((item) => item.startsWith(`${host}:`))) clean.push(`${host}: managed outputs in sync`);
  }
  return { clean, drift: [...new Set(drift)].sort() };
}

function main(argv) {
  const result = run(parseArgs(argv));
  for (const line of result.clean) console.log(`  ${line}`);
  for (const line of result.drift) console.error(`  DRIFT ${line}`);
  return result.drift.length ? 1 : 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`check-installed-outputs: ${quoteReportValue(error && error.message ? error.message : error)}`);
    process.exitCode = 1;
  }
}

module.exports = { parseArgs, listFiles, compareTree, run, main };
