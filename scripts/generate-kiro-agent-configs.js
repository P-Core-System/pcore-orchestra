#!/usr/bin/env node
"use strict";

/**
 * Generate Kiro CLI V3 custom-agent JSON from the Orchestra Markdown agents.
 *
 * Kiro discovers global custom agents as flat files:
 *   ~/.kiro/agents/<name>.json
 * The source tree is staged separately (see install.sh/install.ps1) so Kiro
 * never has to parse the Cursor/OpenCode frontmatter directly.
 *
 * Usage:
 *   node scripts/generate-kiro-agent-configs.js <kiro-home> [--source DIR] [--check]
 *
 * `--check` reports missing/stale/drifted generated files and exits nonzero
 * without writing. All generation functions are exported for the test suite.
 */

const fs = require("node:fs");
const path = require("node:path");
const {
  splitFrontmatter,
  parseFmFields,
  walkMarkdown,
} = require("./lib/agent-frontmatter.js");
const { dedupeFlat } = require("./lib/context-budget.js");

const DEFAULT_SOURCE = path.join(__dirname, "..", "bundle", "agents");
const LEGACY_FIELDS = new Set(["allowedTools", "toolAliases", "toolsSettings"]);
const MANAGED_FIELDS = new Set([
  "name",
  "description",
  "prompt",
  "mcpServers",
  "tools",
  "resources",
  "includeMcpJson",
  "permissions",
]);

// Cursor/OpenCode capability names -> Kiro V3 tool selectors.
const TOOL_SELECTORS = new Map([
  ["read", "read"],
  ["glob", "read"],
  ["grep", "read"],
  ["fs_read", "read"],
  ["write", "write"],
  ["edit", "write"],
  ["delete", "write"],
  ["fs_write", "write"],
  ["shell", "shell"],
  ["bash", "shell"],
  ["webfetch", "web"],
  ["websearch", "web"],
  ["web", "web"],
  ["mcp", "@mcp"],
  ["task", "subagent"],
]);

// Direct Kiro built-in tool IDs accepted in addition to category selectors.
const DIRECT_TOOL_IDS = new Map(
  [
    "read_file",
    "list_directory",
    "file_search",
    "grep_search",
    "fs_write",
    "fs_append",
    "str_replace",
    "delete_file",
    "execute_bash",
    "execute_pwsh",
    "remote_web_search",
    "web_fetch",
    "invoke_sub_agent",
    "disclose_context",
    "introspect",
    "code",
    "knowledge",
    "createHook",
    "job_list",
    "job_cancel",
  ].map((id) => [id.toLowerCase(), id])
);

const SPECIAL_SELECTORS = new Map([
  ["@mcp", "@mcp"],
  ["@builtin", "@builtin"],
  ["*", "*"],
  ["subagent", "subagent"],
]);

const KIRO_CONDUCTOR_SECTION = `## Kiro runtime (native sub-agents)

You are running as a Kiro V3 custom agent. Use Kiro's native per-agent
sub-agent tools, not Cursor Task or OpenCode task syntax.

- Invoke each specialist with its own \`subagent/<agent-name>\` tool (the
  per-agent dispatch tool backed by Kiro's \`invoke_sub_agent\`). For example,
  use \`subagent/orchestra-planner\`, \`subagent/ai-trigger\`, and
  \`subagent/qa-agent\` exactly as listed in your tools.
- Run the stages in order. After every sub-agent returns, inspect its final
  response for the expected end token before starting the next stage.
- If the token is missing or reports failure, route the work back to the
  responsible agent with the returned context. Resume the same agent instead
  of restarting the stage, up to five attempts, then escalate.
- Do not emit Cursor \`Task(subagent_type=...)\` calls, OpenCode \`task\` /
  \`subagent\` payloads, or any other host-specific tool-call JSON. Kiro
  selects and executes the native sub-agent from your tool call.
- Keep the conductor role: delegate implementation, verification, and review
  work; do not perform the whole SDLC loop yourself.`;

function normalizeEol(text) {
  return String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function stripQuotes(value) {
  const text = String(value).trim();
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    return text.slice(1, -1);
  }
  return text;
}

/** Parse inline YAML arrays such as [read, write] without eval. */
function parseInlineToolList(value) {
  if (Array.isArray(value)) {
    return value.map((item) => stripQuotes(item)).filter(Boolean);
  }
  let text = String(value == null ? "" : value).trim();
  if (!text) return [];

  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1).trim();
  }

  if (text.startsWith("[")) {
    const end = text.indexOf("]");
    text = end === -1 ? text.slice(1) : text.slice(1, end);
  } else {
    // A trailing YAML comment is not part of a scalar tool list.
    text = text.replace(/\s+#.*$/, "");
  }

  return text
    .split(/[\s,]+/)
    .map((item) => stripQuotes(item))
    .filter(Boolean);
}

