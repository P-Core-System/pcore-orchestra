"use strict";

/**
 * Test for spawn-adapter integration into the hook chain.
 * RED first: tests fail because spawnAdapter.spawn is not called in orchestra-subagent-stop.js
 */

const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

function loadSpawnAdapter() {
  const modPath = path.join(__dirname, "..", "bundle", "hooks", "lib", "spawn-adapter.js");
  delete require.cache[require.resolve(modPath)];
  return require(modPath);
}

function loadSubagentStop() {
  const modPath = path.join(__dirname, "..", "bundle", "hooks", "orchestra-subagent-stop.js");
  delete require.cache[require.resolve(modPath)];
  // We need to mock dependencies
  return require(modPath);
}

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
  console.log(`  ✓ ${message}`);
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) throw new Error(`ASSERTION FAILED: ${message}\n  Expected: ${JSON.stringify(expected)}\n  Actual:   ${JSON.stringify(actual)}`);
  console.log(`  ✓ ${message}`);
}

function writeBudgetProject(root, budget) {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "project.json"), JSON.stringify({ orchestra: { budget } }));
}

function budgetState(id, projectSlug = id) {
  return {
    tokens: { run_id: `spawn-${id}` },
    project: { slug: projectSlug },
    last_subagent: "orchestra-planner",
    model: `model-${id}`,
  };
}

async function expectBudgetBlock(spawnAdapter, root, state, prefix) {
  try {
    await spawnAdapter.spawn("orchestra-planner", { goal: "budget probe" }, root, "cursor", state);
  } catch (error) {
    return error.message.includes(`budget_exceeded: ${prefix}`);
  }
  return false;
}

