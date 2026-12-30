#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { readStdinJson, emit } = require("./lib/io.js");
const { saveState, updateState, DEFAULT_STATE } = require("./lib/state-manager.js");
const {
  getPhaseChain,
  getAgentForPhase,
  getPhaseInfo,
  getImplementPhaseId,
  getPhasesForMode,
  reviewerNeedsFix,
  normalizeLoopMode,
  LOOP_MODE_ENTERPRISE,
  LOOP_MODE_SDLC_7STAGE,
} = require("./lib/phase-engine.js");
const { emitLifecycleEvent, endPhaseTimer, startPhaseTimer } = require("./lib/lifecycle-recorder.js");
const { flushShortToLong, recordPhasePlanOutcome, learnProjectPattern } = require("./lib/memory-manager.js");
const { recordOrchestrationRun } = require("./lib/history-recorder.js");
const { bumpProjectVersion, addChangelogEntry } = require("./lib/version-manager.js");
const { passGate, failGate, skipGate } = require("./lib/quality-gate.js");
const { addTechDebt, generateProjectSummary, loadProjectState, saveProjectState } = require("./lib/project-manager.js");
const { loadDailyState, saveDailyState, getOrCreateTodayEntry, generateDailySummary } = require("./lib/daily-planner.js");
const { recordPhaseTokens, finalizeRunTokens } = require("./lib/token-tracker.js");
const { buildPhaseHandoff, buildHandoffEnforcement } = require("./lib/handoff-enforcer.js");
const { runEvidenceChecks, applyEvidenceToGates } = require("./lib/evidence-runner.js");
const { validateSixFileContext } = require("./lib/context-detector.js");
const { saveCheckpoint } = require("./lib/checkpoint-manager.js");
const { savePlanArtifact, buildPlanHandoffLine } = require("./lib/plan-artifact.js");
const { writeCycleReport } = require("./lib/cycle-report.js");
const { checkPhaseCommitGate } = require("./lib/phase-commit-gate.js");
const { evaluatePhaseOutcome } = require("./lib/phase-outcome.js");
const { PHASE_BLOCKED_EVENT } = require("./lib/constants.js");
const {
  createRunWorktree,
  cleanupRunWorktree,
  getWorktreePath,
} = require("./lib/worktree-manager.js");
const { canRunInParallel } = require("./lib/orchestra-spawn-matrix.js");
const { charge: chargeBudget, observe: observeBudget, formatBudgetLine: formatBudgetLine } = require("./lib/request-budget.js");
const { spawn: spawnAdapter, SUPPORTED_HOSTS } = require("./lib/spawn-adapter.js");
const loopDetector = require("./lib/loop-detector.js");

// Load agent registry for independence checks
let agentRegistry = null;
try {
  agentRegistry = require("../agent-registry.json");
} catch {}

// Phase 2 domain event log — lazy + guarded so a missing/broken domain module
// can never take the host hook down (fail-open by design).
let recordPhaseOutcome = null;
try {
  ({ recordPhaseOutcome } = require("./lib/domain/index.js"));
} catch {}

// MCP server — lazy + guarded for fail-open
let mcpServer = null;
try {
  ({ start: mcpServerStart, stop: mcpServerStop } = require("./lib/mcp-server.js"));
} catch {}

// Module-level WeakMap to track MCP server instances per runId
const mcpServerInstances = new WeakMap();

/** Detect host from environment or state. */
function detectHost(state) {
  // Installed Kiro hooks live under ~/.kiro/hooks. This must win over a
  // previously persisted host: older hooks defaulted Kiro runs to "cursor"
  // before Kiro was a supported host.
  if (/(^|[\\/])\.kiro([\\/]|$)/.test(__dirname)) return "kiro";
  // Custom KIRO_CONFIG_DIR installs may not live under a `.kiro` directory.
  // The standalone hook document is the Kiro-owned marker in that case.
  try {
    if (fs.existsSync(path.join(__dirname, "orchestra-hooks.json"))) return "kiro";
  } catch {}
  // Check state.host next (explicitly set)
  if (state?.host && SUPPORTED_HOSTS.includes(state.host)) {
    return state.host;
  }
  // Check environment variables
  if (process.env.CURSOR_TRACE_ID) return "cursor";
  if (process.env.OPENCODE_SESSION_ID) return "opencode";
  if (process.env.CLAUDE_CODE_SESSION_ID) return "claude-code";
  if (process.env.CODEX_SESSION_ID) return "codex";
  if (process.env.QODER_CLI || process.env.QODER_PID || process.env.QODER_SESSION_ID) return "qoder";
  // Installed Qoder hooks live under ~/.qoder/hooks
  if (/(^|[\\/])\.qoder([\\/]|$)/.test(__dirname)) return "qoder";
  // Default to cursor for backward compatibility
  return "cursor";
}

/**
 * Kiro's SubagentStop hook cannot synthesize the next spawn. The Kiro
 * conductor invokes native subagent/<agent> tools after reading the result,
 * so the hook keeps bookkeeping but skips adapter emission.
 */