/**
 * Read the tools declaration from frontmatter. parseFmFields handles normal
 * inline arrays; block sequences need the raw frontmatter scan below.
 */
function readToolDeclaration(fm, fields) {
  if (fields && Array.isArray(fields.tools)) return fields.tools;

  const lines = String(fm || "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^tools\s*:\s*(.*)$/);
    if (!match) continue;

    let rest = match[1].trim();
    if (!rest || /^[>|]-?$/.test(rest)) {
      const items = [];
      for (let j = i + 1; j < lines.length; j++) {
        const line = lines[j];
        if (!line.trim() || line.trim().startsWith("#")) continue;
        if (!/^\s/.test(line)) break;
        const item = line.match(/^\s*-\s*(.+?)\s*$/);
        if (item) items.push(stripQuotes(item[1]));
        else if (items.length) break;
      }
      return items;
    }

    // Flow sequences may span lines.
    if (rest.startsWith("[") && !rest.includes("]")) {
      const parts = [rest];
      for (let j = i + 1; j < lines.length; j++) {
        parts.push(lines[j].trim());
        if (lines[j].includes("]")) break;
      }
      rest = parts.join(" ");
    }
    return parseInlineToolList(rest);
  }

  // No tools declaration in frontmatter: the caller applies full-access defaults.
  if (fields && Object.prototype.hasOwnProperty.call(fields, "tools")) {
    return parseInlineToolList(fields.tools);
  }
  return null;
}

function isTaskCapability(raw) {
  const lower = String(raw).trim().toLowerCase();
  return lower === "task" || lower === "subagent";
}

/**
 * Map one source capability to a Kiro selector. Returns null for Cursor-only
 * or otherwise unsupported names so callers can warn instead of emitting an
 * invalid Kiro tools array.
 */
function mapToolSelector(raw) {
  const value = stripQuotes(raw);
  if (!value) return null;
  const lower = value.toLowerCase();

  if (TOOL_SELECTORS.has(lower)) return TOOL_SELECTORS.get(lower);
  if (SPECIAL_SELECTORS.has(lower)) return SPECIAL_SELECTORS.get(lower);
  if (DIRECT_TOOL_IDS.has(lower)) return DIRECT_TOOL_IDS.get(lower);

  // Preserve already-qualified MCP selectors (@server or @server/tool). Kiro
  // wildcards belong to permission patterns, not the tools selector list.
  if (/^@[A-Za-z0-9_.:-]+(?:\/[A-Za-z0-9_.:-]+)*$/.test(value)) return value;
  // Preserve explicit per-agent sub-agent selectors, but never wildcards.
  if (lower.startsWith("subagent/")) {
    const name = value.slice("subagent/".length);
    if (name && !/[*?\/]/.test(name)) return `subagent/${name}`;
  }
  return null;
}

function dedupe(values) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/**
 * Expand Kiro subagent selectors from a source permission.task allowlist.
 * The catch-all deny is the normal Kiro/OpenCode baseline and is ignored;
 * explicit denies still exclude matching generated agent names.
 */
function expandTaskAllowlist(policy, agentNames) {
  if (!policy || !Array.isArray(policy.allow) || policy.allow.length === 0) return [];
  const explicitDenies = (policy.deny || []).filter((pattern) => pattern !== "*");
  const allowed = [];

  for (const name of agentNames) {
    if (!name || /[*?\/]/.test(name)) continue;
    if (!policy.allow.some((pattern) => globMatches(pattern, name))) continue;
    if (explicitDenies.some((pattern) => globMatches(pattern, name))) continue;
    allowed.push(`subagent/${name}`);
  }
  return dedupe(allowed);
}