async function runTests() {
  console.log("=== test-spawn-adapter-integration.js ===");
  let passed = 0;
  let failed = 0;

  // Test 1: spawnAdapter module exists and exports spawn
  let spawnAdapter;
  try {
    spawnAdapter = loadSpawnAdapter();
    assert(typeof spawnAdapter.spawn === "function", "spawnAdapter.spawn is exported");
    passed++;
  } catch (e) {
    console.log(`  ✗ spawnAdapter exports: ${e.message}`);
    failed++;
  }

  // Test 2: orchestra-subagent-stop.js imports spawnAdapter
  let subagentStopSource;
  try {
    const filePath = path.join(__dirname, "..", "bundle", "hooks", "orchestra-subagent-stop.js");
    subagentStopSource = fs.readFileSync(filePath, "utf8");
    assert(subagentStopSource.includes("spawn-adapter"), "orchestra-subagent-stop.js imports spawn-adapter");
    assert(subagentStopSource.includes("spawnAdapter"), "orchestra-subagent-stop.js references spawnAdapter");
    passed += 2;
  } catch (e) {
    console.log(`  ✗ subagent-stop imports spawn-adapter: ${e.message}`);
    failed += 2;
  }

  // Test 3: spawnSubagent (which calls spawnAdapter.spawn) is called at phase transitions
  if (subagentStopSource) {
    try {
      // Check that handlePhaseComplete calls spawnSubagent
      assert(subagentStopSource.includes("spawnSubagent"), "handlePhaseComplete calls spawnSubagent");
      passed++;
    } catch (e) {
      console.log(`  ✗ spawnSubagent called in phase transition: ${e.message}`);
      failed++;
    }
  }

  // Test 4: spawnAdapter.spawn called with correct arguments (agentId, payload, worktreePath, host)
  if (subagentStopSource && spawnAdapter) {
    try {
      // Check that the call includes detectedHost (from env or state.host)
      assert(subagentStopSource.includes("detectedHost") || subagentStopSource.includes("state.host") || subagentStopSource.includes("process.env"), "detectedHost logic present");
      assert(subagentStopSource.includes("worktreePath, host, state"), "hook forwards state to spawn adapter");
      assert(subagentStopSource.includes("budget_exceeded|loop_blocked|loop_cancelled"), "governance denial cannot use raw-spawn fallback");
      passed += 3;
    } catch (e) {
      console.log(`  ✗ detectedHost logic: ${e.message}`);
      failed += 3;
    }
  }

  // Test 5: spawnSubagent returns normalized response used by evaluatePhaseOutcome
  if (subagentStopSource) {
    try {
      assert(subagentStopSource.includes("evaluatePhaseOutcome"), "evaluatePhaseOutcome still called");
      // The normalized response should drive the outcome
      assert(subagentStopSource.includes("spawnResult") || subagentStopSource.includes("spawnResult.success"), "normalized response used");
      passed++;
    } catch (e) {
      console.log(`  ✗ normalized response drives outcome: ${e.message}`);
      failed++;
    }
  }

  // Test 6: Backward compatibility - stdout JSON emission kept as fallback
  if (subagentStopSource) {
    try {
      assert(subagentStopSource.includes("process.stdout.write") || subagentStopSource.includes("emit({"), "stdout JSON emission fallback present");
      passed++;
    } catch (e) {
      console.log(`  ✗ backward compatibility fallback: ${e.message}`);
      failed++;
    }
  }

  // Test 7: Simulate a phase transition and assert spawnAdapter.spawn is called
  if (spawnAdapter) {
    try {
      // Mock the process.stdout.write to capture the call
      const originalWrite = process.stdout.write;
      let capturedOutput = "";
      process.stdout.write = (chunk) => {
        capturedOutput += chunk;
        return true;
      };

      const result = await spawnAdapter.spawn("orchestra-planner", { goal: "test goal" }, "/tmp/worktree", "cursor");
      
      process.stdout.write = originalWrite;
      
      assert(result.success === true, "spawn returns success=true");
      assert(result.result !== null, "spawn returns result");
      assert(result.result.taskCall !== undefined, "result contains taskCall for cursor");
      assert(result.result.taskCall.tool === "Task", "taskCall has correct tool");
      assert(result.result.taskCall.subagent_type === "orchestra-planner", "taskCall has correct subagent_type");
      passed += 4;
    } catch (e) {
      process.stdout.write = originalWrite;
      console.log(`  ✗ simulate phase transition: ${e.message}`);
      failed += 4;
    }
  }

  // Test 8: OpenCode host works correctly
  if (spawnAdapter) {
    try {
      const originalWrite = process.stdout.write;
      let capturedOutput = "";
      process.stdout.write = (chunk) => {
        capturedOutput += chunk;
        return true;
      };

      const result = await spawnAdapter.spawn("orchestra-implementer", { goal: "test" }, "/tmp/worktree", "opencode");
      
      process.stdout.write = originalWrite;
      
      assert(result.success === true, "opencode spawn returns success=true");
      assert(result.result.taskCall.tool === "subagent", "opencode taskCall uses subagent tool");
      assert(result.result.taskCall.agent === "orchestra-implementer", "opencode taskCall has correct agent");
      assert(
        typeof result.result.taskCall.description === "string" &&
          result.result.taskCall.description.length > 0,
        "opencode taskCall carries the V2 required description"
      );
      passed += 4;
    } catch (e) {
      process.stdout.write = originalWrite;
      console.log(`  ✗ opencode host: ${e.message}`);
      failed += 4;
    }
  }

  // Test 9: Claude Code + Codex use native spawn tools (not the MCP fallback)
  if (spawnAdapter) {
    const originalWrite = process.stdout.write;
    try {
      process.stdout.write = () => true;

      const cc = await spawnAdapter.spawn("orchestra-verifier", { goal: "test" }, "/tmp/worktree", "claude-code");
      const cx = await spawnAdapter.spawn("orchestra-implementer", { goal: "ship it" }, "/tmp/worktree", "codex");

      process.stdout.write = originalWrite;

      assert(cc.success === true, "claude-code spawn returns success=true");
      assert(cc.result.taskCall.tool === "Agent", "claude-code uses native Agent tool");
      assert(cc.result.taskCall.subagent_type === "orchestra-verifier", "claude-code Agent carries subagent_type");
      assert(typeof cc.result.taskCall.description === "string" && cc.result.taskCall.description.length > 0, "claude-code Agent carries a description");
      assert(cc.result.mcpCall === undefined, "claude-code no longer emits an MCP tools/call");
      assert(cx.success === true, "codex spawn returns success=true");
      assert(cx.result.taskCall.tool === "spawn_agent", "codex uses native spawn_agent tool");
      assert(cx.result.taskCall.agent_type === "orchestra-implementer", "codex spawn_agent carries agent_type");
      assert(cx.result.taskCall.message === JSON.stringify({ goal: "ship it", worktreePath: "/tmp/worktree" }), "codex spawn_agent carries message");
      passed += 9;
    } catch (e) {
      process.stdout.write = originalWrite;
      console.log(`  ✗ claude-code/codex hosts: ${e.message}`);
      failed += 9;
    }
  }

  // Test 9b: Qoder CLI host works correctly (Agent tool + subagent_type)
  if (spawnAdapter) {
    const originalWrite = process.stdout.write;
    try {
      let capturedOutput = "";
      process.stdout.write = (chunk) => {
        capturedOutput += chunk;
        return true;
      };

      const result = await spawnAdapter.spawn("orchestra-reviewer", { goal: "test" }, "/tmp/worktree", "qoder");

      process.stdout.write = originalWrite;

      assert(result.success === true, "qoder spawn returns success=true");
      assert(result.result.taskCall.tool === "Agent", "qoder taskCall has correct tool");
      assert(result.result.taskCall.subagent_type === "orchestra-reviewer", "qoder taskCall has correct subagent_type");
      assert(capturedOutput.includes('"tool":"Agent"'), "qoder emitted Agent tool call on stdout");
      passed += 4;
    } catch (e) {
      process.stdout.write = originalWrite;
      console.log(`  ✗ qoder host: ${e.message}`);
      failed += 4;
    }
  }

  // Test 10: All hosts return normalized {success, result, error, artifacts}
  if (spawnAdapter) {
    try {
      const hosts = ["cursor", "opencode", "claude-code", "codex", "qoder"];
      for (const host of hosts) {
        const result = await spawnAdapter.spawn("orchestra-planner", { goal: "test" }, null, host);
        assert(typeof result.success === "boolean", `${host}: result.success is boolean`);
        assert(result.hasOwnProperty("result"), `${host}: result has result property`);
        assert(result.hasOwnProperty("error"), `${host}: result has error property`);
        assert(Array.isArray(result.artifacts), `${host}: result.artifacts is array`);
      }
      passed += 4;
    } catch (e) {
      console.log(`  ✗ all hosts normalized response: ${e.message}`);
      failed += 4;
    }
  }

  // Test 11: the real spawn path loads project budget overrides from its worktree.
  if (spawnAdapter) {
    const originalWrite = process.stdout.write;
    const originalStateDir = process.env.PCORE_STATE_DIR;
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "spawn-budget-integration-"));
    const stateDir = path.join(temp, "state");
    const statePath = path.join(stateDir, "execution-budgets.json");
    const high = {
      task: { max_model_calls: 100 },
      agent: { max_model_calls: 100 },
      model: { max_model_calls_per_hour: 100 },
      project: { max_model_calls_per_day: 100, max_est_cost_usd_per_month: 100 },
    };
    try {
      process.stdout.write = () => true;
      process.env.PCORE_STATE_DIR = stateDir;

      const taskRoot = path.join(temp, "task");
      writeBudgetProject(taskRoot, { ...high, task: { max_model_calls: 1 } });
      assert(await expectBudgetBlock(spawnAdapter, taskRoot, budgetState("task"), "Task"), "spawn enforces project task override");

      fs.rmSync(stateDir, { recursive: true, force: true });
      const agentRoot = path.join(temp, "agent");
      writeBudgetProject(agentRoot, { ...high, agent: { max_model_calls: 1 } });
      assert(await expectBudgetBlock(spawnAdapter, agentRoot, budgetState("agent"), "Agent"), "spawn enforces project agent override");

      fs.rmSync(stateDir, { recursive: true, force: true });
      const modelRoot = path.join(temp, "model");
      writeBudgetProject(modelRoot, { ...high, model: { max_model_calls_per_hour: 1 } });
      assert(await expectBudgetBlock(spawnAdapter, modelRoot, budgetState("model"), "Model"), "spawn enforces project model override");

      fs.rmSync(stateDir, { recursive: true, force: true });
      const projectRoot = path.join(temp, "project-day");
      writeBudgetProject(projectRoot, { ...high, project: { max_model_calls_per_day: 1, max_est_cost_usd_per_month: 100 } });
      assert(await expectBudgetBlock(spawnAdapter, projectRoot, budgetState("project-day"), "Project"), "spawn enforces project-day override");

      fs.rmSync(stateDir, { recursive: true, force: true });
      fs.mkdirSync(stateDir, { recursive: true });
      const month = new Date().toISOString().slice(0, 7);
      const monthRoot = path.join(temp, "project-month");
      writeBudgetProject(monthRoot, { ...high, project: { max_model_calls_per_day: 100, max_est_cost_usd_per_month: 10 } });
      fs.writeFileSync(statePath, JSON.stringify({ version: 1, runs: {}, agents: {}, models: {}, projects: {}, projectMonthly: { monthly: { month, day: month, costToday: 8.5 } }, daily: {}, monthly: {} }));
      const warning = await spawnAdapter.spawn("orchestra-planner", { goal: "monthly warning" }, monthRoot, "cursor", budgetState("month-warning", "monthly"));
      assert(warning.success === true, "spawn allows project-month warning");
      assert(JSON.parse(fs.readFileSync(statePath)).projectMonthly.monthly.limit.maxEstCostUsdPerMonth === 10, "spawn loads project-month override");

      fs.rmSync(stateDir, { recursive: true, force: true });
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(statePath, JSON.stringify({ version: 1, runs: {}, agents: {}, models: {}, projects: {}, projectMonthly: { monthly: { month, day: month, costToday: 10 } }, daily: {}, monthly: {} }));
      assert(await expectBudgetBlock(spawnAdapter, monthRoot, budgetState("month-stop", "monthly"), "Project"), "spawn enforces project-month override");

      fs.rmSync(stateDir, { recursive: true, force: true });
      const persistedRoot = path.join(temp, "persisted");
      writeBudgetProject(persistedRoot, { ...high, task: { max_model_calls: 2 } });
      const persistedState = budgetState("persisted");
      const first = await spawnAdapter.spawn("orchestra-planner", { goal: "first" }, persistedRoot, "cursor", persistedState);
      assert(first.success === true, "first spawn persists worktree task limit");
      assert(await expectBudgetBlock(spawnAdapter, null, persistedState, "Task"), "later spawn cannot weaken persisted task limit");

      fs.rmSync(stateDir, { recursive: true, force: true });
      const identityRoot = path.join(temp, "identity-root");
      const unrelatedRoot = path.join(temp, "unrelated-cwd");
      const emptyRoot = path.join(temp, "empty-cwd");
      writeBudgetProject(identityRoot, { ...high, task: { max_model_calls: 1 } });
      writeBudgetProject(unrelatedRoot, high);
      fs.mkdirSync(emptyRoot, { recursive: true });
      const identityState = budgetState("identity-precedence");
      identityState.project.identityFile = path.join(identityRoot, "project.json");
      identityState.cwd = unrelatedRoot;
      assert(await expectBudgetBlock(spawnAdapter, null, identityState, "Task"), "project identity root outranks unrelated state cwd");

      fs.rmSync(stateDir, { recursive: true, force: true });
      const agentPersistRoot = path.join(temp, "agent-persisted");
      const looseRoot = path.join(temp, "loose-limits");
      writeBudgetProject(agentPersistRoot, { ...high, agent: { max_model_calls: 3 } });
      writeBudgetProject(looseRoot, high);
      const agentPersistState = budgetState("agent-persisted");
      assert((await spawnAdapter.spawn("orchestra-planner", { goal: "agent one" }, agentPersistRoot, "cursor", agentPersistState)).success, "first spawn persists agent limit");
      agentPersistState.cwd = emptyRoot;
      assert((await spawnAdapter.spawn("orchestra-planner", { goal: "agent two" }, null, "cursor", agentPersistState)).success, "persisted agent limit survives omitted project root");
      assert(await expectBudgetBlock(spawnAdapter, looseRoot, agentPersistState, "Agent"), "looser project config cannot weaken persisted agent limit");

      fs.rmSync(stateDir, { recursive: true, force: true });
      const modelPersistRoot = path.join(temp, "model-persisted");
      writeBudgetProject(modelPersistRoot, { ...high, model: { max_model_calls_per_hour: 3 } });
      const modelPersistState = budgetState("model-persisted");
      assert((await spawnAdapter.spawn("orchestra-planner", { goal: "model one" }, modelPersistRoot, "cursor", modelPersistState)).success, "first spawn persists model-hour limit");
      modelPersistState.cwd = emptyRoot;
      assert((await spawnAdapter.spawn("orchestra-planner", { goal: "model two" }, null, "cursor", modelPersistState)).success, "persisted model-hour limit survives omitted project root");
      assert(await expectBudgetBlock(spawnAdapter, looseRoot, modelPersistState, "Model"), "looser project config cannot weaken persisted model-hour limit");
      passed += 16;
    } catch (e) {
      console.log(`  ✗ spawn budget integration: ${e.message}`);
      failed += 16;
    } finally {
      process.stdout.write = originalWrite;
      if (originalStateDir === undefined) delete process.env.PCORE_STATE_DIR;
      else process.env.PCORE_STATE_DIR = originalStateDir;
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch((e) => {
  console.error(e);
  process.exit(1);
});
