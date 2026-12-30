#!/usr/bin/env node
"use strict";

/**
 * Kiro V3 runtime flow tests.
 *
 * Covers SubagentStop/Prompt Submit payload normalization, standalone global
 * hook generation, Kiro spawn-matrix wording, and the conductor-driven spawn
 * adapter. Uses temporary Kiro homes/state only; never touches ~/.kiro.
 */

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const { normalizeHookInput } = require(path.join(ROOT, "bundle", "hooks", "lib", "io.js"));
const { parseManagedCommand } = require(path.join(ROOT, "scripts", "lib", "managed-hooks.js"));
const matrix = require(path.join(ROOT, "bundle", "hooks", "lib", "orchestra-spawn-matrix.js"));
const { spawn, SUPPORTED_HOSTS } = require(path.join(ROOT, "bundle", "hooks", "lib", "spawn-adapter.js"));
const {
  buildStandaloneHooks,
  standaloneHooksPath,
  writeStandaloneHooks,
} = require(path.join(ROOT, "scripts", "merge-kiro-settings.js"));
const {
  CORE_PHASES,
  SDLC_PHASES,
  SDLC_7STAGE_PHASES,
  DELIVERY_EXTRA_AGENTS,
  PCORE_AGENTS,
} = require(path.join(ROOT, "bundle", "hooks", "lib", "constants.js"));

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

