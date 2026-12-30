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
} = require("./lib/agent-frontmatter.js");
const { dedupeFlat } = require("./lib/context-budget.js");
const {
  ManagedPathError,
  inspectManagedPath,
  quoteReportValue,
  requireManagedPath,
  statusKind,
} = require("./lib/safe-managed-path.js");

const DEFAULT_SOURCE = path.join(__dirname, "..", "bundle", "agents");
const MANIFEST_NAME = ".orchestra-managed-agents.json";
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

  // No tools declaration in frontmatter: the caller supplies the defaults.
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
  const fallbackValue = String(fallback || "").trim();
  const valid = (candidate) => /^(?!\.\.?$)[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(candidate);
  if (valid(value)) return value;
  if (valid(fallbackValue)) return fallbackValue;
  throw new Error(`unsafe Kiro agent name: ${quoteReportValue(value || fallbackValue)}`);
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
const MCP_SELECTORS = new Set(["@mcp"]);

// The Kiro profile is deliberately additive. There is no `all`/`allow`
// baseline: unlisted capabilities keep Kiro's default approval behavior.
const SECRET_PATH_PATTERNS = [
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  ".aws/credentials",
  ".ssh/**",
  ".git-credentials",
  ".netrc",
  ".npmrc",
  ".pypirc",
  "secrets/**",
  "credentials.json",
  "**/.env",
  "**/.env.*",
  "**/*.pem",
  "**/*.key",
  "**/.aws/credentials",
  "**/.ssh/**",
  "**/.git-credentials",
  "**/.netrc",
  "**/.npmrc",
  "**/.pypirc",
  "**/secrets/**",
  "**/credentials.json",
];

const SHELL_SECRET_READERS = [
  "cat",
  "grep",
  "rg",
  "head",
  "tail",
  "less",
  "more",
  "type",
  "Get-Content",
  "cp",
  "mv",
  "git add",
  "git grep",
  "git show",
  "git diff",
  "git log",
];
const SHELL_SECRET_TARGETS = [
  "*.env*",
  "*credentials*",
  "*.pem*",
  "*.key*",
  ".aws/credentials*",
  ".ssh/*",
  "*/.aws/credentials*",
  "*/.ssh/*",
  "secrets/*",
  "*/secrets/*",
];
const SHELL_SECRET_DENY_COMMANDS = SHELL_SECRET_READERS.flatMap((reader) =>
  SHELL_SECRET_TARGETS.flatMap((target) => [
    `${reader} ${target}`,
    `${reader} * ${target}`,
  ])
);

const SHELL_ALLOW_COMMANDS = [
  "pwd",
  "whoami",
  "uname*",
  "hostname",
  "date",
  "ls*",
  "dir *",
  "cat *",
  "type *",
  "head *",
  "tail *",
  "grep *",
  "rg *",
  "find *",
  "where *",
  "which *",
  "Get-ChildItem*",
  "Get-Content*",
  "Select-String*",
  "Test-Path*",
  "git status*",
  "git diff*",
  "git log*",
  "git show*",
  "git rev-parse*",
  "git ls-files*",
  "git grep*",
  "git blame*",
  "git describe*",
  "git remote -v*",
  "git config --get*",
  "git branch --show-current*",
  "git branch --list*",
  "git branch -a*",
  "git branch -r*",
  "git branch -v*",
  "git tag --list*",
  "git tag -l*",
  "git stash list*",
  "git stash show*",
  "node --check *",
  "node --test*",
  "node scripts/test-*",
  "node scripts/gen-agent-registry.js --check",
  "node scripts/scan-secrets.js *",
  "npm test*",
  "npm run build*",
  "npm run test*",
  "npm run lint*",
  "npm run typecheck*",
  "npm run check*",
  "npm run verify*",
  "yarn build*",
  "yarn test*",
  "yarn lint*",
  "yarn typecheck*",
  "pnpm build*",
  "pnpm test*",
  "pnpm lint*",
  "pnpm typecheck*",
  "tsc*",
  "eslint*",
  "prettier*",
  "jest*",
  "vitest*",
  "pytest*",
  "python -m pytest*",
  "python -m unittest*",
  "python -m compileall*",
  "python -m build*",
  "py -m pytest*",
  "py -m unittest*",
  "go test*",
  "go build*",
  "go vet*",
  "cargo test*",
  "cargo build*",
  "cargo check*",
  "cargo clippy*",
  "mvn test*",
  "mvn verify*",
  "gradle test*",
  "gradle build*",
  "./gradlew test*",
  "./gradlew build*",
  "dotnet build*",
  "dotnet test*",
  "make*",
  "cmake --build*",
  "ctest*",
  "bash -n*",
  "sh -n*",
  "shellcheck*",
  "bash scripts/test-*",
  "bash scripts/lint-*",
  "bash install.sh *--dry-run*",
  "Invoke-Pester*",
];

const SHELL_ALLOW_EXCLUDES = [
  "find * -delete*",
  "find * -exec*",
  "find * -execdir*",
  "find * -ok*",
  "find * -okdir*",
  "git * --output*",
  "* > *",
  "* >> *",
  "* >| *",
  "*>>*",
  "*>|*",
  "*>*",
];

const SHELL_WRITE_COMMANDS = [
  "mkdir *",
  "touch *",
  "cp *",
  "mv *",
  "git add*",
  "git commit*",
  "git stash push*",
  "git stash save*",
];

const SHELL_ASK_COMMANDS = [
  "rm *",
  "rmdir *",
  "del *",
  "erase *",
  "Remove-Item *",
  "git rm*",
  "git add .",
  "git add ./",
  "git add ./*",
  "git add -A*",
  "git add --all*",
  "git add -u*",
  "git clean*",
  "git reset*",
  "git branch -d*",
  "git branch -D*",
  "git tag -d*",
  "find * -delete*",
  "find * -exec*",
  "find * -execdir*",
  "find * -ok*",
  "find * -okdir*",
  "git * --output*",
  "npm install*",
  "npm i*",
  "npm ci*",
  "npm update*",
  "npm add*",
  "pnpm install*",
  "pnpm add*",
  "pnpm update*",
  "yarn install*",
  "yarn add*",
  "yarn upgrade*",
  "pip install*",
  "pip3 install*",
  "python -m pip install*",
  "pipx install*",
  "uv pip install*",
  "uv add*",
  "poetry install*",
  "poetry add*",
  "cargo install*",
  "cargo add*",
  "go install*",
  "go get*",
  "gem install*",
  "bundle install*",
  "composer install*",
  "composer require*",
  "apt *",
  "apt-get *",
  "brew install*",
  "brew upgrade*",
  "choco install*",
  "winget install*",
  "scoop install*",
  "git clone*",
  "git fetch*",
  "git pull*",
  "git push*",
  "curl*",
  "wget*",
  "ssh*",
  "scp*",
  "sftp*",
  "ftp*",
  "rsync*",
  "gh*",
  "aws*",
  "gcloud*",
  "az*",
  "npm publish*",
  "yarn publish*",
  "pnpm publish*",
  "docker push*",
  "podman push*",
  "kubectl*",
  "helm*",
  "terraform apply*",
  "terraform destroy*",
  "serverless deploy*",
  "sls deploy*",
  "vercel*",
  "netlify*",
  "gh release*",
  "sudo*",
  "su *",
  "systemctl*",
  "service*",
  "launchctl*",
  "kill*",
  "pkill*",
  "killall*",
  "taskkill*",
  "Stop-Process*",
  "reboot*",
  "shutdown*",
  "halt*",
  "poweroff*",
  "mount*",
  "umount*",
  "chmod*",
  "chown*",
  "chgrp*",
  "sysctl*",
  "Set-Service*",
  "Restart-Service*",
  "Stop-Service*",
];

const SHELL_DENY_COMMANDS = [
  "git push --force*",
  "git push -f*",
  "git push * --force*",
  "git push * -f*",
  "git * push --force*",
  "git * push -f*",
  "git * push * --force*",
  "git * push * -f*",
  "git push * +*",
  "git push +*",
  "git * push * +*",
  "git reset --hard*",
  "git * reset --hard*",
  "git clean -f*",
  "git clean --force*",
  "git clean * -f*",
  "git clean * --force*",
  "git * clean -f*",
  "git * clean --force*",
  "git * clean * -f*",
  "git * clean * --force*",
  "rm -rf /*",
  "rm -rf ~*",
  "rm -rf $HOME*",
  "rm -rf ${HOME}*",
  "rm -fr /*",
  "rm -fr ~*",
  "rm -fr $HOME*",
  "rm -fr ${HOME}*",
  "rm -r /*",
  "rm -r ~*",
  "rm -r $HOME*",
  "rm -r ${HOME}*",
  "rm *r* /",
  "rm *r* //",
  "rm *r* /home/*",
  "rm *r* /Users/*",
  "rm *r* ~",
  "rm *r* ~/",
  "rm *r* $HOME",
  "rm *r* ${HOME}",
  "rm *R* /",
  "rm *R* //",
  "rm *R* /home/*",
  "rm *R* /Users/*",
  "rm *R* ~",
  "rm *R* ~/",
  "rm *R* $HOME",
  "rm *R* ${HOME}",
  "rm * --no-preserve-root *",
  "sudo rm -rf /*",
  "sudo rm -rf ~*",
  "sudo rm -rf $HOME*",
  "sudo rm -rf ${HOME}*",
  "sudo rm -fr /*",
  "sudo rm -fr ~*",
  "sudo rm -fr $HOME*",
  "sudo rm -fr ${HOME}*",
  "sudo rm -r /*",
  "sudo rm -r ~*",
  "sudo rm -r $HOME*",
  "sudo rm -r ${HOME}*",
  "sudo rm *r* /",
  "sudo rm *r* //",
  "sudo rm *r* /home/*",
  "sudo rm *r* /Users/*",
  "sudo rm *r* ~",
  "sudo rm *r* ~/",
  "sudo rm *r* $HOME",
  "sudo rm *r* ${HOME}",
  "sudo rm *R* /",
  "sudo rm *R* //",
  "sudo rm *R* /home/*",
  "sudo rm *R* /Users/*",
  "sudo rm *R* ~",
  "sudo rm *R* ~/",
  "sudo rm *R* $HOME",
  "sudo rm *R* ${HOME}",
  "sudo rm * --no-preserve-root *",
  "mkfs*",
  "sudo mkfs*",
  "dd *of=/dev/*",
  "sudo dd *",
  "shred *",
  "sudo shred *",
  "Remove-Item C:\\",
  "Remove-Item C:\\ -Recurse*",
  "Remove-Item C:\\ -Force*",
  "Remove-Item ~\\",
  "Remove-Item ~\\ -Recurse*",
  "Remove-Item $HOME\\",
  "Remove-Item $HOME\\ -Recurse*",
  "Remove-Item /",
  "Remove-Item / -Recurse*",
  "Format-Volume*",
  "Clear-Disk*",
  ":(){ :|:& };:*",
  "bomb() { bomb | bomb & }; bomb",
  ...SHELL_SECRET_DENY_COMMANDS,
];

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

function permissionGuards(restrictions, conductorBridge, shell, mcp) {
  // Deny rules come first for readability; Kiro enforces deny > ask > allow.
  const rules = [
    { capability: "fs_read", match: SECRET_PATH_PATTERNS, effect: "deny" },
    { capability: "fs_write", match: SECRET_PATH_PATTERNS, effect: "deny" },
  ];
  if (restrictions?.denyWrite && !conductorBridge) {
    rules.push({ capability: "fs_write", effect: "deny" });
  }
  if (restrictions?.denyShell) {
    rules.push({ capability: "shell", effect: "deny" });
  }
  if (restrictions?.denyMcp) {
    rules.push({ capability: "mcp", effect: "deny" });
  }
  if (restrictions?.denyWeb) {
    rules.push(
      { capability: "web_fetch", effect: "deny" },
      { capability: "web_search", effect: "deny" }
    );
  }
  if (shell) {
    rules.push(
      { capability: "shell", match: SHELL_DENY_COMMANDS, effect: "deny" },
      { capability: "shell", match: SHELL_ASK_COMMANDS, effect: "ask" }
    );
  }
  if (mcp) rules.push({ capability: "mcp", effect: "ask" });
  return rules;
}

function permissionAllows(policy, agentNames, profile) {
  const { writer, conductorBridge, shell, web } = profile;
  const rules = [{ capability: "fs_read", match: ["./**"], effect: "allow" }];
  if (writer || conductorBridge) {
    // The conductor has no direct write selector, but its children's writes
    // are evaluated against this parent policy. Keep the bridge workspace-only.
    rules.push({ capability: "fs_write", match: ["./**"], effect: "allow" });
  }
  if (shell) {
    const commands = writer || conductorBridge
      ? [...SHELL_ALLOW_COMMANDS, ...SHELL_WRITE_COMMANDS]
      : SHELL_ALLOW_COMMANDS;
    rules.push({
      capability: "shell",
      match: commands,
      exclude: SHELL_ALLOW_EXCLUDES,
      effect: "allow",
    });
  }
  if (web) {
    rules.push(
      { capability: "web_fetch", effect: "allow" },
      { capability: "web_search", effect: "allow" }
    );
  }
  if (hasTaskAllowlist(policy)) {
    const targets = expandTaskTargets(policy, agentNames);
    if (targets.length > 0) {
      rules.push({
        capability: "subagent",
        match: targets,
        effect: "allow",
      });
    }
  }
  return rules;
}

function buildPermissions(policy, agentNames, restrictions, options = {}) {
  const tools = Array.isArray(options.tools) ? options.tools : [];
  const hasAny = (selectors) => tools.some((tool) => selectors.has(tool));
  const profile = {
    conductorBridge: options.agentName === "orchestra",
    writer: hasAny(WRITE_SELECTORS) && Boolean(restrictions && !restrictions.denyWrite),
    shell: hasAny(SHELL_SELECTORS) && !restrictions?.denyShell,
    web: hasAny(WEB_SELECTORS) && !restrictions?.denyWeb,
    mcp: hasAny(MCP_SELECTORS) && !restrictions?.denyMcp,
  };
  return {
    rules: [
      ...permissionGuards(
        restrictions,
        profile.conductorBridge,
        profile.shell,
        profile.mcp
      ),
      ...permissionAllows(policy, agentNames, profile),
    ],
  };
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
    permissions: buildPermissions(policy, agentNames, restrictions, {
      agentName: agent.name,
      tools,
    }),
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

function readJson(file, anchor = path.dirname(file)) {
  try {
    requireManagedPath(anchor, file, "file");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function walkSourceMarkdown(sourceDir) {
  requireManagedPath(sourceDir, sourceDir, "directory");
  const files = [];
  const visit = (dir) => {
    requireManagedPath(sourceDir, dir, "directory");
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    );
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        requireManagedPath(sourceDir, full, "directory");
        visit(full);
      } else if (entry.isSymbolicLink()) {
        throw new ManagedPathError(inspectManagedPath(sourceDir, full, "file"));
      } else if (entry.name.endsWith(".md")) {
        requireManagedPath(sourceDir, full, "file");
        files.push(full);
      }
    }
  };
  visit(sourceDir);
  return files;
}

function readSourceAgents(sourceDir) {
  const files = walkSourceMarkdown(sourceDir)
    .map((file) => ({ file, rel: path.relative(sourceDir, file) }))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const entries = [];
  for (const item of files) {
    if (isReference(item.rel)) continue;
    requireManagedPath(sourceDir, item.file, "file");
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

function expectedOutputs(source, agentsDir, kiroHome, unsafePaths, readExisting) {
  const agentNames = source.agents.map((agent) => agent.name);
  const outputs = new Map();
  for (const agent of source.agents) {
    const file = path.join(agentsDir, `${agent.name}.json`);
    let existing = {};
    if (readExisting) {
      const status = inspectManagedPath(kiroHome, file, "file");
      if (status.ok) existing = readJson(file, kiroHome);
      else if (status.code !== "missing") unsafePaths.push(status);
    }
    const config = buildAgentConfig(agent, agentNames, existing);
    outputs.set(agent.name, `${JSON.stringify(config, null, 2)}\n`);
  }
  return outputs;
}

function manifestPath(kiroHome) {
  return path.join(kiroHome, MANIFEST_NAME);
}

function manifestDocument(outputs) {
  return { version: 1, agents: [...outputs.keys()].sort() };
}

function readManagedNames(kiroHome) {
  const document = readJson(manifestPath(kiroHome), kiroHome);
  if (!document || document.version !== 1 || !Array.isArray(document.agents)) return [];
  return document.agents
    .filter((name) => typeof name === "string" && /^[A-Za-z0-9_.-]+$/.test(name))
    .sort();
}

function managedConfigMatches(file, expectedContent, kiroHome = path.dirname(path.dirname(file))) {
  let actual;
  let expected;
  try {
    requireManagedPath(kiroHome, file, "file");
    actual = JSON.parse(fs.readFileSync(file, "utf8"));
    expected = JSON.parse(expectedContent);
  } catch {
    return false;
  }
  for (const field of MANAGED_FIELDS) {
    if (JSON.stringify(actual[field]) !== JSON.stringify(expected[field])) return false;
  }
  for (const field of LEGACY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(actual, field)) return false;
  }
  return true;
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

function relativeManagedLabel(root, file, prefix = "") {
  const relative = path.relative(root, file).split(path.sep).join("/") || ".";
  return quoteReportValue(prefix ? `${prefix}/${relative}` : relative);
}

function unsafePathDrift(root, status, prefix = "") {
  return `${statusKind(status)}: ${relativeManagedLabel(root, status.path, prefix)}`;
}

function inspectOptional(root, file, expectedType, unsafePaths) {
  const status = inspectManagedPath(root, file, expectedType);
  if (!status.ok && status.code !== "missing") unsafePaths.push(status);
  return status;
}

function run(options) {
  const kiroHome = path.resolve(options.kiroHome);
  const sourceDir = path.resolve(options.sourceDir || DEFAULT_SOURCE);
  const agentsDir = path.join(kiroHome, "agents");
  let source;
  try {
    source = readSourceAgents(sourceDir);
  } catch (error) {
    if (!options.check || !(error instanceof ManagedPathError)) throw error;
    return {
      source: { files: [], agents: [], conflicts: [] },
      outputs: new Map(),
      drift: [unsafePathDrift(sourceDir, error.status, "source")],
      written: 0,
      unchanged: 0,
      removed: 0,
    };
  }

  const unsafePaths = [];
  const homeStatus = inspectManagedPath(kiroHome, kiroHome, "directory");
  if (!homeStatus.ok && homeStatus.code !== "missing") unsafePaths.push(homeStatus);
  const agentsStatus = inspectManagedPath(kiroHome, agentsDir, "directory");
  if (!agentsStatus.ok && agentsStatus.code !== "missing") unsafePaths.push(agentsStatus);
  const managedManifest = manifestPath(kiroHome);
  const manifestStatus = inspectOptional(kiroHome, managedManifest, "file", unsafePaths);
  const oldManaged = manifestStatus.ok ? readManagedNames(kiroHome) : [];
  const outputs = expectedOutputs(source, agentsDir, kiroHome, unsafePaths, agentsStatus.ok);
  const expectedManifest = `${JSON.stringify(manifestDocument(outputs), null, 2)}\n`;
  const legacyJson = legacyNestedJsonPaths(source, agentsDir);
  const rootMarkdown = rootMarkdownPaths(source, agentsDir);

  if (options.check) {
    const drift = unsafePaths.map((status) => unsafePathDrift(kiroHome, status));
    for (const [name, content] of outputs) {
      const file = path.join(agentsDir, `${name}.json`);
      const status = inspectManagedPath(kiroHome, file, "file");
      if (status.code === "missing") drift.push(`missing: ${relativeManagedLabel(kiroHome, file)}`);
      else if (status.ok && !managedConfigMatches(file, content, kiroHome)) {
        drift.push(`differs: ${relativeManagedLabel(kiroHome, file)}`);
      }
    }
    if (manifestStatus.code === "missing") drift.push(`missing: ${relativeManagedLabel(kiroHome, managedManifest)}`);
    else if (manifestStatus.ok && normalizeEol(fs.readFileSync(managedManifest, "utf8")) !== normalizeEol(expectedManifest)) {
      drift.push(`differs: ${relativeManagedLabel(kiroHome, managedManifest)}`);
    }
    for (const name of oldManaged) {
      const file = path.join(agentsDir, `${name}.json`);
      const status = inspectManagedPath(kiroHome, file, "file");
      if (!outputs.has(name) && status.ok) {
        drift.push(`stale generated agent: ${relativeManagedLabel(kiroHome, file)}`);
      } else if (!outputs.has(name) && !status.ok && status.code !== "missing") {
        drift.push(unsafePathDrift(kiroHome, status));
      }
    }
    for (const file of legacyJson) {
      const status = inspectManagedPath(kiroHome, file, "file");
      if (status.ok) drift.push(`stale legacy nested JSON: ${relativeManagedLabel(kiroHome, file)}`);
      else if (status.code !== "missing") drift.push(unsafePathDrift(kiroHome, status));
    }
    for (const file of rootMarkdown) {
      const status = inspectManagedPath(kiroHome, file, "file");
      if (status.ok) drift.push(`stale duplicate Markdown: ${relativeManagedLabel(kiroHome, file)}`);
      else if (status.code !== "missing") drift.push(unsafePathDrift(kiroHome, status));
    }
    return { source, outputs, drift: [...new Set(drift)].sort(), written: 0, unchanged: 0, removed: 0 };
  }

  for (const name of oldManaged) inspectOptional(kiroHome, path.join(agentsDir, `${name}.json`), "file", unsafePaths);
  for (const file of legacyJson) inspectOptional(kiroHome, file, "file", unsafePaths);
  for (const file of rootMarkdown) inspectOptional(kiroHome, file, "file", unsafePaths);
  if (unsafePaths.length) throw new ManagedPathError(unsafePaths[0]);

  fs.mkdirSync(agentsDir, { recursive: true });
  let written = 0;
  let unchanged = 0;
  let removed = 0;

  for (const name of oldManaged) {
    if (!outputs.has(name) && removeFileIfPresent(path.join(agentsDir, `${name}.json`))) removed++;
  }

  for (const [name, content] of outputs) {
    const file = path.join(agentsDir, `${name}.json`);
    const status = inspectManagedPath(kiroHome, file, "file");
    if (status.ok && fs.readFileSync(file, "utf8") === content) {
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

  const finalManifestStatus = inspectManagedPath(kiroHome, managedManifest, "file");
  if (!finalManifestStatus.ok || fs.readFileSync(managedManifest, "utf8") !== expectedManifest) {
    fs.writeFileSync(managedManifest, expectedManifest);
    written++;
  } else {
    unchanged++;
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
      `note: flat Kiro name conflict: ${quoteReportValue(conflict.fileName)}: ` +
      `${quoteReportValue(conflict.winner)} wins over ${quoteReportValue(conflict.loser)}`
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
      .map(([name, count]) => `${quoteReportValue(name)} (${count})`)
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
    console.error(`generate-kiro-agent-configs: ${quoteReportValue(error && error.message ? error.message : error)}`);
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
  manifestPath,
  manifestDocument,
  managedConfigMatches,
  readSourceAgents,
  run,
  parseArgs,
  main,
};
