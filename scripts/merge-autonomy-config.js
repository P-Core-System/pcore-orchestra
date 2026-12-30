#!/usr/bin/env node
/**
 * merge-autonomy-config.js — apply orchestra autonomy defaults during install.
 *
 * Usage:
 *   node scripts/merge-autonomy-config.js --cursor [--cursor-home PATH]
 *   node scripts/merge-autonomy-config.js --opencode [--opencode-home PATH]
 *   node scripts/merge-autonomy-config.js --all
 *
 * Preserves: Cursor auth/model caches; OpenCode mcp.* secrets.
 * Writes: permissions.json, sandbox.json; merges cli-config + opencode.json.
 * The opencode.json side works in native V2 shapes only — both the bundle
 * profile and the user's existing config are run through
 * lib/opencode-v2.js (migrateConfig) before merging, so an install also
 * upgrades a legacy V1 config in place (behavior-preserving; verified by
 * scripts/test-opencode-v2.js oracle round-trips).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const {
  sanitizeOpenCodeConfig,
  normalizeInstructions,
  MIN_TOOL_OUTPUT_VERSION,
} = require("./lib/opencode-config-sanitize.js");
const {
  applyTokenProfile,
  filterBroadInstructions,
  NARROW_INSTRUCTIONS,
} = require("./lib/opencode-token-profile.js");
const { migrateConfig, permissionReplaceActions } = require("./lib/opencode-v2.js");
const { getOpenCodeVersion } = require("./lib/opencode-version.js");
const { buildManagedOpenCodeProfile } = require("./lib/opencode-managed-state.js");

const ROOT = path.resolve(__dirname, "..");
const CONFIG = path.join(ROOT, "bundle", "config");
const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();

function expandHome(value) {
  if (typeof value !== "string") return value;
  return value
    .replace(/\$HOME/g, HOME)
    .replace(/^~\//, HOME + path.sep)
    .replace(/^~(?=[\\/]|$)/, HOME);
}

function expandDeep(value) {
  if (Array.isArray(value)) return value.map(expandDeep);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = expandDeep(v);
    return out;
  }
  return expandHome(value);
}

function readJson(file, fallback = null) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}

function uniq(arr) {
  return [...new Set((arr || []).filter((x) => typeof x === "string"))];
}

function backup(file) {
  if (!fs.existsSync(file)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = `${file}.bak.${stamp}`;
  fs.copyFileSync(file, dest);
  return dest;
}

function mergeCliAutonomy(cursorHome) {
  const patch = readJson(path.join(CONFIG, "cursor", "cli-autonomy.json"));
  if (!patch) throw new Error("missing bundle/config/cursor/cli-autonomy.json");
  const destPath = path.join(cursorHome, "cli-config.json");
  const dest = readJson(destPath, { version: 1, permissions: { allow: [], deny: [] } });
  backup(destPath);

  dest.permissions = dest.permissions || { allow: [], deny: [] };
  dest.permissions.allow = uniq([
    ...(dest.permissions.allow || []),
    ...(patch.permissions?.allow || []),
  ]);
  if (Array.isArray(patch.permissions?.deny)) {
    dest.permissions.deny = uniq([
      ...(dest.permissions.deny || []),
      ...patch.permissions.deny,
    ]);
  }

  dest.approvalMode = patch.approvalMode || dest.approvalMode || "unrestricted";
  dest.autoAcceptWebSearch =
    patch.autoAcceptWebSearch !== undefined
      ? patch.autoAcceptWebSearch
      : dest.autoAcceptWebSearch;
  dest.webFetchDomainAllowlist = uniq([
    ...(dest.webFetchDomainAllowlist || []),
    ...(patch.webFetchDomainAllowlist || []),
  ]);
  if (patch.sandbox) {
    dest.sandbox = { ...(dest.sandbox || {}), ...patch.sandbox };
  }

  writeJson(destPath, dest);
  console.log("  Merged Cursor CLI autonomy ->", destPath);
}

function writeCursorPermissions(cursorHome) {
  const src = readJson(path.join(CONFIG, "cursor", "permissions.json"));
  if (!src) throw new Error("missing bundle/config/cursor/permissions.json");
  const destPath = path.join(cursorHome, "permissions.json");
  backup(destPath);
  const existing = readJson(destPath, {});
  const merged = {
    terminalAllowlist: uniq([
      ...(existing.terminalAllowlist || []),
      ...(src.terminalAllowlist || []),
    ]),
    mcpAllowlist: uniq([...(existing.mcpAllowlist || []), ...(src.mcpAllowlist || [])]),
    autoRun: {
      allow_instructions: uniq([
        ...(existing.autoRun?.allow_instructions || []),
        ...(src.autoRun?.allow_instructions || []),
      ]),
      block_instructions: uniq([
        ...(existing.autoRun?.block_instructions || []),
        ...(src.autoRun?.block_instructions || []),
      ]),
    },
  };
  writeJson(destPath, merged);
  console.log("  Updated Cursor permissions.json ->", destPath);
}

function writeCursorSandbox(cursorHome) {
  const src = expandDeep(readJson(path.join(CONFIG, "cursor", "sandbox.json")));
  if (!src) throw new Error("missing bundle/config/cursor/sandbox.json");
  const destPath = path.join(cursorHome, "sandbox.json");
  backup(destPath);
  const existing = expandDeep(readJson(destPath, {})) || {};
  const merged = {
    type: src.type || existing.type || "workspace_readwrite",
    enableSharedBuildCache:
      src.enableSharedBuildCache ?? existing.enableSharedBuildCache ?? true,
    additionalReadwritePaths: uniq([
      ...(existing.additionalReadwritePaths || []),
      ...(src.additionalReadwritePaths || []),
    ]),
    additionalReadonlyPaths: uniq([
      ...(existing.additionalReadonlyPaths || []),
      ...(src.additionalReadonlyPaths || []),
    ]),
    networkPolicy: {
      ...(existing.networkPolicy || {}),
      ...(src.networkPolicy || {}),
      allow: uniq([
        ...(existing.networkPolicy?.allow || []),
        ...(src.networkPolicy?.allow || []),
      ]),
      deny: uniq([
        ...(existing.networkPolicy?.deny || []),
        ...(src.networkPolicy?.deny || []),
      ]),
    },
  };
  writeJson(destPath, merged);
  console.log("  Updated Cursor sandbox.json ->", destPath);
}

const DEAD_OR_UNRELIABLE_MODELS = new Set([
  // Dead / removed from catalog
  "opencode/hy3-free",
  "opencode/x-preview-f-free",
  // Region-blocked (Myanmar and other locales)
  "opencode/muse-spark-1.2-contributor-free",
  "opencode/muse-spark-1.3-contributor-free",
  "opencode/muse-spark-1.2",
  "opencode/ling-3.0-flash-fin-free",
  // Timeout / server errors / not supported
  "opencode/deepseek-v4-flash-free",
  "opencode/nemotron-3-ultra-free",
  "opencode/nemotron-3.5-lightning-free",
  "opencode/north-mini-code-free",
  "opencode/ling-3.0-flash-free",
]);

/**
 * Load the live free-model cache + pools for an OpenCode home.
 * Returns null when absent/empty (offline first-run) so callers can fall
 * back to the static deny-list above.
 */