function globToRegExp(glob) {
  const escaped = String(glob)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`);
}

function globMatches(pattern, value) {
  try {
    return globToRegExp(pattern).test(value);
  } catch {
    return false;
  }
}

function parseTaskEntry(line) {
  const clean = line.replace(/\s+#.*$/, "").trim();
  const match = clean.match(
    /^("(?:[^"\\]|\\.)*"|'[^']*'|[^:]+?)\s*:\s*(allow|deny)\s*$/i
  );
  if (!match) return null;
  return {
    pattern: stripQuotes(match[1].trim()),
    effect: match[2].toLowerCase(),
  };
}

function parseInlineTaskPolicy(text, policy) {
  const body = String(text || "").replace(/^\{/, "").replace(/\}\s*$/, "");
  const entry = /("(?:[^"\\]|\\.)*"|'[^']*'|[^,{}]+?)\s*:\s*(allow|deny)\b/gi;
  let match;
  while ((match = entry.exec(body))) {
    const parsed = parseTaskEntry(`${match[1]}:${match[2]}`);
    if (parsed) policy[parsed.effect].push(parsed.pattern);
  }
  return policy;
}

/**
 * Parse the `permission.task` map from frontmatter. This is deliberately a
 * small indentation-aware scanner for the shape used by Orchestra agents:
 *
 * permission:
 *   task:
 *     "*": deny
 *     "orchestra-*": allow
 */
function parseTaskPolicy(fm) {
  const policy = { allow: [], deny: [] };
  const lines = String(fm || "").split("\n");

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim() || raw.trim().startsWith("#")) continue;

    const inlinePermission = raw.match(/^permission\s*:\s*\{(.*)\}\s*$/);
    if (inlinePermission) {
      const task = inlinePermission[1].match(/task\s*:\s*\{([^}]*)\}/);
      if (task) parseInlineTaskPolicy(`{${task[1]}}`, policy);
      return policy;
    }

    if (!/^permission\s*:\s*$/.test(raw.trim())) continue;
    const permissionIndent = raw.match(/^\s*/)[0].length;

    for (let j = i + 1; j < lines.length; j++) {
      const taskRaw = lines[j];
      if (!taskRaw.trim() || taskRaw.trim().startsWith("#")) continue;
      const taskBaseIndent = taskRaw.match(/^\s*/)[0].length;
      if (taskBaseIndent <= permissionIndent) break;

      const taskMatch = taskRaw.trim().match(/^task\s*:\s*(.*)$/);
      if (!taskMatch) continue;
      const rest = taskMatch[1].trim();
      if (rest.startsWith("{")) {
        parseInlineTaskPolicy(rest, policy);
        return policy;
      }

      const taskIndent = taskBaseIndent;
      for (let k = j + 1; k < lines.length; k++) {
        const entryRaw = lines[k];
        if (!entryRaw.trim() || entryRaw.trim().startsWith("#")) continue;
        const entryIndent = entryRaw.match(/^\s*/)[0].length;
        if (entryIndent <= taskIndent) break;
        const parsed = parseTaskEntry(entryRaw.trim());
        if (parsed) policy[parsed.effect].push(parsed.pattern);
      }
      return policy;
    }
    return policy;
  }
  return policy;
}

function safeAgentName(name, fallback) {
  const value = String(name || "").trim();
  if (!value || value === "." || value === "..") return fallback;
  if (/[\u0000/\\]/.test(value)) return fallback;
  return value;
}

function isReference(rel) {
  return rel.split(/[\\/]/).includes("references");
}

function hasTaskAllowlist(policy) {
  return Boolean(policy && Array.isArray(policy.allow) && policy.allow.length > 0);
}

/** Bare agent names for permission `match`; tool selectors are separate. */
function expandTaskTargets(policy, agentNames) {
  return expandTaskAllowlist(policy, agentNames).map((selector) =>
    selector.slice("subagent/".length)
  );
}

/**
 * Read the scalar permission posture that Kiro V3 can enforce. Cursor/OpenCode
 * express this as top-level `readonly` and `permission.edit/bash/...` fields;
 * Kiro expresses it through permission rules and the visible tool selectors.
 */
function parsePermissionEffects(fm) {
  const effects = {};
  const lines = String(fm || "").split("\n");

  const record = (key, value) => {
    const effect = String(value || "").trim().toLowerCase();
    if (["allow", "deny", "ask", "evaluate"].includes(effect)) {
      effects[String(key).trim().toLowerCase()] = effect;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const inline = raw.match(/^permission\s*:\s*\{(.*)\}\s*$/);
    if (inline) {
      const entry = /([A-Za-z0-9_-]+)\s*:\s*(allow|deny|ask|evaluate)\b/gi;
      let match;
      while ((match = entry.exec(inline[1]))) record(match[1], match[2]);
      return effects;
    }
    if (!/^permission\s*:\s*$/.test(raw.trim())) continue;

    const permissionIndent = raw.match(/^\s*/)[0].length;
    for (let j = i + 1; j < lines.length; j++) {
      const child = lines[j];
      if (!child.trim() || child.trim().startsWith("#")) continue;
      const indent = child.match(/^\s*/)[0].length;
      if (indent <= permissionIndent) break;
      const item = child.trim().match(/^([A-Za-z0-9_-]+)\s*:\s*([A-Za-z]+)\s*$/);
      if (item) record(item[1], item[2]);
    }
    return effects;
  }
  return effects;
}

function permissionRestrictions(fm, readonly) {
  const effects = parsePermissionEffects(fm);
  const denied = (...keys) => keys.some((key) => effects[key] === "deny");
  const denyWrite = Boolean(readonly) || denied("edit", "write", "fs_write");
  return {
    effects,
    denyWrite,
    denyShell: denied("bash", "shell"),
    denyMcp: denied("mcp"),
    denyWeb: denied("webfetch", "websearch", "web_fetch", "web_search"),
  };
}

const WRITE_SELECTORS = new Set([
  "write",
  "fs_write",
  "fs_append",
  "str_replace",
  "delete_file",
]);
const SHELL_SELECTORS = new Set(["shell", "execute_bash", "execute_pwsh"]);
const WEB_SELECTORS = new Set([
  "web",
  "remote_web_search",
  "web_fetch",
  "web_search",
]);

function isDeniedSelector(selector, restrictions) {
  if (!restrictions) return false;
  if (restrictions.denyWrite && WRITE_SELECTORS.has(selector)) return true;
  if (restrictions.denyShell && SHELL_SELECTORS.has(selector)) return true;
  if (restrictions.denyMcp && selector === "@mcp") return true;
  if (restrictions.denyWeb && WEB_SELECTORS.has(selector)) return true;
  return false;
}

/**
 * Build the final Kiro tools array. A task allowlist replaces the broad
 * `subagent` category with explicit per-agent selectors, so Kiro cannot spawn
 * agents outside the source policy. Source read-only/edit-deny posture also
 * removes write selectors instead of relying only on a prompt instruction.
 */
function buildTools(sourceTools, policy, agentNames, restrictions) {
  const allowlist = hasTaskAllowlist(policy);
  const expanded = allowlist ? expandTaskAllowlist(policy, agentNames) : [];
  const selectors = [];
  const dropped = [];
  let taskSeen = false;

  for (const raw of sourceTools) {
    if (isTaskCapability(raw)) {
      taskSeen = true;
      if (allowlist) {
        selectors.push(...expanded);
      } else {
        selectors.push("subagent");
      }
      continue;
    }
    const mapped = mapToolSelector(raw);
    if (!mapped) {
      dropped.push(String(raw));
      continue;
    }
    if (isDeniedSelector(mapped, restrictions)) continue;
    selectors.push(mapped);
  }

  // The allowlist itself is the grant: include its expanded selectors even
  // if a source omitted the legacy `task` capability from its tools list.
  if (allowlist && !taskSeen) selectors.push(...expanded);

  return { tools: dedupe(selectors), dropped };
}

function buildPermissions(policy, agentNames, restrictions) {
  const rules = [{ capability: "all", effect: "allow" }];
  if (restrictions?.denyWrite) {
    rules.push({ capability: "fs_write", effect: "deny" });
  }
  if (restrictions?.denyShell) {
    rules.push({ capability: "shell", effect: "deny" });
  }
  if (restrictions?.denyMcp) {
    rules.push({ capability: "mcp", effect: "deny" });
  }
  if (restrictions?.denyWeb) {
    rules.push({ capability: "web_fetch", effect: "deny" });
    rules.push({ capability: "web_search", effect: "deny" });
  }
  if (hasTaskAllowlist(policy)) {
    rules.push({
      capability: "subagent",
      match: expandTaskTargets(policy, agentNames),
      effect: "allow",
    });
  }
  return { rules };
}

function buildPrompt(agent) {
  const body = normalizeEol(agent.body).replace(/^\uFEFF/, "");
  if (agent.name !== "orchestra") return body;
  return `${KIRO_CONDUCTOR_SECTION}\n\n---\n\n${body}`;
}

function isEmptyLegacyHooks(value) {
  if (Array.isArray(value)) return value.length === 0;
  if (value && typeof value === "object") return Object.keys(value).length === 0;
  return value == null;
}

/**
 * Merge generated V3 fields over a pre-existing config. Unknown top-level
 * user fields (model, welcomeMessage, includePowers, custom extensions) are
 * preserved; fields owned by the generator are repaired deterministically.
 */
function buildAgentConfig(agent, agentNames, existing) {
  const current = existing && typeof existing === "object" && !Array.isArray(existing)
    ? existing
    : {};
  const policy = parseTaskPolicy(agent.fm);
  const restrictions = permissionRestrictions(agent.fm, agent.readonly === true);
  const { tools } = buildTools(agent.sourceTools, policy, agentNames, restrictions);

  const config = {
    name: agent.name,
    description: agent.description,
    prompt: buildPrompt(agent),
    mcpServers:
      current.mcpServers &&
      typeof current.mcpServers === "object" &&
      !Array.isArray(current.mcpServers)
        ? current.mcpServers
        : {},
    tools,
    resources: Array.isArray(current.resources) ? current.resources : [],
    includeMcpJson: true,
    permissions: buildPermissions(policy, agentNames, restrictions),
  };

  const preserveKeys = Object.keys(current)
    .filter(
      (key) =>
        !MANAGED_FIELDS.has(key) &&
        !LEGACY_FIELDS.has(key) &&
        key !== "hooks"
    )
    .sort();
  for (const key of preserveKeys) config[key] = current[key];

  // Current V3 inline hooks are valid user configuration; only the old empty
  // generated hooks object/array is dropped.
  if (!isEmptyLegacyHooks(current.hooks)) config.hooks = current.hooks;

  return config;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function readSourceAgents(sourceDir) {
  const files = walkMarkdown(sourceDir)
    .map((file) => ({ file, rel: path.relative(sourceDir, file) }))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const entries = [];
  for (const item of files) {
    if (isReference(item.rel)) continue;
    const raw = fs.readFileSync(item.file, "utf8");
    const { fm, body } = splitFrontmatter(raw);
    const fields = fm ? parseFmFields(fm) : {};
    const fallback = path.basename(item.file, ".md");
    const name = safeAgentName(fields.name, fallback);
    const sourceTools = readToolDeclaration(fm || "", fields);
    entries.push({
      fileName: path.basename(item.file),
      rel: item.rel,
      value: {
        file: item.file,
        rel: item.rel,
        raw,
        fm: fm || "",
        body,
        name,
        description:
          (typeof fields.description === "string" && fields.description) ||
          `${name} agent`,
        readonly: fields.readonly === true,
        sourceTools:
          sourceTools === null
            ? ["read", "write", "shell", "web", "mcp", "task"]
            : sourceTools,
      },
    });
  }

  const { map, conflicts } = dedupeFlat(entries);
  const namedEntries = [...map.values()].map((agent) => ({
    fileName: `${agent.name}.json`,
    rel: agent.rel,
    value: agent,
  }));
  const named = dedupeFlat(namedEntries);
  const agents = [...named.map.values()].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );

  return {
    files,
    agents,
    conflicts: [...conflicts, ...named.conflicts],
  };
}

function expectedOutputs(source, agentsDir) {
  const agentNames = source.agents.map((agent) => agent.name);
  const outputs = new Map();
  for (const agent of source.agents) {
    const file = path.join(agentsDir, `${agent.name}.json`);
    const existing = fs.existsSync(file) ? readJson(file) : {};
    const config = buildAgentConfig(agent, agentNames, existing);
    outputs.set(agent.name, `${JSON.stringify(config, null, 2)}\n`);
  }
  return outputs;
}

function legacyNestedJsonPaths(source, agentsDir) {
  const paths = [];
  for (const { rel } of source.files) {
    if (!rel.includes("/") && !rel.includes("\\")) continue;
    paths.push(path.join(agentsDir, rel.replace(/\.md$/i, ".json")));
  }
  return paths;
}

/**
 * Old installers copied only root-level source Markdown into the discovery
 * directory. Nested-only agent names must never delete a user-authored root
 * Markdown file that happens to share the name.
 */
function rootMarkdownPaths(source, agentsDir) {
  const names = new Set();
  for (const { rel } of source.files) {
    if (!rel.includes("/") && !rel.includes("\\")) names.add(path.basename(rel));
  }
  return [...names].map((name) => path.join(agentsDir, name));
}

function removeFileIfPresent(file) {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isFile() || stat.isSymbolicLink()) {
      fs.rmSync(file, { force: true });
      return true;
    }
  } catch {
    // Missing path is already clean.
  }
  return false;
}

function run(options) {
  const kiroHome = path.resolve(options.kiroHome);
  const sourceDir = path.resolve(options.sourceDir || DEFAULT_SOURCE);
  const agentsDir = path.join(kiroHome, "agents");
  const source = readSourceAgents(sourceDir);
  const outputs = expectedOutputs(source, agentsDir);
  const legacyJson = legacyNestedJsonPaths(source, agentsDir);
  const rootMarkdown = rootMarkdownPaths(source, agentsDir);

  if (options.check) {
    const drift = [];
    for (const [name, content] of outputs) {
      const file = path.join(agentsDir, `${name}.json`);
      if (!fs.existsSync(file)) drift.push(`missing: agents/${name}.json`);
      else if (normalizeEol(fs.readFileSync(file, "utf8")) !== normalizeEol(content)) {
        drift.push(`differs: agents/${name}.json`);
      }
    }
    for (const file of legacyJson) {
      if (fs.existsSync(file)) {
        drift.push(`stale legacy nested JSON: ${path.relative(kiroHome, file)}`);
      }
    }
    for (const file of rootMarkdown) {
      if (fs.existsSync(file)) {
        drift.push(`stale duplicate Markdown: ${path.relative(kiroHome, file)}`);
      }
    }
    return { source, outputs, drift, written: 0, unchanged: 0, removed: 0 };
  }

  fs.mkdirSync(agentsDir, { recursive: true });
  let written = 0;
  let unchanged = 0;
  let removed = 0;

  for (const [name, content] of outputs) {
    const file = path.join(agentsDir, `${name}.json`);
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === content) {
      unchanged++;
    } else {
      fs.writeFileSync(file, content);
      written++;
    }
  }

  for (const file of legacyJson) {
    if (removeFileIfPresent(file)) removed++;
  }
  for (const file of rootMarkdown) {
    if (removeFileIfPresent(file)) removed++;
  }

  return { source, outputs, drift: [], written, unchanged, removed };
}

function parseArgs(argv) {
  let kiroHome = null;
  let sourceDir = DEFAULT_SOURCE;
  let check = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") check = true;
    else if (arg === "--source") {
      if (!argv[i + 1]) throw new Error("--source requires a directory");
      sourceDir = argv[++i];
    } else if (arg.startsWith("--source=")) {
      sourceDir = arg.slice("--source=".length);
    } else if (arg === "--help" || arg === "-h") {
      return { help: true };
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown option: ${arg}`);
    } else if (!kiroHome) {
      kiroHome = arg;
    } else {
      throw new Error(`unexpected argument: ${arg}`);
    }
  }

  if (!kiroHome) {
    throw new Error(
      "usage: node scripts/generate-kiro-agent-configs.js <kiro-home> [--source DIR] [--check]"
    );
  }
  return { kiroHome, sourceDir, check };
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(
      "usage: node scripts/generate-kiro-agent-configs.js <kiro-home> [--source DIR] [--check]"
    );
    return 0;
  }

  const result = run(args);
  for (const conflict of result.source.conflicts) {
    console.warn(
      `note: flat Kiro name conflict: ${conflict.fileName}: ${conflict.winner} wins over ${conflict.loser}`
    );
  }

  if (args.check) {
    if (result.drift.length) {
      console.error("Kiro agent config drift:");
      for (const line of result.drift) console.error(`  ${line}`);
      return 1;
    }
    console.log(`No drift. ${result.outputs.size} Kiro agent configs up to date.`);
    return 0;
  }

  const dropped = new Map();
  for (const agent of result.source.agents) {
    const { dropped: names } = buildTools(
      agent.sourceTools,
      parseTaskPolicy(agent.fm),
      result.source.agents.map((item) => item.name)
    );
    for (const name of names) dropped.set(name, (dropped.get(name) || 0) + 1);
  }
  if (dropped.size) {
    const summary = [...dropped.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([name, count]) => `${name} (${count})`)
      .join(", ");
    console.warn(`note: dropped unsupported Cursor-only tool(s): ${summary}`);
  }

  console.log(
    `Generated ${result.outputs.size} Kiro agent configs ` +
      `(wrote=${result.written}, unchanged=${result.unchanged}, removed=${result.removed})`
  );
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`generate-kiro-agent-configs: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  KIRO_CONDUCTOR_SECTION,
  parseInlineToolList,
  readToolDeclaration,
  mapToolSelector,
  buildTools,
  parseTaskPolicy,
  expandTaskAllowlist,
  expandTaskTargets,
  parsePermissionEffects,
  permissionRestrictions,
  globMatches,
  buildPermissions,
  buildAgentConfig,
  readSourceAgents,
  run,
  parseArgs,
  main,
};