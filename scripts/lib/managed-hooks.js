"use strict";

const path = require("node:path");

const MANAGED_SCRIPT = /^orchestra-[a-z0-9-]+\.js$/i;
const SHELL_META = /[;&|<>`\r\n]/;
const UNSAFE_SERIALIZED_TARGET = /[\x00-\x1f\x7f;&|<>`$'"(){}\[\]*?!]/;

function tokenizeCommand(command) {
  if (typeof command !== "string" || !command.trim()) return null;
  const tokens = [];
  let token = "";
  let quote = null;
  let started = false;
  for (let index = 0; index < command.length; index++) {
    const char = command[index];
    if (!quote && /\s/.test(char)) {
      if (started) { tokens.push(token); token = ""; started = false; }
      continue;
    }
    if (!quote && (char === '"' || char === "'")) {
      quote = char;
      started = true;
      continue;
    }
    if (quote && char === quote) {
      quote = null;
      continue;
    }
    if (char === "\\" && quote === '"') {
      const next = command[index + 1];
      if (next && /["$`]/.test(next)) { token += next; index++; started = true; continue; }
    }
    if ((!quote || quote === '"') && char === "$" && command[index - 1] !== "\\") return null;
    if ((!quote || quote === '"') && SHELL_META.test(char)) return null;
    token += char;
    started = true;
  }
  if (quote) return null;
  if (started) tokens.push(token);
  return tokens;
}

function normalizeTarget(target) {
  if (typeof target !== "string" || !target) return null;
  if (/^(?:\\\\|\/\/)[?.][\\/]/.test(target)) return null;
  if (/^\\\\/.test(target)) {
    const root = target.match(/^\\\\([^\\/]+)[\\/]+([^\\/]+)(?:[\\/]|$)/);
    if (!root) return null;
    const normalized = path.win32.normalize(target).replace(/\\/g, "/");
    return { key: `unc:${normalized.toLowerCase()}`, target: normalized, platform: "windows-unc" };
  }
  if (/^[a-z]:[\\/]/i.test(target)) {
    const normalized = path.win32.normalize(target).replace(/\\/g, "/");
    return { key: `drive:${normalized.toLowerCase()}`, target: normalized, platform: "windows-drive" };
  }
  if (target.startsWith("/")) {
    const normalized = path.posix.normalize(target);
    return { key: `posix:${normalized}`, target: normalized, platform: "posix" };
  }
  if (target.startsWith("\\") || target.includes("\\")) {
    const normalized = path.win32.normalize(target).replace(/\\/g, "/").replace(/^\.\//, "");
    return { key: `win-relative:${normalized.toLowerCase()}`, target: normalized, platform: "windows-relative" };
  }
  const normalized = path.posix.normalize(target.replace(/^\.\//, ""));
  return { key: `relative:${normalized}`, target: normalized, platform: "posix-relative" };
}

function parseManagedCommand(command) {
  const tokens = tokenizeCommand(command);
  if (!tokens || tokens.length < 2 || !/^node(?:\.exe)?$/i.test(tokens[0])) return null;
  const normalized = normalizeTarget(tokens[1]);
  if (!normalized) return null;
  const segments = normalized.target.split("/");
  const script = segments.at(-1);
  if (!MANAGED_SCRIPT.test(script) || segments.at(-2)?.toLowerCase() !== "hooks") return null;
  return { launcher: tokens[0], script: script.toLowerCase(), args: tokens.slice(2), ...normalized };
}

function managedScriptTarget(home, script) {
  if (typeof home !== "string" || !home || !MANAGED_SCRIPT.test(script)) return null;
  const windows = /^\\\\/.test(home) || /^[a-z]:[\\/]/i.test(home) || home.includes("\\");
  const separator = windows ? "\\" : "/";
  return `${home.replace(/[\\/]+$/, "")}${separator}hooks${separator}${script}`;
}

/** Serialize only a managed Node target. This validates text and never executes it. */
function serializeManagedCommand(target, launcher = "node") {
  if (!/^node(?:\.exe)?$/i.test(launcher) || UNSAFE_SERIALIZED_TARGET.test(target || "")) return null;
  const normalized = normalizeTarget(target);
  if (!normalized) return null;
  const segments = normalized.target.split("/");
  if (segments.at(-2)?.toLowerCase() !== "hooks" || !MANAGED_SCRIPT.test(segments.at(-1))) return null;
  return `${launcher} "${target}"`;
}

function serializeManagedHook(home, script, launcher = "node") {
  const target = managedScriptTarget(home, script);
  return target && serializeManagedCommand(target, launcher);
}

function trustedProjection(incoming, nested) {
  const targets = new Set();
  for (const item of incoming || []) {
    const hooks = nested ? item?.hooks || [] : [item];
    for (const hook of hooks) {
      const parsed = parseManagedCommand(hook?.command);
      if (parsed && parsed.args.length === 0) {
        targets.add(parsed.key);
        if (parsed.platform === "posix-relative") {
          targets.add(`win-relative:${parsed.target.toLowerCase()}`);
        }
      }
    }
  }
  return targets;
}

function isOwnedCommand(command, trustedTargets) {
  const parsed = parseManagedCommand(command);
  return Boolean(parsed && trustedTargets.has(parsed.key));
}

function mergeFlatEntries(existing, incoming) {
  const trusted = trustedProjection(incoming, false);
  const foreign = (existing || []).filter((entry) => !isOwnedCommand(entry?.command, trusted));
  return [...foreign, ...(incoming || [])];
}

function classifyGroup(group, trusted) {
  const hooks = Array.isArray(group?.hooks) ? group.hooks : [];
  const managed = hooks.filter((hook) => isOwnedCommand(hook?.command, trusted)).length;
  if (managed === 0) return "foreign";
  return managed === hooks.length ? "managed" : "ambiguous";
}

function partitionNestedGroups(groups, expected) {
  const trusted = trustedProjection(expected, true);
  const partition = { managed: [], ambiguous: [], foreign: [] };
  for (const group of groups || []) partition[classifyGroup(group, trusted)].push(group);
  return partition;
}

function mergeNestedGroups(existing, incoming, onAmbiguous = () => {}) {
  const partition = partitionNestedGroups(existing, incoming);
  for (const group of partition.ambiguous) onAmbiguous(group);
  return [...partition.foreign, ...partition.ambiguous, ...(incoming || [])];
}

function managedFlatEntries(entries, expected) {
  const trusted = trustedProjection(expected, false);
  return (entries || []).filter((entry) => isOwnedCommand(entry?.command, trusted));
}

function managedNestedGroups(groups, expected) {
  return partitionNestedGroups(groups, expected).managed;
}

module.exports = {
  tokenizeCommand,
  normalizeTarget,
  parseManagedCommand,
  managedScriptTarget,
  serializeManagedCommand,
  serializeManagedHook,
  trustedProjection,
  isOwnedCommand,
  mergeFlatEntries,
  classifyGroup,
  partitionNestedGroups,
  mergeNestedGroups,
  managedFlatEntries,
  managedNestedGroups,
};