async function checkAsync(name, fn) {
  try {
    await fn();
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

// Build a deterministic child environment. Ambient host variables must not
// decide the test's host: detection tests set only their intended signal.
function hookEnv(overrides = {}) {
  const env = { ...process.env, ...overrides };
  for (const key of ["PCORE_HOOK_HOST", "KIRO_CONFIG_DIR", "USER_PROMPT"]) {
    if (!Object.prototype.hasOwnProperty.call(overrides, key)) delete env[key];
  }
  return env;
}

function copyHookRuntime(destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(path.join(ROOT, "bundle", "hooks"), destination, { recursive: true });
  return destination;
}

function runHook(script, input, env, cwd) {
  return spawnSync(process.execPath, [script], {
    cwd,
    env,
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 20000,
  });
}

function conductorStageAgents() {
  const names = new Set();
  for (const phase of CORE_PHASES) names.add(phase.agent);
  for (const phase of SDLC_PHASES) names.add(phase.agent);
  for (const phase of SDLC_7STAGE_PHASES) {
    names.add(phase.agent);
    for (const approval of phase.approvalAgents || []) names.add(approval);
  }
  for (const name of [...DELIVERY_EXTRA_AGENTS, ...PCORE_AGENTS]) names.add(name);
  return [...names].sort();
}

function hookNamesForCommand(hooks, commandPart) {
  const names = new Set();
  for (const hook of hooks) {
    if (hook.action?.command?.includes(commandPart) && hook.matcher) {
      for (const name of hook.matcher.split("|")) names.add(name);
    }
  }
  return names;
}

// ---------------------------------------------------------------- Kiro input

check("Kiro SubagentStop payload normalizes to shared hook fields", () => {
  const savedPrompt = process.env.USER_PROMPT;
  const savedSession = process.env.PCORE_SESSION_ID;
  const savedOpenCode = process.env.OPENCODE_SESSION_ID;
  delete process.env.USER_PROMPT;
  delete process.env.PCORE_SESSION_ID;
  delete process.env.OPENCODE_SESSION_ID;
  try {
    const input = normalizeHookInput({
      hook_event_name: "SubagentStop",
      cwd: "/tmp/project",
      session_id: "kiro-session",
      agent_id: "subagent-run-id",
      agent_name: "orchestra-verifier",
      last_assistant_message: "VERIFY_PASS",
    });
    assert.strictEqual(input.subagent_type, "orchestra-verifier");
    assert.strictEqual(input.status, "completed");
    assert.strictEqual(input.summary, "VERIFY_PASS");
    assert.strictEqual(process.env.PCORE_SESSION_ID, "kiro-session");

    const preserved = normalizeHookInput({
      hook_event_name: "SubagentStop",
      subagent_type: "keep-me",
      status: "failed",
      summary: "original",
      agent_name: "ignored",
      last_assistant_message: "replacement",
    });
    assert.strictEqual(preserved.subagent_type, "keep-me");
    assert.strictEqual(preserved.status, "failed");
    assert.strictEqual(preserved.summary, "original");

    const qoder = normalizeHookInput({ agent_type: "orchestra-planner" });
    assert.strictEqual(qoder.subagent_type, "orchestra-planner");
    assert.strictEqual(qoder.status, undefined);
  } finally {
    if (savedPrompt === undefined) delete process.env.USER_PROMPT;
    else process.env.USER_PROMPT = savedPrompt;
    if (savedSession === undefined) delete process.env.PCORE_SESSION_ID;
    else process.env.PCORE_SESSION_ID = savedSession;
    if (savedOpenCode === undefined) delete process.env.OPENCODE_SESSION_ID;
    else process.env.OPENCODE_SESSION_ID = savedOpenCode;
  }
});

check("Kiro Prompt Submit USER_PROMPT env fills prompt without overriding stdin", () => {
  const saved = process.env.USER_PROMPT;
  try {
    process.env.USER_PROMPT = "fix the login bug";
    const fromEnv = normalizeHookInput({ hook_event_name: "UserPromptSubmit" });
    assert.strictEqual(fromEnv.prompt, "fix the login bug");

    const fromStdin = normalizeHookInput({
      hook_event_name: "UserPromptSubmit",
      prompt: "stdin prompt wins",
    });
    assert.strictEqual(fromStdin.prompt, "stdin prompt wins");

    const otherEvent = normalizeHookInput({ hook_event_name: "SessionStart" });
    assert.strictEqual(otherEvent.prompt, "fix the login bug");
  } finally {
    if (saved === undefined) delete process.env.USER_PROMPT;
    else process.env.USER_PROMPT = saved;
  }
});

// ------------------------------------------------------ standalone hook doc

const source = JSON.parse(fs.readFileSync(path.join(ROOT, "bundle", "hooks.json"), "utf8"));

check("standalone Kiro V3 global hook document uses v1 triggers and absolute commands", () => {
  const home = tempDir("kiro-flow-hooks-");
  const doc = buildStandaloneHooks(source, home);

  assert.strictEqual(doc.version, "v1");
  assert(Array.isArray(doc.hooks));
  const triggers = [...new Set(doc.hooks.map((hook) => hook.trigger))].sort();
  assert.deepStrictEqual(triggers, [
    "SessionStart",
    "Stop",
    "SubagentStop",
    "UserPromptSubmit",
  ]);

  for (const hook of doc.hooks) {
    assert.strictEqual(typeof hook.name, "string");
    assert(hook.name.length > 0);
    assert.strictEqual(hook.action.type, "command");
    assert(hook.action.command.startsWith("node "), `${hook.name}: node command`);
    const parsed = parseManagedCommand(hook.action.command);
    assert(parsed?.target.startsWith(`${home.replace(/\\/g, "/")}/hooks/`), `${hook.name}: absolute quoted Kiro home command (${hook.action.command})`);
    assert(!hook.action.command.includes("./hooks/"), `${hook.name}: no relative command`);
    assert(!("loop_limit" in hook), `${hook.name}: no loop_limit`);
    assert(!("type" in hook), `${hook.name}: no Cursor type field`);
  }

  const subagent = doc.hooks.filter((hook) => hook.trigger === "SubagentStop");
  assert.strictEqual(subagent.length, source.hooks.subagentStop.length);
  assert.deepStrictEqual(
    subagent.map((hook) => hook.matcher),
    source.hooks.subagentStop.map((entry) => entry.matcher)
  );
  assert(
    subagent.some((hook) => hook.matcher.includes("orchestra-planner")),
    "planner matcher is preserved"
  );

  const prompt = doc.hooks.find((hook) => hook.trigger === "UserPromptSubmit");
  assert.strictEqual(prompt.timeout, 5);
  assert.strictEqual(prompt.matcher, undefined, "Cursor prompt matcher is not copied");
});

check("standalone builder preserves explicit timeouts and drops loop_limit", () => {
  const home = tempDir("kiro-flow-synthetic-");
  const doc = buildStandaloneHooks(
    {
      hooks: {
        subagentStop: [
          {
            command: "node ./hooks/orchestra-subagent-stop.js",
            matcher: "orchestra-*",
            timeout: 42,
            loop_limit: 3,
          },
        ],
        stop: [{ command: "node ./hooks/orchestra-stop.js", loop_limit: 5 }],
      },
    },
    home
  );
  assert.strictEqual(doc.hooks[0].timeout, 42);
  assert.strictEqual(doc.hooks[0].matcher, "orchestra-*");
  assert.strictEqual(doc.hooks[1].timeout, undefined);
  assert(!JSON.stringify(doc).includes("loop_limit"));
});

check("standalone Kiro hooks cover every conductor stage agent", () => {
  const home = tempDir("kiro-flow-stage-coverage-");
  const doc = buildStandaloneHooks(source, home);
  const required = conductorStageAgents();
  assert(required.includes("ai-trigger"));
  assert(required.includes("sre-agent-2"));
  assert(required.includes("on-call-engineer"));

  const continuation = hookNamesForCommand(doc.hooks, "orchestra-subagent-stop.js");
  const lifecycle = hookNamesForCommand(doc.hooks, "orchestra-lifecycle.js");
  for (const name of required) {
    assert(continuation.has(name), `SubagentStop matcher covers ${name}`);
    assert(lifecycle.has(name), `lifecycle matcher covers ${name}`);
  }

  const quality = hookNamesForCommand(doc.hooks, "orchestra-quality-gate.js");
  for (const name of ["review-agent", "release-agent"]) {
    assert(quality.has(name), `quality gate covers ${name}`);
  }
});

check("Kiro hook commands quote home directories containing spaces", () => {
  const parent = tempDir("kiro flow home ");
  const home = path.join(parent, ".kiro");
  const doc = buildStandaloneHooks(source, home);
  const hook = doc.hooks.find(
    (entry) =>
      entry.trigger === "SubagentStop" &&
      entry.action.command.includes("orchestra-subagent-stop.js")
  );
  assert(hook, "subagent stop hook exists");
  assert.strictEqual(parseManagedCommand(hook.action.command)?.target, `${home.replace(/\\/g, "/")}/hooks/orchestra-subagent-stop.js`);
  assert.strictEqual(hook.name, "orchestra-subagent-stop");
});

check("merger CLI is idempotent and preserves user settings with a spaced Kiro home", () => {
  const parent = tempDir("kiro flow merge ");
  const home = path.join(parent, ".kiro");
  fs.mkdirSync(home, { recursive: true });
  const settingsPath = path.join(home, "settings.json");
  const seeded = {
    model: "user-selected-model",
    mcpServers: { user: { command: "user-mcp" } },
    hooks: {
      UserPromptSubmit: [
        { hooks: [{ type: "command", command: "node /user/custom-prompt.js" }] },
      ],
      CustomUserEvent: [
        { hooks: [{ type: "command", command: "node /user/custom-event.js" }] },
      ],
    },
  };
  fs.writeFileSync(settingsPath, `${JSON.stringify(seeded, null, 2)}\n`);

  const env = { ...process.env, KIRO_CONFIG_DIR: home };
  const runMerger = () =>
    execFileSync(process.execPath, [path.join(ROOT, "scripts", "merge-kiro-settings.js")], {
      cwd: ROOT,
      env,
      encoding: "utf8",
    });

  runMerger();
  const firstSettings = fs.readFileSync(settingsPath, "utf8");
  const firstStandalone = fs.readFileSync(standaloneHooksPath(home), "utf8");
  runMerger();
  const secondSettings = fs.readFileSync(settingsPath, "utf8");
  const secondStandalone = fs.readFileSync(standaloneHooksPath(home), "utf8");

  assert.strictEqual(secondSettings, firstSettings, "settings.json is byte-identical after re-merge");
  assert.strictEqual(secondStandalone, firstStandalone, "standalone hooks are byte-identical after re-merge");
  const settings = JSON.parse(secondSettings);
  assert.strictEqual(settings.model, "user-selected-model");
  assert.deepStrictEqual(settings.mcpServers, { user: { command: "user-mcp" } });
  assert(
    settings.hooks.UserPromptSubmit.some((group) =>
      group.hooks.some((hook) => hook.command === "node /user/custom-prompt.js")
    ),
    "user prompt hook is preserved"
  );
  assert(
    settings.hooks.CustomUserEvent.some((group) =>
      group.hooks.some((hook) => hook.command === "node /user/custom-event.js")
    ),
    "unrelated user event is preserved"
  );
  const doc = JSON.parse(secondStandalone);
  const quoted = doc.hooks.find((hook) =>
    hook.action.command.includes("orchestra-subagent-stop.js")
  );
  assert(parseManagedCommand(quoted.action.command)?.target.startsWith(`${home.replace(/\\/g, "/")}/hooks/`), quoted.action.command);
});

check("standalone hook document writes under a temporary Kiro home only", () => {
  const home = tempDir("kiro-flow-write-");
  const doc = buildStandaloneHooks(source, home);
  const target = writeStandaloneHooks(doc, home, false);
  assert.strictEqual(target, standaloneHooksPath(home));
  assert(fs.existsSync(target));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(target, "utf8")), doc);

  const dryRunHome = tempDir("kiro-flow-dry-");
  const dryTarget = writeStandaloneHooks(doc, dryRunHome, true);
  assert(!fs.existsSync(dryTarget), "dry-run writes no hook document");
});