function isConductorDrivenHost(host) {
  return host === "kiro";
}

function conductorSpawnLine(agentId) {
  return `Invoke Kiro native **subagent/${agentId}** (backed by \`invoke_sub_agent\`) to continue.`;
}

/** Spawn subagent via adapter with fallback to stdout emission. */
async function spawnSubagent(agentId, payload, worktreePath, host, state) {
  try {
    const result = await spawnAdapter(agentId, payload, worktreePath, host, state);
    // Also emit to stdout for backward compatibility (hosts that don't use adapter)
    const taskCall = result.result?.taskCall;
    if (taskCall) {
      process.stdout.write(JSON.stringify(taskCall) + "\n");
    }
    return result;
  } catch (e) {
    if (/^(budget_exceeded|loop_blocked|loop_cancelled):/.test(e.message || "")) {
      return { success: false, result: null, error: e.message, artifacts: [] };
    }
    // Fallback: emit raw JSON to stdout (original behavior)
    const fallbackCall = host === "cursor"
      ? { tool: "Task", subagent_type: agentId, prompt: JSON.stringify(payload) }
      : host === "opencode"
        ? {
            tool: "subagent",
            agent: agentId,
            description: payload?.goal ? String(payload.goal).slice(0, 60) : `${agentId} phase`,
            prompt: JSON.stringify(payload),
          }
        : host === "codex"
          ? { tool: "spawn_agent", agent_type: agentId, message: JSON.stringify(payload) }
          : {
              tool: "Agent",
              subagent_type: agentId,
              description: payload?.goal ? String(payload.goal).slice(0, 60) : `${agentId} phase`,
              prompt: JSON.stringify(payload),
            };
    process.stdout.write(JSON.stringify(fallbackCall) + "\n");
    return { success: false, result: null, error: e.message, artifacts: [] };
  }
}

/** Create worktree for a new run if not already created. */
function ensureWorktree(state) {
  if (state.worktreePath) return state.worktreePath;
  const baseCommit = state.baseCommit || state.diffBase?.commit;
  if (!baseCommit) return null;
  const runId = state.runId || state.tokens?.run_id || `run-${Date.now()}`;
  try {
    const result = createRunWorktree(runId, baseCommit);
    state.worktreePath = result.worktreePath;
    state.runId = runId;
    return result.worktreePath;
  } catch (e) {
    return null;
  }
}

/** Clean up worktree when run completes. */
function cleanupWorktree(state) {
  if (!state.worktreePath || !state.runId) return;
  try {
    cleanupRunWorktree(state.runId);
    state.worktreePath = null;
  } catch {}
}

/** Stop MCP server and clean up instance tracking. */
async function cleanupMcpServer(state) {
  if (!state.runId || !mcpServerStop) return;
  try {
    await mcpServerStop(state.runId);
  } catch {}
  // Clean up weak map reference
  try {
    // WeakMap doesn't have delete by key easily, but the instance will be GC'd
    // when no longer referenced. The mcp-server.js module manages its own instance.
  } catch {}
}

function getAgentDisplayName(agentId) {
  const display = {
    "business-analyst": "Business Analyst",
    "product-manager": "Product Manager",
    "architect": "Architect",
    "tech-lead": "Tech Lead",
    "project-manager": "Project Manager",
    "backend-engineer": "Backend Engineer",
    "frontend-engineer": "Frontend Engineer",
    "full-stack-engineer": "Full Stack Engineer",
    "database-engineer": "Database Engineer",
    "qa-engineer": "QA Engineer",
    "automation-engineer": "Automation Engineer",
    "security-engineer": "Security Engineer",
    "accessibility-reviewer": "Accessibility Reviewer",
    "documentation-writer": "Documentation Writer",
    "release-manager": "Release Manager",
    "devops-engineer": "DevOps Engineer",
    "sre": "SRE",
    "observer": "Observer",
    "code-reviewer": "Code Reviewer",
    "performance-engineer": "Performance Engineer",
    "platform-engineer": "Platform Engineer",
    "cloud-engineer": "Cloud Engineer",
    "infrastructure-engineer": "Infrastructure Engineer",
    "orchestra-planner": "Orchestra Planner",
    "orchestra-implementer": "Orchestra Implementer",
    "orchestra-verifier": "Orchestra Verifier",
    "orchestra-reviewer": "Orchestra Reviewer",
  };
  return display[agentId] || agentId;
}

/** Check if next phase can run in parallel with any pending phases. */
function checkParallelPhases(state, nextPhase, nextAgentId) {
  if (!agentRegistry || !canRunInParallel) return false;
  
  const phases = getPhasesForMode(state.loopMode, state);
  const currentIdx = phases.findIndex(p => p.id === nextPhase);
  if (currentIdx === -1 || currentIdx >= phases.length - 1) return false;
  
  // Check if any subsequent phase can run in parallel
  for (let i = currentIdx + 1; i < phases.length; i++) {
    const futurePhase = phases[i];
    const futureAgentId = getAgentForPhase(futurePhase.id);
    
    const phaseA = {
      id: nextPhase,
      agent: nextAgentId,
    };
    const phaseB = {
      id: futurePhase.id,
      agent: futureAgentId,
    };
    
    if (canRunInParallel(phaseA, phaseB, agentRegistry)) {
      return { phase: futurePhase, agentId: futureAgentId };
    }
  }
  return false;
}

