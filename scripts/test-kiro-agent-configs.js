#!/usr/bin/env node
"use strict";

/**
 * Kiro V3 custom-agent generation tests.
 *
 * Uses only temporary Kiro homes and (for fixture cases) temporary source
 * trees. Never touches the real ~/.kiro installation.
 */

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const GENERATOR = path.join(ROOT, "scripts", "generate-kiro-agent-configs.js");
const SOURCE = path.join(ROOT, "bundle", "agents");
const {
  parseInlineToolList,
  mapToolSelector,
  buildTools,
  parseTaskPolicy,
  expandTaskAllowlist,
  expandTaskTargets,
  buildPermissions,
  readSourceAgents,
} = require(GENERATOR);
const { splitFrontmatter, parseFmFields } = require(path.join(
  ROOT,
  "scripts",
  "lib",
  "agent-frontmatter.js"
));

let passed = 0;
let failed = 0;
const tmpDirs = [];

function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}`);
    console.log(`      ${error.message}`);
  }
}

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function runGenerator(kiroHome, sourceDir, extraArgs) {
  const args = [GENERATOR, kiroHome];
  if (sourceDir) args.push("--source", sourceDir);
  if (extraArgs) args.push(...extraArgs);
  return execFileSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
}

function runCheck(kiroHome, sourceDir) {
  const args = [GENERATOR, kiroHome, "--check"];
  if (sourceDir) args.push("--source", sourceDir);
  try {
    const stdout = execFileSync(process.execPath, args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: "pipe",
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    return {
      status: error.status,
      stdout: error.stdout || "",
      stderr: error.stderr || "",
    };
  }
}

function writeAgent(file, options) {
  const lines = ["---", `name: ${options.name}`, "description: >-", `  ${options.description}`];
  if (options.tools) {
    lines.push(`tools: [${options.tools.map((tool) => `'${tool}'`).join(", ")}]`);
  }
  if (options.taskPolicy) {
    lines.push("permission:", "  task:");
    for (const line of options.taskPolicy) lines.push(`    ${line}`);
  }
  lines.push("---", "", options.body);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
}

function isInvalidTool(tool) {
  return [
    "['read'",
    "edit",
    "delete",
    "task",
    "webFetch",
    "webSearch",
    "glob",
    "grep",
    "generateImage",
  ].includes(tool);
}

function hasRule(rules, capability, effect, pattern) {
  return rules.some(
    (rule) =>
      rule.capability === capability &&
      rule.effect === effect &&
      (pattern === undefined ||
        (Array.isArray(rule.match) && rule.match.includes(pattern)))
  );
}

check("inline YAML tool arrays parse without eval", () => {
  assert.deepStrictEqual(
    parseInlineToolList("['read', 'write', 'edit', 'delete', 'shell', 'task', 'mcp', 'webFetch', 'webSearch', 'glob', 'grep', 'generateImage', 'browser_navigate']"),
    [
      "read",
      "write",
      "edit",
      "delete",
      "shell",
      "task",
      "mcp",
      "webFetch",
      "webSearch",
      "glob",
      "grep",
      "generateImage",
      "browser_navigate",
    ]
  );
  assert.deepStrictEqual(parseInlineToolList("[read, write]"), ["read", "write"]);
});

check("source capabilities map to valid Kiro selectors", () => {
  assert.strictEqual(mapToolSelector("read"), "read");
  assert.strictEqual(mapToolSelector("glob"), "read");
  assert.strictEqual(mapToolSelector("grep"), "read");
  assert.strictEqual(mapToolSelector("write"), "write");
  assert.strictEqual(mapToolSelector("edit"), "write");
  assert.strictEqual(mapToolSelector("delete"), "write");
  assert.strictEqual(mapToolSelector("shell"), "shell");
  assert.strictEqual(mapToolSelector("webFetch"), "web");
  assert.strictEqual(mapToolSelector("webSearch"), "web");
  assert.strictEqual(mapToolSelector("mcp"), "@mcp");
  assert.strictEqual(mapToolSelector("task"), "subagent");
  assert.strictEqual(mapToolSelector("generateImage"), null);
  assert.strictEqual(mapToolSelector("browser_navigate"), null);

  const { tools, dropped } = buildTools(
    ["read", "write", "edit", "delete", "shell", "task", "mcp", "webFetch", "webSearch", "glob", "grep", "generateImage", "browser_click"],
    { allow: [], deny: [] },
    []
  );
  assert.deepStrictEqual(tools, ["read", "write", "shell", "subagent", "@mcp", "web"]);
  assert.deepStrictEqual(dropped, ["generateImage", "browser_click"]);
});

check("permission.task allowlists expand to explicit subagent selectors", () => {
  const policy = parseTaskPolicy(
    [
      "permission:",
      "  task:",
      '    "*": deny',
      '    "orchestra-*": allow',
      '    "ai-trigger*": allow',
      '    "qa-agent*": allow',
      '    "review-agent*": allow',
      '    "release-agent*": allow',
      '    "sre*": allow',
      '    "on-call-engineer*": allow',
      "  edit: deny",
    ].join("\n")
  );
  assert.deepStrictEqual(policy.allow, [
    "orchestra-*",
    "ai-trigger*",
    "qa-agent*",
    "review-agent*",
    "release-agent*",
    "sre*",
    "on-call-engineer*",
  ]);

  const names = [
    "orchestra-planner",
    "ai-trigger",
    "qa-agent",
    "review-agent",
    "release-agent",
    "sre-agent",
    "on-call-engineer",
    "unrelated-specialist",
  ];
  const expanded = expandTaskAllowlist(policy, names);
  assert(expanded.includes("subagent/orchestra-planner"));
  assert(expanded.includes("subagent/ai-trigger"));
  assert(expanded.includes("subagent/qa-agent"));
  assert(expanded.includes("subagent/review-agent"));
  assert(expanded.includes("subagent/release-agent"));
  assert(expanded.includes("subagent/sre-agent"));
  assert(expanded.includes("subagent/on-call-engineer"));
  assert(!expanded.includes("subagent/unrelated-specialist"));
  assert(expanded.every((tool) => !tool.includes("*")));

  const denied = expandTaskAllowlist(
    { allow: ["*"], deny: ["*", "secret-*"] },
    ["visible-agent", "secret-agent"]
  );
  assert.deepStrictEqual(denied, ["subagent/visible-agent"]);

  const targets = expandTaskTargets(policy, names);
  assert(targets.includes("orchestra-planner"));
  assert(targets.every((name) => !name.startsWith("subagent/") && !name.includes("*")));

  const rules = buildPermissions(policy, names).rules;
  const subagentRule = rules.find((rule) => rule.capability === "subagent");
  assert(subagentRule, "subagent allow rule is emitted");
  assert(subagentRule.match.includes("orchestra-planner"));
  assert(subagentRule.match.includes("ai-trigger"));
  assert(subagentRule.match.every((name) => !name.startsWith("subagent/")), "permission match uses bare agent names, not tool selectors");
});

check("permission profiles allow scoped work and gate protected actions", () => {
  const policy = parseTaskPolicy(
    ["permission:", "  task:", '    "*": allow'].join("\n")
  );
  const names = ["orchestra-implementer", "orchestra-verifier"];
  const unrestricted = {
    denyWrite: false,
    denyShell: false,
    denyMcp: false,
    denyWeb: false,
  };
  const readOnly = {
    denyWrite: true,
    denyShell: false,
    denyMcp: false,
    denyWeb: false,
  };

  const writer = buildPermissions(policy, names, unrestricted, {
    agentName: "orchestra-implementer",
    tools: ["read", "write", "shell", "web", "@mcp"],
  }).rules;
  assert(!writer.some((rule) => rule.capability === "all"));
  assert(!writer.some((rule) => rule.effect === "evaluate"));
  assert(hasRule(writer, "fs_read", "allow", "./**"));
  assert(hasRule(writer, "fs_write", "allow", "./**"));
  assert(hasRule(writer, "shell", "allow", "npm test*"));
  assert(hasRule(writer, "shell", "allow", "git commit*"));
  assert(hasRule(writer, "shell", "ask", "npm install*"));
  assert(hasRule(writer, "shell", "ask", "git push*"));
  assert(hasRule(writer, "shell", "ask", "git add ."));
  assert(hasRule(writer, "shell", "deny", "git push --force*"));
  assert(hasRule(writer, "shell", "deny", "git reset --hard*"));
  assert(hasRule(writer, "shell", "deny", "cat *.env*"));
  assert(hasRule(writer, "shell", "deny", "git add *.env*"));
  const writerShellAllow = writer.find(
    (rule) => rule.capability === "shell" && rule.effect === "allow"
  );
  assert(Array.isArray(writerShellAllow.exclude));
  assert(writerShellAllow.exclude.includes("find * -delete*"));
  assert(writerShellAllow.exclude.includes("*>*"));
  assert(hasRule(writer, "shell", "ask", "rm *"));
  assert(hasRule(writer, "shell", "deny", "rm -rf /*"));
  assert(hasRule(writer, "shell", "deny", "rm *r* /"));
  assert(hasRule(writer, "fs_read", "deny", "**/.env"));
  assert(hasRule(writer, "fs_write", "deny", "**/.env"));
  assert(hasRule(writer, "web_fetch", "allow"));
  assert(hasRule(writer, "web_search", "allow"));
  assert(hasRule(writer, "mcp", "ask"));

  const verifier = buildPermissions(policy, names, readOnly, {
    agentName: "orchestra-verifier",
    tools: ["read", "shell", "web"],
  }).rules;
  assert(hasRule(verifier, "fs_write", "deny"));
  assert(!hasRule(verifier, "fs_write", "allow", "./**"));
  assert(hasRule(verifier, "shell", "allow", "npm test*"));
  assert(!hasRule(verifier, "shell", "allow", "git commit*"));
  assert(hasRule(verifier, "web_fetch", "allow"));

  const conductor = buildPermissions(policy, names, readOnly, {
    agentName: "orchestra",
    tools: ["read", "shell", "web", "subagent/orchestra-implementer"],
  }).rules;
  assert(
    !conductor.some(
      (rule) => rule.capability === "fs_write" && rule.effect === "deny" && !rule.match
    )
  );
  assert(hasRule(conductor, "fs_write", "allow", "./**"));
  assert(hasRule(conductor, "shell", "allow", "git commit*"));
  assert(hasRule(conductor, "subagent", "allow"));

  const shellDenied = buildPermissions(
    policy,
    names,
    { ...readOnly, denyShell: true },
    { agentName: "restricted", tools: ["read", "shell"] }
  ).rules;
  assert(hasRule(shellDenied, "shell", "deny"));
  assert(!hasRule(shellDenied, "shell", "allow", "npm test*"));
});

check("full generation emits flat, valid Kiro V3 configs for every agent", () => {
  const kiroHome = tempDir("kiro-full-");
  runGenerator(kiroHome, null);
  const agentsDir = path.join(kiroHome, "agents");
  const entries = fs.readdirSync(agentsDir, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json"));
  const dirs = entries.filter((entry) => entry.isDirectory());

  assert(files.length > 100, `expected the full agent set, got ${files.length}`);
  assert.deepStrictEqual(dirs, [], "no nested category directories are generated");
  assert(fs.existsSync(path.join(agentsDir, "orchestra.json")));
  assert(fs.existsSync(path.join(agentsDir, "orchestra-planner.json")));
  assert(fs.existsSync(path.join(agentsDir, "business-strategist.json")));
  assert(!fs.existsSync(path.join(agentsDir, "references")), "references are not generated");

  for (const file of files) {
    const config = JSON.parse(fs.readFileSync(path.join(agentsDir, file.name), "utf8"));
    assert(typeof config.name === "string" && config.name.length > 0, `${file.name}: name`);
    assert(
      typeof config.description === "string" &&
        config.description.length > 0 &&
        config.description !== ">-" &&
        !/\r?\n/.test(config.description),
      `${file.name}: folded description`
    );
    assert(typeof config.prompt === "string" && config.prompt.length > 0, `${file.name}: prompt`);
    assert(Array.isArray(config.tools) && config.tools.length > 0, `${file.name}: tools`);
    assert(config.includeMcpJson === true, `${file.name}: includeMcpJson`);
    assert(config.mcpServers && typeof config.mcpServers === "object", `${file.name}: mcpServers`);
    assert(Array.isArray(config.resources), `${file.name}: resources`);
    assert(config.permissions && Array.isArray(config.permissions.rules), `${file.name}: permissions`);
    assert(
      !config.permissions.rules.some((rule) => rule.capability === "all"),
      `${file.name}: no all-capability rule`
    );
    assert(
      !config.permissions.rules.some((rule) => rule.effect === "evaluate"),
      `${file.name}: does not inject an approve-for-me evaluate rule`
    );
    assert(
      config.permissions.rules.some(
        (rule) =>
          rule.capability === "fs_read" &&
          rule.effect === "allow" &&
          Array.isArray(rule.match) &&
          rule.match.includes("./**")
      ),
      `${file.name}: workspace read allow rule`
    );
    for (const legacy of ["allowedTools", "toolAliases", "toolsSettings"]) {
      assert(!(legacy in config), `${file.name}: omits ${legacy}`);
    }
    for (const tool of config.tools) {
      assert(!isInvalidTool(tool), `${file.name}: no invalid tool ${tool}`);
      assert(!tool.startsWith("browser_"), `${file.name}: no browser tool ${tool}`);
      assert(mapToolSelector(tool) !== null, `${file.name}: valid Kiro selector ${tool}`);
    }
  }

  const orchestra = JSON.parse(fs.readFileSync(path.join(agentsDir, "orchestra.json"), "utf8"));
  assert.strictEqual(orchestra.model, undefined, "no fake model ID is emitted");
  assert(orchestra.description.startsWith("Orchestra conductor"), "real folded conductor description");
  assert(orchestra.prompt.startsWith("## Kiro runtime"), "Kiro runtime section is prepended");
  assert(orchestra.prompt.includes("You are the **orchestra conductor**"), "complete original body is kept");
  assert(orchestra.prompt.includes("NEVER STOP"), "conductor golden rule is present");
  assert(orchestra.prompt.includes("PLAN → DESIGN → BUILD → TEST → REVIEW → DEPLOY → OPERATE"));
  assert(orchestra.prompt.includes("invoke_sub_agent"), "Kiro native invocation is documented");
  assert(orchestra.prompt.includes("subagent/orchestra-planner"), "per-agent selector is documented");
  assert(orchestra.prompt.includes("end token"), "conductor checks returned end tokens");
  assert(!orchestra.tools.includes("subagent"), "allowlisted conductor has no generic subagent escape hatch");
  for (const name of [
    "orchestra-planner",
    "ai-trigger",
    "qa-agent",
    "review-agent",
    "release-agent",
    "sre-agent",
    "on-call-engineer",
  ]) {
    assert(orchestra.tools.includes(`subagent/${name}`), `orchestra can invoke ${name}`);
  }
  const subagentRule = orchestra.permissions.rules.find((rule) => rule.capability === "subagent");
  assert(subagentRule && subagentRule.effect === "allow", "conductor has subagent allow rule");
  assert(subagentRule.match.includes("orchestra-planner"));
  assert(subagentRule.match.every((name) => !name.includes("*")));
  assert(subagentRule.match.every((name) => !name.startsWith("subagent/")), "permission match uses bare target names");
  assert(!orchestra.tools.includes("write"), "readonly/edit-deny conductor has no write selector");
  assert(
    !orchestra.permissions.rules.some(
      (rule) => rule.capability === "fs_write" && rule.effect === "deny" && !rule.match
    ),
    "conductor does not deny child writes"
  );
  assert(
    orchestra.permissions.rules.some(
      (rule) =>
        rule.capability === "fs_write" &&
        rule.effect === "allow" &&
        Array.isArray(rule.match) &&
        rule.match.includes("./**")
    ),
    "conductor keeps a workspace-only write bridge for children"
  );

  // Policy change (d83175a6/5d57dd14, "full agent tool access"): the planner is
  // no longer readonly. It gets the write selector and a workspace-only write
  // bridge like the implementer, while the guardrails stay: secret-path fs_write
  // deny, force-push deny.
  const planner = JSON.parse(fs.readFileSync(path.join(agentsDir, "orchestra-planner.json"), "utf8"));
  assert(planner.tools.includes("write"), "full-access planner has the write selector");
  assert(
    planner.permissions.rules.some(
      (rule) => rule.capability === "fs_write" && rule.effect === "deny"
    ),
    "planner keeps the secret-path fs_write deny guardrail"
  );
  assert(
    planner.permissions.rules.some(
      (rule) =>
        rule.capability === "fs_write" &&
        rule.effect === "allow" &&
        Array.isArray(rule.match) &&
        rule.match.includes("./**")
    ),
    "planner gets workspace-only fs_write allow"
  );
  assert(
    planner.permissions.rules.some(
      (rule) =>
        rule.capability === "shell" &&
        rule.effect === "allow" &&
        rule.match.includes("npm test*")
    ),
    "planner can run local test commands"
  );
  assert(
    planner.permissions.rules.some(
      (rule) =>
        rule.capability === "shell" &&
        rule.effect === "allow" &&
        rule.match.includes("git commit*")
    ),
    "planner can use local commit commands"
  );
  assert(
    planner.permissions.rules.some(
      (rule) =>
        rule.capability === "shell" &&
        rule.effect === "deny" &&
        rule.match.includes("git push --force*")
    ),
    "planner keeps the force-push deny guardrail"
  );

  const implementer = JSON.parse(
    fs.readFileSync(path.join(agentsDir, "orchestra-implementer.json"), "utf8")
  );
  assert(implementer.tools.includes("write"), "writer keeps the write selector");
  assert(
    implementer.permissions.rules.some(
      (rule) =>
        rule.capability === "fs_write" &&
        rule.effect === "allow" &&
        Array.isArray(rule.match) &&
        rule.match.includes("./**")
    ),
    "writer gets workspace-only fs_write allow"
  );
  assert(
    implementer.permissions.rules.some(
      (rule) =>
        rule.capability === "shell" &&
        rule.effect === "allow" &&
        rule.match.includes("git commit*")
    ),
    "writer gets local commit commands"
  );

  const autopilot = JSON.parse(fs.readFileSync(path.join(agentsDir, "autopilot.json"), "utf8"));
  assert(!autopilot.tools.includes("subagent"), "autopilot also uses explicit subagent selectors");
  for (const name of ["orchestra-planner", "sre-agent", "on-call-engineer"]) {
    assert(autopilot.tools.includes(`subagent/${name}`), `autopilot can invoke ${name}`);
  }

  const business = JSON.parse(
    fs.readFileSync(path.join(agentsDir, "business-strategist.json"), "utf8")
  );
  const source = splitFrontmatter(
    fs.readFileSync(path.join(SOURCE, "00-business", "business-strategist.md"), "utf8")
  );
  const sourceFields = parseFmFields(source.fm);
  assert.strictEqual(business.description, sourceFields.description, "folded source description is kept");
  assert.strictEqual(
    business.prompt,
    source.body.replace(/\r\n/g, "\n"),
    "complete Markdown body becomes prompt"
  );
  assert(!business.tools.includes("write"), "readonly specialist has no write selector");
  assert(
    business.permissions.rules.some(
      (rule) => rule.capability === "fs_write" && rule.effect === "deny"
    ),
    "readonly specialist keeps an fs_write deny rule"
  );
});

check("shallowest source wins, references are excluded, and legacy nested JSON is cleaned", () => {
  const kiroHome = tempDir("kiro-fixture-");
  const sourceDir = tempDir("kiro-src-");
  const agentsDir = path.join(kiroHome, "agents");

  writeAgent(path.join(sourceDir, "tech-lead.md"), {
    name: "tech-lead",
    description: "Root tech lead",
    tools: ["read", "write", "edit", "shell", "task"],
    taskPolicy: ['"*": deny', '"tech-lead*": allow'],
    body: "# Root tech lead\n\nROOT_BODY",
  });
  writeAgent(path.join(sourceDir, "03-architecture", "tech-lead.md"), {
    name: "tech-lead",
    description: "Nested duplicate that must lose",
    tools: ["read"],
    body: "NESTED_BODY",
  });
  writeAgent(path.join(sourceDir, "03-architecture", "architect.md"), {
    name: "architect",
    description: "Architect agent",
    tools: ["read", "write"],
    body: "ARCHITECT_BODY",
  });
  writeAgent(path.join(sourceDir, "references", "reference-agent.md"), {
    name: "reference-agent",
    description: "Reference doc",
    tools: ["read"],
    body: "REFERENCE_BODY",
  });

  fs.mkdirSync(path.join(agentsDir, "03-architecture"), { recursive: true });
  fs.mkdirSync(path.join(agentsDir, "references"), { recursive: true });
  fs.writeFileSync(path.join(agentsDir, "03-architecture", "tech-lead.json"), "{}");
  fs.writeFileSync(path.join(agentsDir, "references", "reference-agent.json"), "{}");
  fs.writeFileSync(path.join(agentsDir, "03-architecture", "user-custom.json"), '{"keep":true}');
  fs.writeFileSync(path.join(agentsDir, "user-custom.json"), '{"keep":true}');
  fs.writeFileSync(path.join(agentsDir, "tech-lead.md"), "# old duplicate");
  fs.writeFileSync(
    path.join(agentsDir, "architect.md"),
    "# user-owned root agent that shares a nested source name\n"
  );

  runGenerator(kiroHome, sourceDir);

  assert(fs.existsSync(path.join(agentsDir, "tech-lead.json")));
  assert(fs.existsSync(path.join(agentsDir, "architect.json")));
  assert(!fs.existsSync(path.join(agentsDir, "reference-agent.json")));
  assert(!fs.existsSync(path.join(agentsDir, "03-architecture", "tech-lead.json")));
  assert(!fs.existsSync(path.join(agentsDir, "references", "reference-agent.json")));
  assert(fs.existsSync(path.join(agentsDir, "03-architecture", "user-custom.json")), "unrelated nested user JSON is preserved");
  assert(fs.existsSync(path.join(agentsDir, "user-custom.json")), "unrelated root user JSON is preserved");
  assert(!fs.existsSync(path.join(agentsDir, "tech-lead.md")), "same-name root Markdown is removed");
  assert(
    fs.existsSync(path.join(agentsDir, "architect.md")),
    "user root Markdown for a nested-only source is preserved"
  );

  const check = runCheck(kiroHome, sourceDir);
  assert.strictEqual(check.status, 0, check.stderr || check.stdout);
  assert(
    !check.stderr.includes("architect.md"),
    "check does not treat a user root Markdown as managed drift"
  );

  const techLead = JSON.parse(fs.readFileSync(path.join(agentsDir, "tech-lead.json"), "utf8"));
  assert.strictEqual(techLead.description, "Root tech lead", "shallowest source wins");
  assert.strictEqual(techLead.prompt, "# Root tech lead\n\nROOT_BODY\n");
  assert.deepStrictEqual(techLead.tools, ["read", "write", "shell", "subagent/tech-lead"]);
});

check("re-running repairs malformed generated JSON and preserves user fields", () => {
  const kiroHome = tempDir("kiro-repair-");
  const sourceDir = tempDir("kiro-repair-src-");
  const agentsDir = path.join(kiroHome, "agents");
  fs.mkdirSync(agentsDir, { recursive: true });

  writeAgent(path.join(sourceDir, "orchestra.md"), {
    name: "orchestra",
    description:
      "Orchestra conductor - runs the complete 7-stage SDLC pipeline with native sub-agents.",
    tools: ["read", "write", "edit", "shell", "task", "mcp", "webFetch", "glob", "generateImage"],
    taskPolicy: ['"*": deny', '"orchestra-*": allow', '"ai-trigger*": allow'],
    body: "# Conductor\n\nNEVER STOP\n\nPLAN → DESIGN → BUILD → TEST → REVIEW → DEPLOY → OPERATE",
  });
  writeAgent(path.join(sourceDir, "orchestra-planner.md"), {
    name: "orchestra-planner",
    description: "Planner agent",
    tools: ["read", "write"],
    body: "PLANNER_BODY",
  });
  writeAgent(path.join(sourceDir, "ai-trigger.md"), {
    name: "ai-trigger",
    description: "Stage one agent",
    tools: ["read", "shell"],
    body: "AI_TRIGGER_BODY",
  });

  const malformed = {
    name: "orchestra",
    description: ">-",
    prompt: "You are the orchestra agent. >-",
    tools: ["['read'", "edit", "task", "webFetch", "generateImage", "browser_navigate"],
    allowedTools: ["edit"],
    toolAliases: { old: "alias" },
    toolsSettings: { shell: { autoAllowReadonly: true } },
    hooks: {},
    model: "user-selected-model",
    welcomeMessage: "Keep this greeting",
    customExtension: { keep: true },
    mcpServers: { custom: { command: "custom-mcp" } },
    resources: ["file://README.md"],
  };
  fs.writeFileSync(path.join(agentsDir, "orchestra.json"), `${JSON.stringify(malformed, null, 2)}\n`);
  fs.writeFileSync(path.join(agentsDir, "orchestra.md"), "# stale duplicate");

  runGenerator(kiroHome, sourceDir);
  const repaired = JSON.parse(fs.readFileSync(path.join(agentsDir, "orchestra.json"), "utf8"));

  assert.notStrictEqual(repaired.description, ">-");
  assert(repaired.description.startsWith("Orchestra conductor"));
  assert(repaired.prompt.startsWith("## Kiro runtime"));
  assert(repaired.prompt.includes("NEVER STOP"));
  assert.deepStrictEqual(repaired.tools, [
    "read",
    "write",
    "shell",
    "subagent/ai-trigger",
    "subagent/orchestra-planner",
    "@mcp",
    "web",
  ]);
  for (const legacy of ["allowedTools", "toolAliases", "toolsSettings", "hooks"]) {
    assert(!(legacy in repaired), `${legacy} removed`);
  }
  assert.strictEqual(repaired.model, "user-selected-model", "user model choice is preserved");
  assert.strictEqual(repaired.welcomeMessage, "Keep this greeting");
  assert.deepStrictEqual(repaired.customExtension, { keep: true });
  assert.deepStrictEqual(repaired.mcpServers, { custom: { command: "custom-mcp" } });
  assert.deepStrictEqual(repaired.resources, ["file://README.md"]);
  assert(!fs.existsSync(path.join(agentsDir, "orchestra.md")), "same-name Markdown removed");

  const first = fs.readFileSync(path.join(agentsDir, "orchestra.json"), "utf8");
  runGenerator(kiroHome, sourceDir);
  const second = fs.readFileSync(path.join(agentsDir, "orchestra.json"), "utf8");
  assert.strictEqual(second, first, "second generation is byte-identical");
});

check("--check reports missing/stale/drifted files without writing", () => {
  const kiroHome = tempDir("kiro-check-");
  runGenerator(kiroHome, null);
  const agentsDir = path.join(kiroHome, "agents");

  const clean = runCheck(kiroHome, null);
  assert.strictEqual(clean.status, 0, clean.stderr || clean.stdout);
  assert(clean.stdout.includes("No drift"));

  const target = path.join(agentsDir, "orchestra.json");
  const original = fs.readFileSync(target, "utf8");
  fs.writeFileSync(target, `${original}\n// drift\n`);
  const drifted = runCheck(kiroHome, null);
  assert.strictEqual(drifted.status, 1, "content drift exits nonzero");
  assert(drifted.stderr.includes('differs: "agents/orchestra.json"'));
  assert.strictEqual(fs.readFileSync(target, "utf8"), `${original}\n// drift\n`, "check does not rewrite drift");
  fs.writeFileSync(target, original);

  const missing = path.join(agentsDir, "orchestra-planner.json");
  const missingContent = fs.readFileSync(missing, "utf8");
  fs.rmSync(missing);
  const missingResult = runCheck(kiroHome, null);
  assert.strictEqual(missingResult.status, 1, "missing config exits nonzero");
  assert(missingResult.stderr.includes('missing: "agents/orchestra-planner.json"'));
  assert(!fs.existsSync(missing), "check does not create missing configs");
  fs.writeFileSync(missing, missingContent);

  fs.writeFileSync(path.join(agentsDir, "orchestra.md"), "# stale duplicate");
  const staleMarkdown = runCheck(kiroHome, null);
  assert.strictEqual(staleMarkdown.status, 1, "duplicate Markdown exits nonzero");
  assert(staleMarkdown.stderr.includes('stale duplicate Markdown: "agents/orchestra.md"'));
  assert(fs.existsSync(path.join(agentsDir, "orchestra.md")), "check leaves cleanup to generation");
  fs.rmSync(path.join(agentsDir, "orchestra.md"));

  const source = readSourceAgents(SOURCE);
  const nested = source.files.find((item) => item.rel.includes("00-business/"));
  assert(nested, "found a nested source for legacy cleanup check");
  const legacyPath = path.join(agentsDir, nested.rel.replace(/\.md$/, ".json"));
  fs.mkdirSync(path.dirname(legacyPath), { recursive: true });
  fs.writeFileSync(legacyPath, "{}");
  const staleNested = runCheck(kiroHome, null);
  assert.strictEqual(staleNested.status, 1, "legacy nested JSON exits nonzero");
  assert(staleNested.stderr.includes("stale legacy nested JSON"));
  assert(fs.existsSync(legacyPath), "check does not delete nested JSON");
  fs.rmSync(path.dirname(legacyPath), { recursive: true, force: true });
});