// ------------------------------------------------------------ spawn matrix

check("Kiro spawn matrix uses native conductor-driven subagent flow", () => {
  const kiro = matrix.PLATFORMS.kiro;
  assert(kiro, "PLATFORMS.kiro exists");
  assert.strictEqual(kiro.spawnTool, "invoke_sub_agent");

  const line = matrix.spawnLine("kiro", "orchestra-planner");
  assert(line.includes("subagent/orchestra-planner"), line);
  assert(line.includes("invoke_sub_agent"), line);
  assert(!line.includes("Task(subagent_type"), line);
  assert(!line.includes("Cursor **Task**"), line);

  const handoff = matrix.handoffBlock("kiro");
  assert(handoff.includes("subagent/orchestra-planner"), handoff);
  assert(/conductor-driven/i.test(handoff), handoff);
  assert(!handoff.includes("Cursor **Task**"), handoff);

  const ambient = matrix.ambientContextBlock();
  assert(ambient.includes("Kiro"), ambient);
  assert(ambient.includes("subagent/<name>"), ambient);

  const table = matrix.toolsMatrixMarkdown();
  assert(table.includes("Kiro CLI"), "tools matrix has a Kiro column");
  assert(table.includes("subagent/<name>"), "tools matrix documents native selectors");
});

// ---------------------------------------------------------- spawn adapter