function loadFreeModelCache(opencodeHome) {
  const cacheFile = path.join(opencodeHome, "state", "free-models.json");
  const poolsFile = path.join(opencodeHome, "state", "model-pools.json");
  const probesFile = path.join(opencodeHome, "state", "probes.json");
  const cache = readJson(cacheFile);
  if (!cache || !Array.isArray(cache.models) || cache.models.length === 0) {
    return null;
  }
  const poolsData = readJson(poolsFile, {});
  const pools = (poolsData && poolsData.pools) || {};
  const probes = readJson(probesFile) || {};
  return { models: cache.models, modelSet: new Set(cache.models), pools, probes };
}

/** Pick primary (light free) + heavy fallback from cache pools — no hardcoded IDs.
 * Verified-reachable models (per probes.json) are preferred over unverified ones.
 */
function pickCacheModels(cache) {
  const inModels = (id) => cache.modelSet.has(id);
  const light = ((cache.pools.light || []).map((e) => e.id) || []).filter(inModels);
  const heavy = ((cache.pools.heavy || []).map((e) => e.id) || []).filter(inModels);
  const frontend = ((cache.pools.frontend || []).map((e) => e.id) || []).filter(inModels);

  const probes = cache.probes || {};
  function isReachable(id) {
    return probes[id] && probes[id].reachable === true;
  }
  function stabilityScore(id) {
    return (probes[id] && probes[id].stability_score) || 0;
  }

  // Primary: highest-stability probe-reachable free model (any pool), not light-only.
  const reachableAll = cache.models
    .filter((id) => !DEAD_OR_UNRELIABLE_MODELS.has(`opencode/${id}`))
    .filter(isReachable)
    .sort((a, b) => stabilityScore(b) - stabilityScore(a) || (light.includes(a) ? -1 : 1) - (light.includes(b) ? -1 : 1));
  const primary =
    reachableAll[0] ||
    reachableLight[0] ||
    light[0] ||
    cache.models[0];

  const reachableHeavy = heavy.filter((id) => isReachable(id) && id !== primary).sort((a, b) => stabilityScore(b) - stabilityScore(a));
  // Prefer probe-reachable models only; high-ctx heavy (e.g. nemotron-3-ultra) only when live
  const reachableOther = [frontend, cache.models]
    .flat()
    .filter((id) => id !== primary && isReachable(id))
    .sort((a, b) => stabilityScore(b) - stabilityScore(a));
  const heavyId =
    reachableHeavy[0] ||
    reachableOther[0] ||
    primary;
  return { primary: `opencode/${primary}`, heavy: `opencode/${heavyId}` };
}

