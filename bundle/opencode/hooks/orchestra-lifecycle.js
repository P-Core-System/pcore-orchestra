#!/usr/bin/env node
"use strict";

const { readStdinJson, emit } = require("./lib/io.js");
const { loadState, saveState } = require("./lib/state-manager.js");
const { emitLifecycleEvent } = require("./lib/lifecycle-recorder.js");
const { 
  getPhaseChain, 
  getPhasesForState,
  checkPhaseEndToken,
  checkStageExitToken,
  getPhaseStage,
  getNextStage,
  getPhaseIdsForStage,
  isSdlc7StagePhase,
  SDLC_7STAGE_STAGE_EXIT_TOKENS,
} = require("./lib/phase-engine.js");

function resolveCompletedPhase(state, subagentType) {
  const chain = getPhaseChain(state);
  const entry = Object.entries(chain).find(
    ([, v]) => v.nextPhase === state.currentPhase
  );
  if (entry && entry[1].nextPhase === state.currentPhase) return state.currentPhase;
  const phaseMap = {
    "orchestra-planner": "plan",
    "orchestra-implementer": state.loopMode === "enterprise" ? "implementation" : "implement",
    "orchestra-verifier": "verify",
    "orchestra-reviewer": "review",
    "business-analyst": "idea",
  };
  return phaseMap[subagentType || state.last_subagent] || state.currentPhase;
}

function getSdlcStageForAgent(subagentType) {
  const agentToStage = {
    "ai-trigger": "plan",
    "product-owner": "plan",
    "architect": "plan", // also used in design
    "tech-lead": "design",
    "coding-agent": "build",
    "engineer": "build",
    "qa-agent": "test",
    "auto-retry": "test",
    "review-agent": "review",
    "release-agent": "deploy",
    "release-manager": "deploy",
    "sre-agent": "operate",
    "sre-agent-2": "operate",
    "on-call-engineer": "operate",
  };
  return agentToStage[subagentType] || null;
}

async function main() {
  const input = await readStdinJson();
  const status = input.status || "";
  const subagentType = input.subagent_type || input.subagentType || "";
  const output = input.output || input.result || input.summary || input.final_text || "";

  const state = loadState();
  if (!state.active) {
    emit({});
    return;
  }

  const completedPhase = resolveCompletedPhase(state, subagentType);

  emitLifecycleEvent(state, "subagent_complete", completedPhase, {
    subagent: subagentType,
    status,
    iteration: state.iteration,
  });

  // For SDLC 7-stage mode, check phase end tokens and advance phase
  if (state.loopMode === "sdlc-7stage" && isSdlc7StagePhase(completedPhase)) {
    const endToken = checkPhaseEndToken(completedPhase, output);
    const stageExitToken = checkStageExitToken(output);
    const currentStage = getPhaseStage(state.currentPhase);
    
    if (endToken) {
      // Record the token achievement
      if (!state.memory) {
        state.memory = { phases_completed: [], files_changed: [], errors: [], decisions: [], context_summary: "", stage_tokens: {} };
      }
      if (!state.memory.stage_tokens) {
        state.memory.stage_tokens = {};
      }
      state.memory.stage_tokens[completedPhase] = {
        token: endToken,
        timestamp: new Date().toISOString(),
      };
      
      // Check if this completes a stage
      if (stageExitToken) {
        state.memory.stage_tokens[`stage_${currentStage}_exit`] = {
          token: stageExitToken,
          timestamp: new Date().toISOString(),
        };
        
        // If stage is complete, we could advance to next stage
        // but the conductor will handle the orchestration logic
      }
    }
  }

  if (status !== "completed") {
    emitLifecycleEvent(state, "subagent_error", state.currentPhase, {
      subagent: subagentType,
      status,
      error: input.error || input.error_message || null,
    });
    if (!state.memory) {
      state.memory = { phases_completed: [], files_changed: [], errors: [], decisions: [], context_summary: "" };
    }
    state.memory.errors.push({
      phase: completedPhase,
      error: `Subagent ${subagentType} exited with status: ${status}`,
      timestamp: new Date().toISOString(),
    });
  }

  if (status === "completed") {
    if (!state.memory) {
      state.memory = { phases_completed: [], files_changed: [], errors: [], decisions: [], context_summary: "" };
    }
    state.memory.phases_completed.push({
      phase: completedPhase,
      subagent: subagentType,
      timestamp: new Date().toISOString(),
    });
  }

  if (!state.heartbeat) {
    state.heartbeat = { last_beat: null, phase_started_at: null, stall_threshold_ms: 300000, interval_ms: 60000 };
  }
  state.heartbeat.last_beat = new Date().toISOString();

  saveState(state);
  emit({});
}

main().catch(() => {
  emit({});
});