check("Kiro check and generation reject links without reading or mutating targets", () => {
  const kiroHome = tempDir("kiro-link-check-");
  runGenerator(kiroHome, null);
  const generated = path.join(kiroHome, "agents", "orchestra.json");
  const generatedContent = fs.readFileSync(generated, "utf8");
  const outside = path.join(tempDir("kiro-link-outside-"), "outside.json");
  const marker = "OUTSIDE_SECRET_MUST_NOT_APPEAR";
  fs.writeFileSync(outside, marker);
  fs.rmSync(generated);
  fs.symlinkSync(outside, generated);

  const linkedConfig = runCheck(kiroHome, null);
  assert.strictEqual(linkedConfig.status, 1, "linked generated config exits nonzero");
  assert(linkedConfig.stderr.includes('symbolic link: "agents/orchestra.json"'));
  assert(!linkedConfig.stderr.includes(marker), "outside content is not disclosed");
  assert.strictEqual(fs.readlinkSync(generated), outside, "check leaves generated link unchanged");
  assert.strictEqual(fs.readFileSync(outside, "utf8"), marker, "check leaves outside target unchanged");
  assert.throws(() => runGenerator(kiroHome, null), "generation rejects linked generated config");
  assert.strictEqual(fs.readlinkSync(generated), outside, "generation leaves generated link unchanged");
  fs.rmSync(generated);
  fs.writeFileSync(generated, generatedContent);

  const manifest = path.join(kiroHome, ".orchestra-managed-agents.json");
  const manifestContent = fs.readFileSync(manifest, "utf8");
  fs.rmSync(manifest);
  fs.symlinkSync(outside, manifest);
  const linkedManifest = runCheck(kiroHome, null);
  assert.strictEqual(linkedManifest.status, 1, "linked manifest exits nonzero");
  assert(linkedManifest.stderr.includes('symbolic link: ".orchestra-managed-agents.json"'));
  assert(!linkedManifest.stderr.includes(marker), "linked manifest content is not disclosed");
  assert.throws(() => runGenerator(kiroHome, null), "generation rejects linked manifest");
  assert.strictEqual(fs.readFileSync(outside, "utf8"), marker, "manifest target remains unchanged");
  fs.rmSync(manifest);
  fs.writeFileSync(manifest, manifestContent);

  const sourceDir = tempDir("kiro-hostile-source-");
  const sourceOutside = path.join(tempDir("kiro-source-outside-"), "agent.md");
  fs.writeFileSync(sourceOutside, marker);
  const hostileName = "agent\nline\rpart\t\x1b[31m\\\"\u202e.md";
  fs.symlinkSync(sourceOutside, path.join(sourceDir, hostileName));
  const emptyHome = tempDir("kiro-hostile-home-");
  const linkedSource = runCheck(emptyHome, sourceDir);
  assert.strictEqual(linkedSource.status, 1, "linked source exits nonzero");
  assert(!linkedSource.stderr.includes(marker), "linked source content is not disclosed");
  assert(linkedSource.stderr.includes("\\n"));
  assert(linkedSource.stderr.includes("\\r"));
  assert(linkedSource.stderr.includes("\\t"));
  assert(linkedSource.stderr.includes("\\x1b"));
  assert(linkedSource.stderr.includes("\\\\"));
  assert(linkedSource.stderr.includes('\\"'));
  assert(linkedSource.stderr.includes("\\u{202e}"));
  for (const line of linkedSource.stderr.split("\n")) {
    assert(!/[\r\t\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029]/u.test(line), "report lines contain no raw controls");
  }
  assert.strictEqual(fs.readdirSync(emptyHome).length, 0, "source check writes nothing");
});

for (const dir of tmpDirs) {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\nKiro agent config tests: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
