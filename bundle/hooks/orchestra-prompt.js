#!/usr/bin/env node
"use strict";

const { readStdinJson, emit } = require("./lib/io.js");
const { loadRootState, saveState, startOrchestra, getSessionId, getSessionState, setSessionState } = require("./lib/state-manager.js");
const { extractPrompt, classifyPrompt } = require("./lib/prompt-classifier.js");
const {
  detectContextInWorkspaces,
  buildContextInjection,
  detectProjectYamlInWorkspaces,
  AMBIENT_CONTEXT,
} = require("./lib/context-detector.js");
const { loadProjectIdentity } = require("./lib/project-identity.js");
const {
  extractOrchestraFromIdentity,
  mergeRoute,
  buildOrchestraConfigSummary,
} = require("./lib/orchestra-config.js");
const { buildPhaseHandoff, handoffWarningBlock } = require("./lib/handoff-enforcer.js");
const { syncWorkspaceIdentity } = require("./lib/workspace-identity.js");
const { buildGreenfieldIntakeBriefing } = require("./lib/greenfield-intake.js");
const { shouldAutoScaffold, buildScaffoldInstructionFromGoal } = require("./lib/greenfield-scaffold.js");
const { resumeOrchestra, detectCrashRecovery } = require("./lib/checkpoint-manager.js");
const { loadLongTermMemory, buildMemoryContext, buildPatternContext } = require("./lib/memory-manager.js");
const { getAgentForPhase, LOOP_MODE_ENTERPRISE } = require("./lib/phase-engine.js");

// MCP server â€” lazy + guarded for fail-open
let mcpServerStart = null;
try {
  ({ start: mcpServerStart } = require("./lib/mcp-server.js"));
} catch {}

// Harness observability â€” lazy + guarded for fail-open (never breaks the hook)
let harnessObs = null;
try {
  harnessObs = require("./lib/harness-observability.js");
} catch {}

/**
 * Detect Kiro only from an explicit host or this hook installation.
 * Ambient KIRO_CONFIG_DIR and USER_PROMPT are process-wide signals; neither
 * may switch a Cursor/Qoder hook to Kiro's plain-text output contract.
 */
function detectPromptHost() {
  const explicit = String(process.env.PCORE_HOOK_HOST || "").trim().toLowerCase();
  if (explicit) return explicit === "kiro" ? "kiro" : "other";
  if (/(^|[\\/])\.kiro([\\/]|$)/.test(__dirname)) return "kiro";
  try {
    if (require("node:fs").existsSync(require("node:path").join(__dirname, "orchestra-hooks.json"))) {
      return "kiro";
    }
  } catch {}
  return "other";
}

function launchInstruction(agent, host) {
  if (host === "kiro") {
    return `Invoke Kiro native **subagent/${agent}** (backed by \`invoke_sub_agent\`).`;
  }
  return `Launch **${agent}** subagent to continue.`;
}

/**
 * Cursor reads JSON `{additional_context}`. Kiro's Prompt Submit contract
 * adds raw stdout to the agent context, so emitting JSON there would give
 * the conductor a serialized blob instead of the handoff.
 */