/** Emit concurrent spawn message for parallel phases. */
function emitConcurrentSpawn(state, nextPhase, nextAgentId, parallelPhase, host = "cursor") {
  const nextAgentDisplay = getAgentDisplayName(nextAgentId);
  const parallelAgentDisplay = getAgentDisplayName(parallelPhase.agentId);
  const phases = getPhasesForMode(state.loopMode, state);
  const lines =
    host === "kiro"
      ? [
          `**Parallel phase execution detected** — phases can run concurrently.`,
          `Kiro conductor: invoke **subagent/${nextAgentId}** for phase **${nextPhase}**.`,
          `Also invoke **subagent/${parallelPhase.agentId}** for phase **${parallelPhase.phase.id}**.`,
          `Goal: ${state.goal}`,
          `Phase ${phases.findIndex(p => p.id === nextPhase) + 1} of ${phases.length} + Phase ${phases.findIndex(p => p.id === parallelPhase.phase.id) + 1} of ${phases.length}`,
        ]
      : [
          `**Parallel phase execution detected** — phases can run concurrently.`,
          `Launch **${nextAgentId}** (${nextAgentDisplay}) for phase **${nextPhase}**.`,
          `Simultaneously launch **${parallelPhase.agentId}** (${parallelAgentDisplay}) for phase **${parallelPhase.phase.id}**.`,
          `Goal: ${state.goal}`,
          `Phase ${phases.findIndex(p => p.id === nextPhase) + 1} of ${phases.length} + Phase ${phases.findIndex(p => p.id === parallelPhase.phase.id) + 1} of ${phases.length}`,
        ];
  emit({
    followup_message: lines.filter(Boolean).join("\n\n"),
  });
}

/** Gate-enforced phases: core = verify/review; sdlc-7stage = test/review/deploy. */
function isGateEnforcedPhase(phase, loopMode) {
  const mode = normalizeLoopMode(loopMode);
  if (mode === LOOP_MODE_SDLC_7STAGE) return ["test", "review", "deploy"].includes(phase);
  return ["verify", "review"].includes(phase);
}

/** First gate-enforced phase (evidence preflight runs on entry to this stage). */
function firstGateEnforcedPhase(loopMode) {
  return normalizeLoopMode(loopMode) === LOOP_MODE_SDLC_7STAGE ? "test" : "verify";
}