function bareModel(model) {
  return typeof model === "string" && model.includes("/")
    ? model.slice(model.lastIndexOf("/") + 1)
    : model;
}

/**
 * Strip free-tier per-agent model IDs so agents inherit the main/global model.
 * Cache-backed: free-tier refs absent from live catalog OR probes-unreachable
 * are deleted (inherit). Static deny-list only when cache is absent.
 * Custom/paid non-opencode models are never touched.
 */
function patchUnreliableAgentModels(dest, opencodeHome, managedAgentNames) {
  const agents = dest.agents || {};
  const cache = loadFreeModelCache(opencodeHome);

  for (const [name, cfg] of Object.entries(agents)) {
    // agents.title is the small/title model — owned by update-free-models,
    // never inherit-stripped (V1 small_model was never touched either).
    if (name === "title") continue;
    if (managedAgentNames && !managedAgentNames.has(name)) continue;
    if (!cfg || typeof cfg !== "object" || !cfg.model) continue;
    const bare = bareModel(cfg.model);
    const isOpencodeFree =
      String(cfg.model).startsWith("opencode/") || String(bare).endsWith("-free");
    if (!isOpencodeFree) continue; // leave paid/custom alone

    let shouldInherit = false;
    if (cache) {
      const inModelSet = cache.modelSet.has(bare);
      const isReachable =
        cache.probes && cache.probes[bare]
          ? cache.probes[bare].reachable === true
          : true; // no probe data → keep only if still in catalog
      shouldInherit = !inModelSet || !isReachable;
    } else {
      shouldInherit = DEAD_OR_UNRELIABLE_MODELS.has(cfg.model);
    }

    // Always prefer inherit for free-tier agent models (no per-agent pin).
    if (shouldInherit || String(cfg.model).startsWith("opencode/")) {
      delete cfg.model;
    }
  }
}