function writeSession(stateDir, sessionId, session) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    path.join(stateDir, "orchestra.json"),
    `${JSON.stringify({ version: 3, sessions: { [sessionId]: session } }, null, 2)}\n`
  );
}

function readSession(stateDir, sessionId) {
  const root = JSON.parse(fs.readFileSync(path.join(stateDir, "orchestra.json"), "utf8"));
  return root.sessions[sessionId];
}

function baseSession(overrides) {
  return {
    version: 3,
    active: true,
    goal: "verify Kiro stage flow",
    loopMode: "core",
    currentPhase: "plan",
    currentPhaseIndex: 0,
    phase: "plan",
    started_at: new Date().toISOString(),
    last_subagent: null,
    iteration: 0,
    max_iterations: 8,
    host: "kiro",
    memory: {
      phases_completed: [],
      files_changed: [],
      errors: [],
      decisions: [],
      context_summary: "",
      fix_cycles: 0,
    },
    qualityGates: { passed: [], failed: [], skipped: [], allRequiredPassed: false },
    lifecycle: { events: [], phase_history: [] },
    heartbeat: {},
    resumable: {},
    ...overrides,
  };
}

check("Kiro prompt hook emits a native handoff on real stdin/stdout", () => {
  const stateDir = tempDir("kiro-flow-prompt-state-");
  const cwd = tempDir("kiro-flow-prompt-cwd-");
  // Custom Kiro home: not under a `.kiro` path and with no host env. The
  // standalone hook document beside the hook is the installed-location marker.
  const kiroHome = path.join(tempDir("kiro-flow-custom-home-"), "custom-kiro-home");
  const hooksDir = copyHookRuntime(path.join(kiroHome, "hooks"));
  fs.writeFileSync(
    path.join(hooksDir, "orchestra-hooks.json"),
    '{"version":"v1","hooks":[]}\n'
  );
  const input = {
    hook_event_name: "UserPromptSubmit",
    cwd,
    session_id: "kiro-prompt",
  };
  const env = hookEnv({
    PCORE_STATE_DIR: stateDir,
    PCORE_SESSION_ID: "kiro-prompt",
    USER_PROMPT: "fix the login bug",
  });
  const result = runHook(path.join(hooksDir, "orchestra-prompt.js"), input, env, cwd);
  assert.strictEqual(result.status, 0, result.stderr || result.error?.message);
  const out = result.stdout.trim();
  assert(out.length > 0, "prompt hook produced context");
  assert(!out.startsWith("{"), `Kiro output is plain context, not JSON: ${out.slice(0, 120)}`);
  assert(!out.includes("additional_context"), "no Cursor JSON envelope on Kiro");
  assert(!out.includes("Task tool"), "no Cursor Task handoff on Kiro");
  assert(!/Task\(subagent_type|subagent_type=/.test(out), "no Cursor Task payload syntax");
  assert(out.includes("subagent/orchestra-planner"), out.slice(0, 500));
  assert(out.includes("invoke_sub_agent"), "Kiro native invocation is named");
});

check("Kiro SessionStart emits plain context from a .kiro installed path", () => {
  const stateDir = tempDir("kiro-flow-session-state-");
  const hooksDir = copyHookRuntime(
    path.join(tempDir("kiro-flow-dot-kiro-"), ".kiro", "hooks")
  );
  const env = hookEnv({
    PCORE_STATE_DIR: stateDir,
    PCORE_SESSION_ID: "kiro-session-start",
  });
  const result = runHook(
    path.join(hooksDir, "orchestra-session-start.js"),
    {
      hook_event_name: "SessionStart",
      session_id: "kiro-session-start",
      cwd: ROOT,
    },
    env,
    tempDir("kiro-flow-session-cwd-")
  );
  assert.strictEqual(result.status, 0, result.stderr || result.error?.message);
  const out = result.stdout.trim();
  assert(out.length > 0, "session context is emitted");
  assert(!out.startsWith("{"), `Kiro output is plain context: ${out.slice(0, 120)}`);
  assert(!out.includes("additional_context"), "no Cursor JSON envelope on Kiro");
});

check("explicit PCORE_HOOK_HOST is authoritative in both directions", () => {
  const stateDir = tempDir("kiro-flow-explicit-host-state-");
  const cwd = tempDir("kiro-flow-explicit-host-cwd-");

  // No .kiro path or marker exists here: the explicit host is the only signal.
  const kiro = runHook(
    path.join(ROOT, "bundle", "hooks", "orchestra-session-start.js"),
    { hook_event_name: "SessionStart", session_id: "explicit-kiro", cwd },
    hookEnv({
      PCORE_STATE_DIR: stateDir,
      PCORE_SESSION_ID: "explicit-kiro",
      PCORE_HOOK_HOST: "kiro",
    }),
    cwd
  );
  assert.strictEqual(kiro.status, 0, kiro.stderr || kiro.error?.message);
  assert(!kiro.stdout.trim().startsWith("{"), "explicit kiro gets plain output");

  // Conversely, an explicit non-Kiro host must override a real Kiro marker.
  const hooksDir = copyHookRuntime(
    path.join(tempDir("kiro-flow-explicit-marker-"), "custom-kiro", "hooks")
  );
  fs.writeFileSync(
    path.join(hooksDir, "orchestra-hooks.json"),
    '{"version":"v1","hooks":[]}\n'
  );
  const cursor = runHook(
    path.join(hooksDir, "orchestra-session-start.js"),
    { hook_event_name: "SessionStart", session_id: "explicit-cursor", cwd },
    hookEnv({
      PCORE_STATE_DIR: stateDir,
      PCORE_SESSION_ID: "explicit-cursor",
      PCORE_HOOK_HOST: "cursor",
    }),
    cwd
  );
  assert.strictEqual(cursor.status, 0, cursor.stderr || cursor.error?.message);
  assert(cursor.stdout.trim().startsWith("{"), "explicit cursor keeps JSON output");
  assert.strictEqual(
    typeof JSON.parse(cursor.stdout).additional_context,
    "string",
    "explicit non-Kiro host uses the normal Cursor/Qoder envelope"
  );
});

check("KIRO_CONFIG_DIR does not leak Kiro output into Cursor or Qoder hooks", () => {
  const parent = tempDir("kiro-flow-cross-host-");
  const kiroHome = path.join(parent, "custom-kiro-home");
  fs.mkdirSync(path.join(kiroHome, "hooks"), { recursive: true });
  fs.writeFileSync(
    path.join(kiroHome, "hooks", "orchestra-hooks.json"),
    '{"version":"v1","hooks":[]}\n'
  );

  for (const hostDir of [".cursor", ".qoder"]) {
    const hooksDir = copyHookRuntime(path.join(parent, hostDir, "hooks"));
    const cwd = tempDir(`kiro-flow-cross-${hostDir.slice(1)}-cwd-`);
    const stateDir = tempDir(`kiro-flow-cross-${hostDir.slice(1)}-state-`);
    const common = {
      PCORE_STATE_DIR: stateDir,
      PCORE_SESSION_ID: `${hostDir}-prompt`,
      KIRO_CONFIG_DIR: kiroHome,
      USER_PROMPT: "ambient prompt must not select Kiro",
    };

    // No marker or .kiro path exists beside these hooks. Ambient
    // KIRO_CONFIG_DIR/USER_PROMPT must not change their host contract.
    const prompt = runHook(
      path.join(hooksDir, "orchestra-prompt.js"),
      {
        hook_event_name: "UserPromptSubmit",
        cwd,
        session_id: `${hostDir}-prompt`,
        prompt: "fix the login bug",
      },
      hookEnv(common),
      cwd
    );
    assert.strictEqual(
      prompt.status,
      0,
      `${hostDir} prompt: ${prompt.stderr || prompt.error?.message}`
    );
    assert(
      prompt.stdout.trim().startsWith("{"),
      `${hostDir} prompt keeps JSON output: ${prompt.stdout.slice(0, 120)}`
    );
    assert.strictEqual(
      typeof JSON.parse(prompt.stdout).additional_context,
      "string",
      `${hostDir} prompt keeps its additional_context envelope`
    );

    const session = runHook(
      path.join(hooksDir, "orchestra-session-start.js"),
      {
        hook_event_name: "SessionStart",
        cwd,
        session_id: `${hostDir}-session`,
      },
      hookEnv({ ...common, PCORE_SESSION_ID: `${hostDir}-session` }),
      cwd
    );
    assert.strictEqual(
      session.status,
      0,
      `${hostDir} session: ${session.stderr || session.error?.message}`
    );
    assert(
      session.stdout.trim().startsWith("{"),
      `${hostDir} session keeps JSON output: ${session.stdout.slice(0, 120)}`
    );
    assert.strictEqual(
      typeof JSON.parse(session.stdout).additional_context,
      "string",
      `${hostDir} session keeps its additional_context envelope`
    );
  }
});

check("Kiro SubagentStop executes for a stage agent, blocks on missing token, and persists state", () => {
  const stateDir = tempDir("kiro-flow-stop-state-");
  writeSession(
    stateDir,
    "kiro-stage",
    baseSession({ loopMode: "sdlc-7stage", currentPhase: "plan", phase: "plan" })
  );
  const result = spawnSync(
    process.execPath,
    [path.join(ROOT, "bundle", "hooks", "orchestra-subagent-stop.js")],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        PCORE_STATE_DIR: stateDir,
        PCORE_SESSION_ID: "kiro-stage",
        PCORE_HOOK_HOST: "kiro",
      },
      input: JSON.stringify({
        hook_event_name: "SubagentStop",
        cwd: ROOT,
        session_id: "kiro-stage",
        agent_id: "run-ai-trigger",
        agent_name: "ai-trigger",
        last_assistant_message: "Inspected the issue and gathered evidence, but no final token yet.",
      }),
      encoding: "utf8",
      timeout: 20000,
    }
  );
  assert.strictEqual(result.status, 0, result.stderr || result.error?.message);
  const payload = JSON.parse(result.stdout.trim());
  assert.strictEqual(payload.decision, "block");
  assert.strictEqual(typeof payload.reason, "string");
  assert(payload.reason.includes("PLAN_READY"), payload.reason);
  assert(!("tool" in payload), "no synthetic tool call is emitted");

  const session = readSession(stateDir, "kiro-stage");
  assert.strictEqual(session.host, "kiro");
  assert.strictEqual(session.last_subagent, "ai-trigger");
  assert.strictEqual(session.memory.resumeAttemptsPerStage.plan, 1);
  assert.strictEqual(session.last_outcome.decision, "block");
  assert.strictEqual(session.last_outcome.reason, "token-missing");
});

