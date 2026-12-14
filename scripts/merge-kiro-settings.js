#!/usr/bin/env node
"use strict";

/**
 * Merge orchestra hooks into Kiro.
 *
 * Writes two surfaces:
 *   1. A current Kiro V3 standalone global hook document at
 *      <kiro-home>/hooks/orchestra-hooks.json ({version:"v1", hooks:[...]})
 *      with PascalCase triggers, absolute node commands, and no loop_limit.
 *   2. The legacy settings.json hooks object, kept for older Kiro builds.
 *
 * Converts bundle/hooks.json (Cursor event names, relative commands) to both
 * shapes. All unrelated settings keys are preserved. Idempotent.
 *
 * Usage:
 *   node scripts/merge-kiro-settings.js [--kiro-home DIR] [--dry-run]
 *
 * Env: KIRO_CONFIG_DIR overrides the default ~/.kiro.
 */

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const ROOT = path.join(__dirname, "..");

// Cursor hooks.json event -> Kiro trigger (settings + standalone hooks)
const EVENT_MAP = {
  sessionStart: "SessionStart",
  beforeSubmitPrompt: "UserPromptSubmit",
  subagentStop: "SubagentStop",
  stop: "Stop",
};

function parseArgs(argv) {
  const opts = { kiroHome: process.env.KIRO_CONFIG_DIR || path.join(os.homedir(), ".kiro"), dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--kiro-home" && argv[i + 1]) { opts.kiroHome = argv[++i]; }
    else if (argv[i] === "--dry-run") { opts.dryRun = true; }
    else if (argv[i] === "-h" || argv[i] === "--help") {
      console.log("Usage: node scripts/merge-kiro-settings.js [--kiro-home DIR] [--dry-run]");
      process.exit(0);
    } else {
      console.error(`Unknown option: ${argv[i]}`);
      process.exit(1);
    }
  }
  return opts;
}

/** `node ./hooks/x.js` -> `node "<kiroHome>/hooks/x.js"`; other commands pass through. */
function absolutizeCommand(command, kiroHome) {
  const home = String(kiroHome).replace(/\\/g, "/").replace(/\/+$/, "");
  return command.replace(/\.\/hooks\/([^\s"']+)/g, (_match, script) => {
    const absolute = `${home}/hooks/${script}`;
    // Kiro executes hook commands through a shell. Quote the whole script
    // argument so profiles such as "/home/user name/.kiro" stay one path.
    return `"${absolute.replace(/(["$`\\])/g, "\\$1")}"`;
  });
}

/** Convert one Cursor hooks.json event array to Kiro matcher-group entries. */
function convertEvent(entries, kiroHome) {
  return (entries || []).map((entry) => {
    const hook = { type: "command", command: absolutizeCommand(entry.command, kiroHome) };
    if (typeof entry.timeout === "number") hook.timeout = entry.timeout;
    const group = { hooks: [hook] };
    if (entry.matcher) group.matcher = entry.matcher;
    return group;
  });
}

function dedupeGroups(existing, incoming) {
  const seen = new Set();
  const out = [];
  for (const group of [...(existing || []), ...incoming]) {
    const key = JSON.stringify((group.hooks || []).map((h) => h.command).sort());
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(group);
  }
  return out;
}

function buildHooks(source, kiroHome) {
  const hooks = {};
  for (const [cursorEvent, entries] of Object.entries(source.hooks || {})) {
    const kiroEvent = EVENT_MAP[cursorEvent];
    if (!kiroEvent) continue;
    hooks[kiroEvent] = dedupeGroups(
      hooks[kiroEvent],
      convertEvent(entries, kiroHome)
    );
  }
  return hooks;
}

/** Human-readable, unique name derived from the hook command. */
function hookNameForCommand(command, trigger) {
  const clean = String(command).trim().replace(/["']+$/g, "");
  const base = path.basename(clean).replace(/\.js$/i, "");
  return base || `orchestra-${String(trigger).toLowerCase()}`;
}

/**
 * Convert one Cursor hooks.json event array to Kiro V3 standalone hook
 * definitions. Kiro matchers apply to SubagentStop; the Cursor prompt
 * "matcher" is a Cursor artifact and is intentionally not copied.
 */
function convertStandaloneEvent(entries, trigger, kiroHome) {
  const hooks = [];
  for (const entry of entries || []) {
    if (!entry || typeof entry.command !== "string") continue;
    const hook = {
      name: hookNameForCommand(entry.command, trigger),
      trigger,
    };
    if (trigger === "SubagentStop" && entry.matcher) {
      hook.matcher = entry.matcher;
    }
    hook.action = {
      type: "command",
      command: absolutizeCommand(entry.command, kiroHome),
    };
    if (typeof entry.timeout === "number") hook.timeout = entry.timeout;
    hooks.push(hook);
  }
  return hooks;
}

/**
 * Build the standalone global hook document Kiro CLI V3 loads from
 * ~/.kiro/hooks/*.json. Unsupported Cursor-only fields such as loop_limit
 * are deliberately omitted.
 */
function buildStandaloneHooks(source, kiroHome) {
  const hooks = [];
  for (const [cursorEvent, entries] of Object.entries(source.hooks || {})) {
    const trigger = EVENT_MAP[cursorEvent];
    if (!trigger) continue;
    hooks.push(...convertStandaloneEvent(entries, trigger, kiroHome));
  }
  return { version: "v1", hooks };
}

function standaloneHooksPath(kiroHome) {
  return path.join(kiroHome, "hooks", "orchestra-hooks.json");
}

/** Write the standalone document; returns its path. dryRun writes nothing. */
function writeStandaloneHooks(document, kiroHome, dryRun) {
  const dest = standaloneHooksPath(kiroHome);
  if (!dryRun) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, `${JSON.stringify(document, null, 2)}\n`);
  }
  return dest;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const hooksSrc = path.join(ROOT, "bundle", "hooks.json");
  const settingsPath = path.join(opts.kiroHome, "settings.json");

  if (!fs.existsSync(hooksSrc)) {
    console.error(`ERROR: source hooks.json not found: ${hooksSrc}`);
    process.exit(1);
  }

  const source = JSON.parse(fs.readFileSync(hooksSrc, "utf8"));

  let settings = {};
  if (fs.existsSync(settingsPath)) {
    try { settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")); } catch {}
  }
  if (!settings || typeof settings !== "object") settings = {};
  settings.hooks = settings.hooks || {};

  const newHooks = buildHooks(source, opts.kiroHome);
  for (const [event, groups] of Object.entries(newHooks)) {
    settings.hooks[event] = dedupeGroups(settings.hooks[event], groups);
  }

  const out = JSON.stringify(settings, null, 2) + "\n";
  const standalone = buildStandaloneHooks(source, opts.kiroHome);
  const standalonePath = standaloneHooksPath(opts.kiroHome);
  if (opts.dryRun) {
    console.log(`DRY RUN: would write ${settingsPath}`);
    console.log(out);
    console.log(`DRY RUN: would write ${standalonePath}`);
    console.log(`${JSON.stringify(standalone, null, 2)}\n`);
  } else {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, out);
    console.log(`  Merged orchestra hooks -> ${settingsPath}`);
    const written = writeStandaloneHooks(standalone, opts.kiroHome, false);
    console.log(`  Wrote Kiro V3 global hooks -> ${written}`);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  EVENT_MAP,
  absolutizeCommand,
  convertEvent,
  dedupeGroups,
  buildHooks,
  hookNameForCommand,
  convertStandaloneEvent,
  buildStandaloneHooks,
  standaloneHooksPath,
  writeStandaloneHooks,
  parseArgs,
  main,
};