/** Offline fallback: prefer installed global model; else any free-tier agent ref. */
function pickOfflineModels(dest) {
  const titleModel = dest.agents && dest.agents.title && dest.agents.title.model;
  if (dest.model) return { primary: dest.model, heavy: titleModel || dest.model };
  if (titleModel) return { primary: titleModel, heavy: titleModel };
  const models = new Set();
  const agents = dest.agents || {};
  for (const cfg of Object.values(agents)) {
    if (cfg && cfg.model && String(cfg.model).startsWith("opencode/")) {
      models.add(cfg.model.split("/").pop());
    }
  }
  const primary =
    models.size > 0 ? `opencode/${[...models][0]}` : undefined;
  return { primary, heavy: primary };
}

function mergeOrchestraAgents(dest, patchAgents) {
  dest.agents = dest.agents || {};
  for (const [name, cfg] of Object.entries(patchAgents || {})) {
    if (name === "orchestra" || name.startsWith("orchestra-")) {
      const existing = dest.agents[name] || {};
      const bundleSteps = cfg.steps || 200;
      const userSteps = existing.steps || 0;
      const { model: _ignoreModel, ...rest } = cfg || {};
      dest.agents[name] = { ...rest, steps: Math.max(bundleSteps, userSteps) };
      // Inherit: never pin conductor/phase agent models from the bundle
      if (dest.agents[name].model && String(dest.agents[name].model).startsWith("opencode/")) {
        delete dest.agents[name].model;
      }
    }
  }
}

function mergeOpenCodeAutonomy(opencodeHome) {
  const rawPatch = readJson(path.join(CONFIG, "opencode", "autonomy.json"));
  if (!rawPatch) throw new Error("missing bundle/config/opencode/autonomy.json");
  const runtimeVersion = getOpenCodeVersion();
  const managed = buildManagedOpenCodeProfile(rawPatch, { version: runtimeVersion });
  const patch = managed.config;
  const managedAgentNames = new Set(Object.keys(patch.agents || {}));
  const destPath = path.join(opencodeHome, "opencode.json");
  const dest = migrateConfig(
    readJson(destPath, { $schema: "https://opencode.ai/config.json" })
  ); // user config → native V2 (legacy V1 upgraded in place)
  backup(destPath);

  // Preserve MCP / secrets entirely
  const mcp = dest.mcp;

  if (patch.model) dest.model = patch.model;
  if (patch.agents && patch.agents.title) {
    dest.agents = dest.agents || {};
    dest.agents.title = { ...patch.agents.title };
  }
  if (patch.default_agent) dest.default_agent = patch.default_agent;
  dest.compaction = { ...(dest.compaction || {}), ...(patch.compaction || {}) };
  if (patch.tool_output && managed.supportsToolOutput) {
    dest.tool_output = { ...(dest.tool_output || {}), ...patch.tool_output };
  }
  if (patch.watcher) dest.watcher = { ...(dest.watcher || {}), ...patch.watcher };
  if (patch.snapshots !== undefined) dest.snapshots = patch.snapshots;
  // permissions[]: patch entries replace same-action groups in place —
  // exactly the old {...dest.permission, ...patch.permission} semantics.
  dest.permissions = permissionReplaceActions(dest.permissions, patch.permissions);
  mergeOrchestraAgents(dest, patch.agents);
  patchUnreliableAgentModels(dest, opencodeHome, managedAgentNames);

  // Replace broad instruction globs (do not union — union kept **/templates/** forever)
  if (patch.instructions) {
    const incoming = normalizeInstructions(patch.instructions) || NARROW_INSTRUCTIONS;
    dest.instructions = incoming;
  } else {
    const existing = filterBroadInstructions(normalizeInstructions(dest.instructions) || []);
    dest.instructions =
      existing.length > 0 ? existing : [...NARROW_INSTRUCTIONS];
  }

  const toolOk = managed.supportsToolOutput;
  applyTokenProfile(dest, { supportsToolOutput: toolOk, managedAgentNames });
  if (patch.providers) {
    dest.providers = dest.providers || {};
    for (const [k, v] of Object.entries(patch.providers)) {
      // Capture dest's models BEFORE the shallow spread: {...dest, ...v}
      // would replace `models` wholesale, silently dropping user/profile
      // model entries (the follow-up spread below then became a no-op).
      const destModels = dest.providers[k] && dest.providers[k].models;
      dest.providers[k] = { ...(dest.providers[k] || {}), ...v };
      if (v.models) {
        dest.providers[k].models = { ...(destModels || {}), ...v.models };
      }
    }
  }
  if (mcp) dest.mcp = mcp;

  const { config: sanitized, removed, fixed } =
    sanitizeOpenCodeConfig(dest, { version: runtimeVersion || "0.0.0" });
  if (removed.length > 0) {
    console.log(
      "  Stripped unsupported opencode.json keys:",
      removed.join(", "),
      `(OpenCode ${runtimeVersion || "unknown"}; need >= ${MIN_TOOL_OUTPUT_VERSION} for tool_output)`
    );
  }
  if (fixed.length > 0) {
    console.log("  Normalized opencode.json fields:", fixed.join(", "));
  } else if (sanitized.tool_output) {
    console.log("  tool_output limits applied (OpenCode", (runtimeVersion || "unknown") + ")");
  }

  writeJson(destPath, sanitized);
  console.log("  Merged OpenCode autonomy ->", destPath);
  console.log("  Token profile: narrow instructions, skill deny-by-default, phase reasoning tuned");
  console.log("  Tip: start OpenCode with --auto for session auto-approve");
}