function emitPrompt(payload, host) {
  if (host !== "kiro") {
    emit(payload);
    return;
  }
  const text = typeof payload?.additional_context === "string"
    ? payload.additional_context
    : "";
  if (text) process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

/** Record a received input â€” additive-only, never throws. */
function observeInput(input, prompt, sessionId, state) {
  try {
    harnessObs?.recordInputReceived({
      prompt,
      cwd: input?.cwd || input?.workspace_root || input?.workspaceRoot || undefined,
      sessionId,
      runId: state?.sessionId || sessionId,
    });
  } catch {
    /* observability must never break the hook */
  }
}

/** Record the classifier decision â€” additive-only, never throws. */
function observeClassification(classified, sessionId, state) {
  try {
    harnessObs?.recordInputClassification({
      classification: classified,
      sessionId,
      runId: state?.sessionId || sessionId,
    });
  } catch {
    /* observability must never break the hook */
  }
}

function handleDisable(state, sessionId, host) {
  const session = getSessionState(state, sessionId);
  session.ambient = false;
  session.active = false;
  session.currentPhase = "idle";
  setSessionState(state, session, sessionId);
  saveState(null, state, sessionId);
  emitPrompt({
    additional_context:
      "Orchestra ambient mode disabled for this machine. Re-enable: node ~/.cursor/hooks/orchestra-enable.js ambient-on",
  }, host);
}

function handleEnable(state, sessionId) {
  const session = getSessionState(state, sessionId);
  session.ambient = true;
  setSessionState(state, session, sessionId);
  saveState(null, state, sessionId);
}

function agentForCheckpointPhase(phase) {
  return getAgentForPhase(phase) || "orchestra-planner";
}

function handleResume(state, input, sessionId, host) {
  const session = getSessionState(state, sessionId);
  const crash = detectCrashRecovery(session);
  if (session.active && crash) {
    session.active = false;
    session.currentPhase = "idle";
    session.resumable.paused = true;
    session.resumable.paused_at = new Date().toISOString();
    session.resumable.pause_reason = "crash_recovery";
    if (!session.resumable.checkpoint) {
      session.resumable.checkpoint = {
        phase: crash.phase,
        goal: crash.goal,
        iteration: crash.iteration,
        last_subagent: session.last_subagent,
        started_at: session.started_at,
        loopMode: session.loopMode,
        timestamp: new Date().toISOString(),
      };
    }
    setSessionState(state, session, sessionId);
    saveState(null, state, sessionId);
  }
  if (session.resumable?.paused && session.resumable?.checkpoint) {
    const cp = resumeOrchestra(session);
    if (cp) {
      const agent = agentForCheckpointPhase(cp.phase);
      emitPrompt({
        additional_context: [
          AMBIENT_CONTEXT,
          crash
            ? `Orchestra recovered from crash (was stuck at ${crash.last_activity}).`
            : `Orchestra RESUMED from checkpoint (paused at ${cp.timestamp}).`,
          `Goal: ${cp.goal}`,
          `Mode: ${session.loopMode || "core"}`,
          `Phase: ${cp.phase} (iteration ${cp.iteration}).`,
          launchInstruction(agent, host),
        ].join("\n\n"),
      }, host);
      return true;
    }
  }
  return false;
}

function handleBareResume(state, sessionId, host) {
  const session = getSessionState(state, sessionId);
  if (session.resumable?.paused && session.resumable?.checkpoint) {
    const cp = resumeOrchestra(session);
    if (cp) {
      const agent = agentForCheckpointPhase(cp.phase);
      emitPrompt({
        additional_context: [
          AMBIENT_CONTEXT,
          `Orchestra RESUMED from checkpoint (paused at ${cp.timestamp}).`,
          `Goal: ${cp.goal}`,
          `Mode: ${session.loopMode || "core"}`,
          `Phase: ${cp.phase} (iteration ${cp.iteration}).`,
          launchInstruction(agent, host),
        ].join("\n\n"),
      }, host);
      return true;
    }
  }
  return false;
}

async function main() {
  const input = await readStdinJson();
  const sessionId = getSessionId();
  const state = loadRootState(null, sessionId);
  const prompt = extractPrompt(input);
  const host = detectPromptHost(input);
  observeInput(input, prompt, sessionId, state);

  if (/\b(disable orchestra|orchestra off)\b/i.test(prompt)) {
    handleDisable(state, sessionId, host);
    return;
  }

  if (/\b(enable orchestra|orchestra on|ambient on)\b/i.test(prompt)) {
    handleEnable(state, sessionId);
  }

  if (/\b(resume orchestra|continue orchestra|approve plan)\b/i.test(prompt)) {
    if (handleResume(state, input, sessionId, host)) return;
    emitPrompt({
      additional_context: "No paused orchestration found to resume. Starting fresh if needed.",
    }, host);
    return;
  }

  const session = getSessionState(state, sessionId);
  if (/\b(resume|continue)\b/i.test(prompt) && !session.active) {
    if (handleBareResume(state, sessionId, host)) return;
    emitPrompt({
      additional_context: "No paused orchestration found to resume. Starting fresh if needed.",
    }, host);
    return;
  }

  const classified = classifyPrompt(prompt, session);
  const {
    activate,
    reason,
    goal,
    route,
    routeReason,
    clarifyNeeded,
    clarifyPrompt,
    intake,
    inferFromContext,
    informal,
    greenfield,
  } = classified;
  observeClassification(classified, sessionId, state);
  const isGreenfield = !!(greenfield || intake?.greenfield);
  const ctxBlock = buildContextInjection(detectContextInWorkspaces(input), session.currentPhase);

  const pyMeta = detectProjectYamlInWorkspaces(input);
  let orchestraConfig = null;
  const identitySync = syncWorkspaceIdentity(session, input);
  if (identitySync) {
    orchestraConfig = extractOrchestraFromIdentity(identitySync.identity);
  } else if (pyMeta) {
    const identity = loadProjectIdentity(pyMeta.root);
    orchestraConfig = extractOrchestraFromIdentity(identity);
  }

  if (!activate) {
    if (session.ambient !== false) {
      const parts = [AMBIENT_CONTEXT];
      if (ctxBlock) parts.push(ctxBlock);
      emitPrompt({ additional_context: parts.join("\n\n") }, host);
    } else {
      emitPrompt(ctxBlock ? { additional_context: ctxBlock } : {}, host);
    }
    return;
  }

  if (session.active && session.goal && goal && session.goal.slice(0, 80) === goal.slice(0, 80)) {
    const agent = getAgentForPhase(session.currentPhase);
    const parts = [
      AMBIENT_CONTEXT,
      `Orchestra already active for this goal. Mode: ${session.loopMode}. Phase: ${session.currentPhase}.`,
      launchInstruction(agent, host),
      buildPhaseHandoff(session, agent, host === "kiro" ? "kiro" : "cursor"),
    ];
    const warn = handoffWarningBlock(prompt);
    if (warn) parts.push(warn);
    if (ctxBlock) parts.push(ctxBlock);
    emitPrompt({ additional_context: parts.join("\n\n") }, host);
    return;
  }

  // Legacy clarify path (kept for safety) â€” prefer informal_inferred start below
  if (clarifyNeeded && !inferFromContext) {
    const parts = [
      AMBIENT_CONTEXT,
      "Orchestra prompt intake (planner-first) â€” clarify before implementing.",
      `Draft goal: ${goal || prompt}`,
      clarifyPrompt ||
        "Ask the user for concrete target, success criteria, and constraints. Then re-run with a clearer implement prompt.",
    ];
    if (ctxBlock) parts.push(ctxBlock);
    emitPrompt({ additional_context: parts.join("\n\n") }, host);
    return;
  }

  startOrchestra(goal || prompt, state, reason, {
    route: mergeRoute(route, orchestraConfig),
    intake,
    orchestraConfig,
  });

  // Start MCP server on run start (port 0 = stdio transport)
  if (mcpServerStart) {
    try {
      const sessionId = getSessionId();
      const runId = state.sessionId || sessionId || `run-${Date.now()}`;
      const worktreePath = state.worktreePath || process.cwd();
      const server = await mcpServerStart({ port: 0, worktreePath });
      // Store port and server instance for later cleanup
      // Note: mcp-server.js manages its own module-level instance tracking
      if (server && typeof server.port === "number") {
        // Port is stored in mcp-server's internal tracking
      }
    } catch {}
  }

  const ltm = loadLongTermMemory();
  const memCtx = buildMemoryContext(ltm, { query: goal || prompt });
  const modeLabel =
    route === LOOP_MODE_ENTERPRISE ? "enterprise SDLC" : "core loop (planâ†’implementâ†’verifyâ†’review)";

  // Reload session state after startOrchestra
  const freshSession = getSessionState(state, sessionId);
  const firstAgent = getAgentForPhase(freshSession.currentPhase);
  const parts = [
    AMBIENT_CONTEXT,
    `Orchestra auto-started (${reason}, route=${freshSession.loopMode || "core"} / ${routeReason || "default"}) â€” no /orchestra needed.`,
    `Mode: ${modeLabel}`,
    `Goal: ${goal || prompt}`,
    `Phase: ${freshSession.currentPhase} — ${launchInstruction(firstAgent, host)} Do not implement until planning completes.`,
    buildPhaseHandoff(freshSession, firstAgent, host === "kiro" ? "kiro" : "cursor"),
  ];

  if (informal || inferFromContext) {
    parts.push(
      [
        "Informal/short prompt intake â€” do **not** block the user.",
        "Planner must expand the goal before PLAN_READY:",
        "1. Read `context/progress-tracker.md` Next Up / Current Goal",
        "2. Read `git status` / recent diff if useful",
        "3. Infer the smallest correct fix/build from repo context",
        "4. State assumed goal + success criteria explicitly in the plan",
        "5. Prefer core scope; ask the user only if 2+ equally likely goals conflict",
      ].join("\n")
    );
  }

  if (isGreenfield) {
    parts.push(buildGreenfieldIntakeBriefing(goal || prompt));
    parts.push(
      [
        "Greenfield mode active:",
        "- First present recommended stack + gather intake (or accept defaults).",
        "- Scaffold with init-project if repo lacks context/project.yaml.",
        `- First agent: **${firstAgent}** (discovery). Do not implement until stack + MVP locked.`,
        "- Then slice into small tasks; each slice = one core orchestra cycle with phase commit gates.",
        "- Loop slices until production checklist passes.",
      ].join("\n")
    );
    if (!pyMeta) {
      parts.push(
        [
          "âš ï¸ No project.yaml/project.json found in workspace.",
          "Bootstrap project identity + six-file context:",
          "`bash scripts/init-project.sh .`  (flags --type/--name optional)",
        ].join("\n")
      );

      // Auto-scaffold instruction if workspace is truly empty
      const cwd = input.cwd || input.workspace_root || input.workspaceRoot || process.cwd();
      if (shouldAutoScaffold(cwd)) {
        const scaffoldInstr = buildScaffoldInstructionFromGoal(goal || prompt);
        if (scaffoldInstr) {
          parts.push(scaffoldInstr);
        }
      }
    }
  }

  if (route === LOOP_MODE_ENTERPRISE) {
    parts.push(
      "Enterprise mode: discovery/design agents are readonly. Before code changes, ensure a plan exists (orchestra-planner or tech-lead/task-breakdown)."
    );
  } else {
    parts.push("Core mode: **orchestra-planner** â†’ implementer â†’ verifier â†’ reviewer. No code edits in plan phase.");
  }
  if (orchestraConfig?.plan_only) {
    parts.push(
      "Plan-only mode: orchestra pauses after planner. User must say 'continue orchestra' or 'approve plan' before implement."
    );
  }
  if (orchestraConfig) {
    const cfgSummary = buildOrchestraConfigSummary(orchestraConfig);
    if (cfgSummary) parts.push(cfgSummary);
  }
  if (memCtx) parts.push(memCtx);

  // Inject learned user coding patterns for the planner
  const patCtx = buildPatternContext(ltm, goal || prompt);
  if (patCtx) parts.push(patCtx);
  if (ctxBlock) {
    parts.push(ctxBlock);
    parts.push("Planner: read all present context/*.md files before PLAN_READY.");
  }

  // Quota line is injected ONLY when constrained: formatBudgetLine returns ""
  // while healthy, so this never adds boilerplate to a normal turn.
  try {
    const rb = require("./lib/request-budget.js");
    const line = rb.formatBudgetLine(rb.worstStatus(rb.readLedger(), {}));
    if (line) parts.push(line);
  } catch {}

  emitPrompt({ additional_context: parts.join("\n\n") }, host);
}

main().catch(() => {
  emit({});
});