check("Kiro fix-required transition stays conductor-driven and updates state", () => {
  const stateDir = tempDir("kiro-flow-fix-state-");
  const worktree = tempDir("kiro-flow-fix-worktree-");
  writeSession(
    stateDir,
    "kiro-fix",
    baseSession({
      loopMode: "core",
      currentPhase: "review",
      phase: "review",
      worktreePath: worktree,
    })
  );
  const result = spawnSync(
    process.execPath,
    [path.join(ROOT, "bundle", "hooks", "orchestra-subagent-stop.js")],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        PCORE_STATE_DIR: stateDir,
        PCORE_SESSION_ID: "kiro-fix",
        PCORE_HOOK_HOST: "kiro",
      },
      input: JSON.stringify({
        hook_event_name: "SubagentStop",
        cwd: ROOT,
        session_id: "kiro-fix",
        agent_name: "orchestra-reviewer",
        last_assistant_message: "FIX_REQUIRED\nAddress the failing review findings.",
      }),
      encoding: "utf8",
      timeout: 20000,
    }
  );
  assert.strictEqual(result.status, 0, result.stderr || result.error?.message);
  const payload = JSON.parse(result.stdout.trim());
  assert.strictEqual(typeof payload.followup_message, "string");
  assert(payload.followup_message.includes("subagent/orchestra-implementer"));
  assert(!("tool" in payload), "Kiro hook does not synthesize a Cursor/Qoder tool call");

  const session = readSession(stateDir, "kiro-fix");
  assert.strictEqual(session.currentPhase, "implement");
  assert.strictEqual(session.memory.fix_cycles, 1);
  assert.strictEqual(session.memory.fixCyclesPerStage.implement, 1);
});