function parseArgs(argv) {
  const out = {
    cursor: false,
    opencode: false,
    cursorHome: process.env.CURSOR_HOME || path.join(HOME, ".cursor"),
    opencodeHome:
      process.env.OPENCODE_CONFIG_DIR || path.join(HOME, ".config", "opencode"),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--all") {
      out.cursor = true;
      out.opencode = true;
    } else if (a === "--cursor") out.cursor = true;
    else if (a === "--opencode") out.opencode = true;
    else if (a === "--cursor-home") out.cursorHome = argv[++i];
    else if (a === "--opencode-home") out.opencodeHome = argv[++i];
  }
  if (!out.cursor && !out.opencode) {
    out.cursor = true;
    out.opencode = true;
  }
  return out;
}

function validateCursorAgentModels(repoRoot) {
  const agentsDir = path.join(repoRoot, "bundle", "agents");
  if (!fs.existsSync(agentsDir)) return;
  const required = [
    "orchestra.md",
    "orchestra-planner.md",
    "orchestra-implementer.md",
    "orchestra-verifier.md",
    "orchestra-reviewer.md",
  ];
  let ok = 0;
  for (const f of required) {
    const fp = path.join(agentsDir, f);
    if (!fs.existsSync(fp)) {
      console.warn(`  Missing agent: ${fp}`);
      continue;
    }
    const text = fs.readFileSync(fp, "utf8");
    if (/^model:\s*composer-2\.5/m.test(text)) {
      ok += 1;
    } else {
      console.warn(
        `  ${f}: missing or wrong model frontmatter (expected model: composer-2.5)`
      );
    }
  }
  console.log(`  Validated ${ok}/${required.length} Cursor agents pinned to composer-2.5`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  console.log("==> Applying orchestra autonomy config");
  if (opts.cursor) {
    mergeCliAutonomy(opts.cursorHome);
    writeCursorPermissions(opts.cursorHome);
    writeCursorSandbox(opts.cursorHome);
    console.log(
      "  Manual: Cursor Settings → Agents → Approvals & Execution → Auto-review"
    );
    console.log(
      "  Manual: Cursor model picker → Composer 2.5 (standard) or run scripts/setup-cursor-model.sh"
    );
    validateCursorAgentModels(ROOT);
  }
  if (opts.opencode) {
    fs.mkdirSync(opts.opencodeHome, { recursive: true });
    mergeOpenCodeAutonomy(opts.opencodeHome);
  }
  console.log("==> Autonomy config done");
}

main();