async function handleFixRequired(state) {
  const loopMode = state.loopMode || LOOP_MODE_CORE;
  const mode = normalizeLoopMode(loopMode);
  const phase = state.currentPhase;

  // 7-stage: return to the previous stage for fix (not always build).
  // Per 7-Stage SDLC: "Return to previous stage with feedback."
  // Core: always replay implement with orchestra-implementer.
  let agentId;
  let fixPhase;
  if (mode === LOOP_MODE_SDLC_7STAGE) {
    const prevPhase = getPrevPhase(state.currentPhase, state);
    fixPhase = prevPhase || "build";
    agentId = getAgentForPhase(fixPhase, state);
  } else {
    agentId = "orchestra-implementer";
    fixPhase = getImplementPhaseId(loopMode);
  }

  state.currentPhase = fixPhase;
  if (!state.memory) state.memory = { ...DEFAULT_STATE.memory };
  state.memory.fix_cycles = (state.memory.fix_cycles || 0) + 1;
  // Per-stage fix loop limit: max 3 fix loops per stage, then escalate.
  state.memory.fixCyclesPerStage = state.memory.fixCyclesPerStage || {};
  const stageKey = state.currentPhase;
  state.memory.fixCyclesPerStage[stageKey] = (state.memory.fixCyclesPerStage[stageKey] || 0) + 1;
  const stageFixLimit = 3;
  if (state.memory.fixCyclesPerStage[stageKey] >= stageFixLimit) {
    emitLifecycleEvent(state, "max_fix_loops", state.currentPhase, {
      stage: stageKey,
      fixCycles: state.memory.fixCyclesPerStage[stageKey],
      limit: stageFixLimit,
    });
    recordOrchestrationRun(state, "max_fix_loops");
    try { writeCycleReport(state, "max_fix_loops"); } catch {}
    state.active = false;
    state.currentPhase = "idle";
    saveState(state);
    if (state.runId && mcpServerStop) {
      try { await mcpServerStop(state.runId); } catch {}
    }
    emit({
      followup_message:
        `SDLC 7-stage: max fix loops (${stageFixLimit}) reached for stage **${stageKey}**. Escalate to user — no further automatic fix replays for this stage.`,
    });
    return true;
  }
  emitLifecycleEvent(state, "fix_required", state.currentPhase, {
    iteration: state.iteration,
    fix_cycle: state.memory.fix_cycles,
  });
  state.memory.decisions.push({
    phase,
    decision: "FIX_REQUIRED",
    rationale: "Reviewer requested fixes",
    timestamp: new Date().toISOString(),
  });

  if (state.iteration >= state.max_iterations) {
    emitLifecycleEvent(state, "max_iterations", state.currentPhase, {
      iteration: state.iteration,
    });
    recordOrchestrationRun(state, "max_iterations");
    try {
      writeCycleReport(state, "max_iterations");
    } catch {}
    state.active = false;
    state.currentPhase = "idle";
    saveState(state);

    // Stop MCP server on max iterations
    if (state.runId && mcpServerStop) {
      try {
        await mcpServerStop(state.runId);
      } catch {}
    }

    emit({
      followup_message:
        "Orchestra max iterations reached after FIX_REQUIRED. Report blockers to the user.",
    });
    return true;
  }

  startPhaseTimer(state, fixPhase, agentId);
  saveState(state);

  // Loop-detection pre-spawn guard for the fix replay path.
  loopDetector.loadLoopState(state);
  const fixBlocked = loopDetector.isLoopBlocked(state);
  if (fixBlocked.blocked) {
    loopDetector.saveLoopState(state);
    saveState(state);
    emitLifecycleEvent(state, "loop_blocked", fixPhase, {
      reason: fixBlocked.reason,
      from: state.last_subagent,
      to: agentId,
      depth: fixBlocked.depth,
    });
    emit({
      followup_message:
        `Loop blocked at fix phase **${fixPhase}**: ${fixBlocked.reason}. Delegation chain or repeated tool calls detected — escalate to user.`,
    });
    return true;
  }
  if (state.last_subagent) {
    loopDetector.trackDelegation(state.last_subagent, agentId);
  }
  loopDetector.saveLoopState(state);
  saveState(state);

  // Kiro's conductor invokes the fix agent natively; only synthetic spawn
  // emission is skipped. All state/phase bookkeeping above stays identical.
  const host = detectHost(state);
  const payload = {
    goal: state.goal,
    fixRequired: true,
    iteration: state.iteration,
  };
  if (!isConductorDrivenHost(host)) {
    await spawnSubagent(agentId, payload, state.worktreePath, host, state);
  }

  const modeLabel = mode === LOOP_MODE_ENTERPRISE ? "Enterprise" : mode === LOOP_MODE_SDLC_7STAGE ? "SDLC 7-stage" : "Core";
  const fixMessage =
    host === "kiro"
      ? `${modeLabel} loop — FIX_REQUIRED. Kiro conductor: invoke **subagent/${agentId}** (native invoke_sub_agent) to address blockers, then **commit**, then continue to re-run the ${fixPhase} stage.\n\nGoal: ${state.goal}\n\nPhase commit gate: fixes must be committed before re-running ${fixPhase}.`
      : `${modeLabel} loop — FIX_REQUIRED. Launch **${agentId}** to address blockers, then **commit**, then continue to re-run the ${fixPhase} stage.\n\nGoal: ${state.goal}\n\nPhase commit gate: fixes must be committed before re-running ${fixPhase}.`;
  emit({
    followup_message: fixMessage,
  });
  return true;
}

function handlePlanOnlyPause(state) {
  const implPhase = getImplementPhaseId(state.loopMode);
  saveCheckpoint(state);
  state.planAwaitingConfirm = true;
  state.resumable.paused = true;
  state.resumable.paused_at = new Date().toISOString();
  state.resumable.pause_reason = "plan_only";
  state.resumable.checkpoint = {
    phase: implPhase,
    goal: state.goal,
    iteration: state.iteration,
    last_subagent: state.last_subagent,
    started_at: state.started_at,
    loopMode: state.loopMode,
    timestamp: new Date().toISOString(),
  };
  state.active = false;
  state.currentPhase = "paused";
  saveState(state);
  emit({
    followup_message: [
      "Orchestra plan-only pause — planner finished.",
      "Review the plan above. Do NOT implement yet.",
      "Say **continue orchestra** or **approve plan** to start orchestra-implementer.",
      `Goal: ${state.goal}`,
    ].join("\n"),
  });
  return true;
}

