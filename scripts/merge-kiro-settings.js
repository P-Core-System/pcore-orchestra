#!/usr/bin/env node
"use strict";

/**
 * Merge orchestra hooks into a Kiro IDE settings.json.
 *
 * Converts bundle/hooks.json (Cursor event names, relative commands) to the
 * Kiro settings hooks schema (PascalCase events, nested matcher/hooks arrays,
 * absolute commands anchored at the Kiro home). All other settings keys
 * (model, security, permissions, mcpServers, ...) are preserved untouched.
 * Idempotent: hook entries are deduped by command string.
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

// Cursor hooks.json event -> Kiro settings.json hooks event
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

/** `node ./hooks/x.js` -> `node <kiroHome>/hooks/x.js`; other commands pass through. */
function absolutizeCommand(command, kiroHome) {
  return command.replace(/(\.\/hooks\/)/g, `${kiroHome.replace(/\\/g, "/")}/hooks/`);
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
  if (opts.dryRun) {
    console.log(`DRY RUN: would write ${settingsPath}`);
    console.log(out);
  } else {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, out);
    console.log(`  Merged orchestra hooks -> ${settingsPath}`);
  }
}

main();