const adapterCheck = checkAsync("Kiro spawn adapter is conductor-driven and emits no tool-call JSON", async () => {
  assert(SUPPORTED_HOSTS.includes("kiro"), "kiro is a supported host");
  const stateDir = tempDir("kiro-flow-state-");
  const savedState = process.env.PCORE_STATE_DIR;
  const originalWrite = process.stdout.write;
  let captured = "";
  process.env.PCORE_STATE_DIR = stateDir;
  process.stdout.write = function capture(chunk, ...args) {
    captured += String(chunk);
    return true;
  };
  try {
    const result = await spawn(
      "orchestra-planner",
      { goal: "verify Kiro native flow" },
      null,
      "kiro"
    );
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.error, null);
    assert.strictEqual(result.result.mode, "conductor-driven");
    assert.strictEqual(result.result.taskCall, null);
    assert(result.result.instruction.includes("subagent/orchestra-planner"));
    assert(result.result.instruction.includes("invoke_sub_agent"));
    assert(!/Task\(subagent_type/.test(result.result.instruction));
    assert.strictEqual(captured, "", "no Cursor/Qoder tool-call JSON is written to stdout");
  } finally {
    process.stdout.write = originalWrite;
    if (savedState === undefined) delete process.env.PCORE_STATE_DIR;
    else process.env.PCORE_STATE_DIR = savedState;
  }
});

(async () => {
  await adapterCheck;
  for (const dir of tmpDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best-effort cleanup only
    }
  }
  console.log(`\nKiro flow tests: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