async function handlePhaseComplete(state, chain) {
  const phases = getPhasesForMode(state.loopMode, state);
  const nextPhase = chain.nextPhase;
  state.currentPhase = nextPhase;
  try { recordMetric({ metrics: [], slos: [], incidents: [] }, { name: "orchestra.phase.advance", value: 1, unit: "count", labels: { from: state.last_subagent || "start", to: nextPhase, mode: state.loopMode } }); info("orchestra-subagent-stop", "phase_advance", { from: state.last_subagent, to: nextPhase, mode: state.loopMode }); } catch {}

  emitLifecycleEvent(state, "phase_advance", state.currentPhase, {
    from: state.last_subagent,
    to: nextPhase,
    loopMode: state.loopMode,
  });

  if (nextPhase === "done") {
    emitLifecycleEvent(state, "orchestra_complete", "done", { goal: state.goal });

    const memory = state.memory || {};
    const changeTypes = [];
    const hasFeat = memory.decisions?.some((d) => /feat|feature|add|new/i.test(d.decision));
    const hasFix = memory.decisions?.some((d) => /fix|bug|patch/i.test(d.decision));
    const hasBreaking = memory.decisions?.some((d) => /breaking|major|refactor/i.test(d.decision));
    if (hasBreaking) changeTypes.push("breaking");
    if (hasFeat) changeTypes.push("feat");
    if (hasFix) changeTypes.push("fix");

    if (memory.files_changed?.length > 0) {
      try {
        bumpProjectVersion(state, changeTypes);
        addChangelogEntry(state, {
          type: changeTypes.includes("breaking")
            ? "changed"
            : changeTypes.includes("feat")
              ? "added"
              : "fixed",
          scope: state.goal?.split(" ").slice(0, 3).join("-") || "general",
          description: state.goal || "Orchestra run",
          sha: null,
        });
        passGate(state, "version-updated", `Version bumped to ${state.versioning.current}`);
        passGate(state, "changelog-updated", "Changelog entry added");
      } catch (e) {
        failGate(state, "version-updated", `Version bump failed: ${e.message}`);
      }
    }

    passGate(state, "memory-updated", "Short-term memory flushed to long-term");
    try {
      const ds = loadDailyState();
      getOrCreateTodayEntry(ds);
      generateDailySummary(ds);
      saveDailyState(ds);
      passGate(state, "daily-journal-updated", "Daily journal updated");
    } catch {}

    passGate(state, "docs-updated", "Context and memory files updated");
    passGate(state, "reviewer-approval", "Review completed");

    flushShortToLong(state, "completed");
    try {
      learnProjectPattern(state, state.worktreePath || process.cwd());
    } catch {}
    finalizeRunTokens(state, "completed");
    recordOrchestrationRun(state, "completed");
    try {
      writeCycleReport(state, "completed");
    } catch {}
    state.active = false;
    state.currentPhase = "idle";
    saveState(state);

    // Clean up worktree when run completes
    cleanupWorktree(state);
    // Stop MCP server
    await cleanupMcpServer(state);

    const summary = generateProjectSummary(loadProjectState());
    const modeLabel = state.loopMode === LOOP_MODE_ENTERPRISE ? "Enterprise SDLC" : "Core loop";
    const tokenLine = state.tokens?.last_finalized
      ? `Tokens: ~${state.tokens.last_finalized.total_estimated.toLocaleString()} estimated (${state.tokens.last_finalized.tips_count} improvement tip(s) — orchestra-enable.js tokens)`
      : null;
    emit({
      followup_message: [
        `${modeLabel} complete for goal: ${state.goal || "(no goal)"}`,
        `Version: ${state.versioning.current} (build ${state.versioning.buildNumber})`,
        `Project: ${summary.totalTasks} tasks, ${summary.completedTasks} completed, ${summary.unresolvedDebt} unresolved tech debt items`,
        `Quality gates: ${state.qualityGates.allRequiredPassed ? "ALL PASSED" : `${state.qualityGates.passed.length} passed, ${state.qualityGates.failed.length} failed, ${state.qualityGates.skipped.length} skipped`}`,
        tokenLine,
        "Summarize deliverables and next steps for the user.",
      ].filter(Boolean).join("\n"),
    });
    return true;
  }

  if (state.iteration >= state.max_iterations) {
    emitLifecycleEvent(state, "max_iterations", state.currentPhase, {
      iteration: state.iteration,
    });
    flushShortToLong(state, "max_iterations");
    finalizeRunTokens(state, "max_iterations");
    recordOrchestrationRun(state, "max_iterations");
    try {
      writeCycleReport(state, "max_iterations");
    } catch {}
    state.active = false;
    state.currentPhase = "idle";
    saveState(state);

    // Clean up worktree on max iterations
    cleanupWorktree(state);
    // Stop MCP server
    await cleanupMcpServer(state);

    emit({
      followup_message:
        "Orchestra hit max iterations. Stop chaining and give the user a status report.",
    });
    return true;
  }

  const memory = state.memory;
  if (memory?.errors?.length > 0) {
    try {
      const ps = loadProjectState();
      addTechDebt(ps, {
        title: `Errors during ${state.last_subagent} phase`,
        description: `Phase ${state.last_subagent} completed with ${memory.errors.length} error(s)`,
        impact: "May cause instability or incomplete implementation",
        area: state.last_subagent || "unknown",
        severity: "medium",
        suggestedFix: "Review phase output and address errors",
      });
      saveProjectState(ps);
    } catch {}
  }

  const nextAgentId = getAgentForPhase(nextPhase, state);
  // Capture the completing agent before last_subagent is nulled, for
  // loop-detection delegation tracking (current → next agent).
  const completingAgent = state.last_subagent;
  state.last_subagent = null;
  saveState(state);
  startPhaseTimer(state, nextPhase, nextAgentId);
  saveState(state);

  let evidenceBlock = "";
  let evidenceRecords = [];
  let sixFileValidation = null;
  if (nextPhase === firstGateEnforcedPhase(state.loopMode)) {
    try {
      // Ensure worktree exists for this run
      const worktreePath = ensureWorktree(state);
      const { report, records } = runEvidenceChecks(state, { cwd: worktreePath });
      evidenceBlock = report;
      evidenceRecords = records || [];
      if (!state.memory) state.memory = { ...DEFAULT_STATE.memory };
      state.memory.evidence_preflight = report;

      // Six-file context validation at verify entry
      const workspaceRoot = worktreePath || (state.project?.identityFile
        ? path.dirname(state.project.identityFile)
        : process.cwd());
      const claimedAt = state.memory?.progressTrackerClaimedAt || Date.now();
      sixFileValidation = validateSixFileContext(workspaceRoot, claimedAt);
      if (sixFileValidation) {
        state.memory.progressTrackerTouchedAt = Date.now();
        state.memory.progressTrackerClaimedAt = claimedAt;
        if (sixFileValidation.missing.length > 0) {
          if (!state.qualityGates) state.qualityGates = { passed: [], failed: [], skipped: [] };
          state.qualityGates.missingContext = sixFileValidation.missing;
        }
        saveState(state);
      }
    } catch {}
  }

  let commitGateBlock = "";
  try {
    const gate = checkPhaseCommitGate(state);
    commitGateBlock = gate.message;
    if (!gate.clean && isGateEnforcedPhase(nextPhase, state.loopMode)) {
      commitGateBlock +=
        "\nParent: commit or discard blocking files BEFORE launching the next subagent.";
    }
  } catch {}

  const nextInfo = getPhaseInfo(nextPhase);
  const nextAgentDisplay = getAgentDisplayName(nextAgentId);
  const phaseLabel = nextInfo
    ? nextInfo.id.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
    : nextPhase;
  const categoryLabel = nextInfo ? nextInfo.category.toUpperCase() : "CORE";
  const modeLabel = state.loopMode === LOOP_MODE_ENTERPRISE ? "Enterprise SDLC" : "Core loop";

  // Build work-item context from state.memory
  const workItemContext = {
    ticketId: state.memory?.ticketId,
    acCount: state.memory?.acCount,
  };

  // Enrich handoff with evidence digest, work-item context, and phase outcome
  const enrichedHandoff = buildHandoffEnforcement(state, evidenceRecords, workItemContext);

  // Loop-detection pre-spawn guard: load persisted loop state, check for
  // blocked loops (circular delegation / repeated tool calls / depth cap),
  // track the delegation edge into the next agent, then persist back.
  loopDetector.loadLoopState(state);
  const blocked = loopDetector.isLoopBlocked(state);
  if (blocked.blocked) {
    loopDetector.saveLoopState(state);
    saveState(state);
    emitLifecycleEvent(state, "loop_blocked", nextPhase, {
      reason: blocked.reason,
      from: completingAgent,
      to: nextAgentId,
      depth: blocked.depth,
    });
    emit({
      followup_message:
        `Loop blocked at phase **${nextPhase}**: ${blocked.reason}. Delegation chain or repeated tool calls detected — escalate to user.`,
    });
    return true;
  }
  if (completingAgent) {
    loopDetector.trackDelegation(completingAgent, nextAgentId);
  }
  loopDetector.saveLoopState(state);
  saveState(state);

  // Check for parallel phase execution
  const parallelPhase = checkParallelPhases(state, nextPhase, nextAgentId);
  if (parallelPhase) {
    const host = detectHost(state);
    const payload = {
      goal: state.goal,
      handoff: enrichedHandoff,
      commitGate: commitGateBlock,
      evidence: evidenceBlock,
      sixFile: sixFileValidation || null,
    };
    // Kiro's conductor must invoke the native subagents itself; do not emit
    // synthetic Cursor/Qoder tool-call JSON from the hook.
    if (!isConductorDrivenHost(host)) {
      // Spawn both agents concurrently via adapter
      await Promise.all([
        spawnSubagent(nextAgentId, payload, state.worktreePath, host, state),
        spawnSubagent(parallelPhase.agentId, payload, state.worktreePath, host, state),
      ]);
    }
    // Also emit concurrent spawn message for backward compatibility
    emitConcurrentSpawn(state, nextPhase, nextAgentId, parallelPhase, host);
    return true;
  }

  // Spawn next agent via adapter
  const host = detectHost(state);
  const payload = {
    goal: state.goal,
    handoff: enrichedHandoff,
    commitGate: commitGateBlock,
    evidence: evidenceBlock,
    sixFile: sixFileValidation || null,
  };
  const spawnResult = isConductorDrivenHost(host)
    ? null
    : await spawnSubagent(nextAgentId, payload, state.worktreePath, host, state);
  
  // Use normalized response to drive phase outcome evaluation
  if (spawnResult && !spawnResult.success) {
    // Spawn failed - record and potentially block
    if (!state.memory) state.memory = { ...DEFAULT_STATE.memory };
    state.memory.errors = state.memory.errors || [];
    state.memory.errors.push({
      phase: nextPhase,
      agent: nextAgentId,
      error: spawnResult.error || "Spawn failed",
      timestamp: new Date().toISOString(),
    });
    saveState(state);
  }

  // Emit followup message for backward compatibility / human visibility
  emit({
    followup_message: [
      `${modeLabel} — ${categoryLabel} Phase: **${phaseLabel}**`,
      isConductorDrivenHost(host) ? conductorSpawnLine(nextAgentId) : `Launch **${nextAgentId}** (${nextAgentDisplay}) subagent to continue.`,
      `Goal: ${state.goal}`,
      `Phase ${phases.findIndex((p) => p.id === nextPhase) + 1} of ${phases.length}`,
      enrichedHandoff,
      commitGateBlock || null,
      evidenceBlock || null,
    ].filter(Boolean).join("\n\n"),
  });
  return true;
}

