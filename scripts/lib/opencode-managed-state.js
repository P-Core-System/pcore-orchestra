"use strict";

const path = require("node:path");
const { INDEXED_SKILLS } = require("./context-budget.js");
const { sanitizeOpenCodeConfig } = require("./opencode-config-sanitize.js");
const { applyTokenProfile } = require("./opencode-token-profile.js");
const { migrateConfig, permissionReplaceActions } = require("./opencode-v2.js");
const { supportsToolOutput } = require("./opencode-version.js");

const UNKNOWN_RUNTIME_VERSION = "0.0.0";

function buildManagedOpenCodeProfile(rawPatch, options = {}) {
  const version = typeof options.version === "string" && options.version
    ? options.version
    : UNKNOWN_RUNTIME_VERSION;
  const config = migrateConfig(rawPatch || {});
  config.permissions = permissionReplaceActions([], config.permissions);
  applyTokenProfile(config, { supportsToolOutput: supportsToolOutput(version) });
  const sanitized = sanitizeOpenCodeConfig(config, { version });
  return { ...sanitized, version: options.version || null };
}

function managedPermissionSlice(actual, expected) {
  const actions = new Set((expected || []).filter(Boolean).map((entry) => entry.action));
  return (Array.isArray(actual) ? actual : []).filter((entry) => entry && actions.has(entry.action));
}

function buildLazySkillCatalog(skills) {
  const rows = (skills || [])
    .filter((skill) => skill && typeof skill.name === "string" && skill.name)
    .map((skill) => ({
      name: skill.name,
      description: typeof skill.description === "string" ? skill.description.slice(0, 220) : "",
    }))
    .sort((left, right) => left.name.localeCompare(right.name) || left.description.localeCompare(right.description));
  const unique = new Map();
  for (const row of rows) {
    if (!INDEXED_SKILLS.has(row.name) && !unique.has(row.name)) unique.set(row.name, row);
  }
  const lazy = [...unique.values()];
  return {
    version: 1,
    purpose: "Lazy skill catalog. These skills are NOT in the per-request system prompt index. Read one only when the task needs it.",
    howToUse: "Load on demand: read <config>/lazy/skills/<rootKey>/<name>/SKILL.md, or re-index by adding the name to INDEXED_SKILLS in scripts/lib/context-budget.js and re-running the diet.",
    count: lazy.length,
    skills: lazy,
  };
}

function lazySkillRootKey(skillRoot, home) {
  const root = path.resolve(skillRoot);
  const base = path.resolve(home);
  const relative = path.relative(base, root);
  const label = relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
    ? path.join("~", relative)
    : root;
  return label.replace(/[^\w]+/g, "_");
}

module.exports = {
  UNKNOWN_RUNTIME_VERSION,
  buildLazySkillCatalog,
  buildManagedOpenCodeProfile,
  lazySkillRootKey,
  managedPermissionSlice,
};