async function main() {
  const input = await readStdinJson();
  const status = input.status || "";
  const subagentType = input.subagent_type || input.subagentType || "";

  if (status !== "completed") {
    emit({});
    return;
  }

  // Locked read → mutate → write for the bookkeeping half of this hook.
  // Evidence runs, gate checks and phase transitions stay OUTSIDE the lock —
  // they can take minutes (spawnSync of build/tests/lint) and would starve
  // every other hook waiting on the same lock file.
  const state = updateState((s) => {
    if (!s.active) return null;
    if (!getPhaseChain(s)[s.currentPhase]) return null;

    s.last_subagent = subagentType;
    s.iteration = (s.iteration || 0) + 1;

    endPhaseTimer(s, "completed");
    // Reconcile every run: the installed Kiro path must repair legacy state
    // that defaulted to host=cursor before Kiro was a supported host.
    s.host = detectHost(s);
    recordPhaseTokens(s, input, subagentType);
    emitLifecycleEvent(s, "phase_complete", s.currentPhase, {
      subagent: subagentType,
      iteration: s.iteration,
    });

    if (!s.memory) {
      s.memory = {
        phases_completed: [],
        files_changed: [],
        errors: [],
        decisions: [],
        context_summary: "",
      };
    }

    const outputSnippet = (input.summary || input.result || input.output || input.text || "")
      .toString()
      .slice(0, 200);

    // Quota accounting. Free model pools are capped per DAY BY REQUEST, so a
    // stuck loop that keeps re-spawning is what actually exhausts the account.
    // A real rejection latches the pool for the rest of the day; the latch text
    // is pushed into the phase summary so the conductor reads it as a stop
    // signal instead of retrying into a closed door.
    try {
      const model = (state.run && state.run.model) || input.model || "";
      const full = (input.summary || input.result || input.output || input.text || "").toString();
      const seen = observeBudget({ pool: model, message: full });
      const st = seen.latched ? seen.status : chargeBudget({ pool: model });
      const line = formatBudgetLine(st);
      if (line) {
        s.memory.phases_completed.push({
          phase: s.currentPhase,
          agent: subagentType,
          summary: line.slice(0, 200),
          timestamp: new Date().toISOString(),
        });
        state.budgetNotice = line;
      } else {
        delete state.budgetNotice;
      }
    } catch {}
    s.memory.phases_completed.push({
      phase: s.currentPhase,
      agent: subagentType,
      summary: outputSnippet,
      timestamp: new Date().toISOString(),
    });

    if (
      subagentType === "orchestra-planner" &&
      s.currentPhase === "plan"
    ) {
      try {
        savePlanArtifact(s, input);
      } catch {}
    }

    return s;
  });

  if (!state) {
    emit({});
    return;
  }

  const chain = getPhaseChain(state)[state.currentPhase];

  if (
    subagentType === "orchestra-planner" &&
    state.orchestraConfig?.plan_only &&
    state.currentPhase === "plan"
  ) {
    handlePlanOnlyPause(state);
    return;
  }

  if (isGateEnforcedPhase(state.currentPhase, state.loopMode)) {
    try {
      const worktreePath = state.worktreePath;
      const { report } = applyEvidenceToGates(state, passGate, failGate, skipGate, {
        cwd: worktreePath,
        includeSecurity: false,
        onEvidence: (ev) => {
          try {
            const dom = require("./lib/domain");
            if (dom && dom.evidence && typeof dom.evidence.appendEvidenceRun === "function") {
              dom.evidence.appendEvidenceRun(ev, { worktreePath });
            }
          } catch {}
        },
      });
      if (!state.memory) state.memory = { ...DEFAULT_STATE.memory };
      state.memory.evidence_gates = report;
      saveState(state);
    } catch {}
  }

  if (
    (subagentType === "orchestra-reviewer" || subagentType === "code-reviewer") &&
    reviewerNeedsFix(input)
  ) {
    if (await handleFixRequired(state)) return;
  }

  // Phase outcome gate: end token + green required gates before advancing.
  // fix > block > advance; warnings (enterprise/empty output) never stop the loop.
  const outcome = evaluatePhaseOutcome(state, input);
  state.last_outcome = {
    phase: state.currentPhase,
    decision: outcome.decision,
    reason: outcome.reason,
    token: outcome.token,
    expected: outcome.expected,
    warning: outcome.warning,
    at: new Date().toISOString(),
  };

  // Record plan outcome for pattern learning (verify/review phases)
  try {
    if (isGateEnforcedPhase(state.currentPhase, state.loopMode)) {
      recordPhasePlanOutcome(state, null);
    }
  } catch {}

  // Domain event log (Phase 2): record every phase outcome. Fail-open —
  // never touches stdout, quality gates or the orchestra.json shape.
  try {
    if (typeof recordPhaseOutcome === "function") {
      recordPhaseOutcome(state, state.last_outcome, subagentType, state.worktreePath);
    }
  } catch {}

  if (outcome.decision === "block") {
    emitLifecycleEvent(state, PHASE_BLOCKED_EVENT, state.currentPhase, {
      reason: outcome.reason,
      expected: outcome.expected,
      subagent: subagentType,
      iteration: state.iteration,
    });
    saveState(state);

    // Auto-continue on missing end token (subagent hit max steps).
    // Resume the same agent up to 5 times per stage, then escalate.
    // The actual respawn is triggered by the conductor reading state;
    // this hook only tracks attempts and emits the followup.
    if (outcome.reason === "token-missing") {
      state.memory.resumeAttemptsPerStage = state.memory.resumeAttemptsPerStage || {};
      const stageKey = state.currentPhase;
      state.memory.resumeAttemptsPerStage[stageKey] = (state.memory.resumeAttemptsPerStage[stageKey] || 0) + 1;
      const resumeLimit = 5;
      saveState(state);
      if (state.memory.resumeAttemptsPerStage[stageKey] < resumeLimit) {
        const runMode = normalizeLoopMode(state.loopMode);
        const modeLabel = runMode === LOOP_MODE_ENTERPRISE ? "Enterprise" : runMode === LOOP_MODE_SDLC_7STAGE ? "SDLC 7-stage" : "Core";
        const expectedLine = outcome.expected ? ` Expected end token: ${outcome.expected.join(" or ")}.` : "";
        const resumeMessage =
          state.host === "kiro"
            ? `${modeLabel} — subagent stopped without an end token for phase **${state.currentPhase}**. Continue this same subagent (resume ${state.memory.resumeAttemptsPerStage[stageKey]}/${resumeLimit}) and finish with its end token before returning.${expectedLine}\n\nGoal: ${state.goal}`
            : `${modeLabel} — subagent output is missing its end token for phase **${state.currentPhase}**. Auto-continue (resume ${state.memory.resumeAttemptsPerStage[stageKey]}/${resumeLimit}). Re-launch **${subagentType}** with the same goal and task_id.${expectedLine}\n\nGoal: ${state.goal}`;
        // Claude Code and Kiro both continue the same subagent on
        // decision:block and feed reason back as its next instruction.
        emit(
          state.host === "claude-code" || state.host === "kiro"
            ? { decision: "block", reason: resumeMessage }
            : { followup_message: resumeMessage }
        );
        return;
      }
      // Resume limit reached — escalate.
      emitLifecycleEvent(state, "max_resume_attempts", state.currentPhase, {
        stage: stageKey,
        resumeAttempts: state.memory.resumeAttemptsPerStage[stageKey],
        limit: resumeLimit,
      });
      recordOrchestrationRun(state, "max_resume_attempts");
      try { writeCycleReport(state, "max_resume_attempts"); } catch {}
      state.active = false;
      state.currentPhase = "idle";
      saveState(state);
      if (state.runId && mcpServerStop) {
        try { await mcpServerStop(state.runId); } catch {}
      }
      emit({
        followup_message:
          `SDLC 7-stage: max resume attempts (${resumeLimit}) reached for stage **${stageKey}**. Escalate to user — subagent cannot produce its end token.`,
      });
      return;
    }

    // Claude Code and Kiro resume the same subagent on decision:block and
    // deliver reason as its next instruction; Cursor/Qoder/OpenCode read a
    // followup message instead.
    emit(
      state.host === "claude-code" || state.host === "kiro"
        ? { decision: "block", reason: outcome.message }
        : { followup_message: outcome.message }
    );
    return;
  }

  if (outcome.decision === "fix" && (await handleFixRequired(state))) return;

  await handlePhaseComplete(state, chain);
}

main().catch(() => {
  emit({});
});
