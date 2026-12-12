"use strict";

const {
  CORE_PHASES,
  CORE_PHASE_IDS,
  SDLC_PHASES,
  PHASE_IDS,
  SDLC_7STAGE_PHASES,
  SDLC_7STAGE_PHASE_IDS,
  LOOP_MODE_CORE,
  LOOP_MODE_ENTERPRISE,
  LOOP_MODE_SDLC_7STAGE,
  SDLC_7STAGE_END_TOKENS,
  SDLC_7STAGE_STAGE_EXIT_TOKENS,
} = require("./constants.js");

function buildPhaseChain(phases) {
  const chain = {};
  for (let i = 0; i < phases.length; i++) {
    const current = phases[i];
    const next = phases[i + 1] || null;
    const prev = phases[i - 1] || null;
    chain[current.id] = {
      agent: current.agent,
      category: current.category,
      readonly: current.readonly,
      stage: current.stage,
      stageOrder: current.stageOrder,
      stepOrder: current.stepOrder,
      index: i,
      nextPhase: next ? next.id : "done",
      prevPhase: prev ? prev.id : null,
      followup: next
        ? `${current.id} complete. Proceed to ${next.id} (${next.agent}).`
        : null,
    };
  }
  return chain;
}

function buildPhaseMap(phases) {
  const map = {};
  for (const p of phases) map[p.id] = p;
  return map;
}

const CORE_PHASE_CHAIN = buildPhaseChain(CORE_PHASES);
const ENTERPRISE_PHASE_CHAIN = buildPhaseChain(SDLC_PHASES);
const SDLC_7STAGE_PHASE_CHAIN = buildPhaseChain(SDLC_7STAGE_PHASES);
const CORE_PHASE_MAP = buildPhaseMap(CORE_PHASES);
const ENTERPRISE_PHASE_MAP = buildPhaseMap(SDLC_PHASES);
const SDLC_7STAGE_PHASE_MAP = buildPhaseMap(SDLC_7STAGE_PHASES);

/** Union map for lookups (core + enterprise + 7-stage). Core wins on id collision (none today). */
const PHASE_MAP = { ...ENTERPRISE_PHASE_MAP, ...CORE_PHASE_MAP, ...SDLC_7STAGE_PHASE_MAP };

/** @deprecated Prefer getPhaseChain(state) — defaults to enterprise for back-compat readers */
const PHASE_CHAIN = ENTERPRISE_PHASE_CHAIN;

const PHASE_AGENT_MAP = {};
for (const p of [...SDLC_PHASES, ...SDLC_7STAGE_PHASES, ...CORE_PHASES]) {
  PHASE_AGENT_MAP[p.id] = p.agent;
}

function normalizeLoopMode(mode) {
  if (mode === LOOP_MODE_ENTERPRISE) return LOOP_MODE_ENTERPRISE;
  if (mode === LOOP_MODE_SDLC_7STAGE) return LOOP_MODE_SDLC_7STAGE;
  return LOOP_MODE_CORE;
}

function filterPhasesByConfig(allPhases, enabledIds) {
  if (!enabledIds || enabledIds.length === 0) return allPhases;
  const set = new Set(enabledIds);
  const filtered = allPhases.filter((p) => set.has(p.id));
  return filtered.length > 0 ? filtered : allPhases;
}

function validatePhaseFilter(enabledIds, allPhases) {
  if (!enabledIds?.length) return { valid: true, unknown: [], effective: allPhases.map((p) => p.id) };
  const known = new Set(allPhases.map((p) => p.id));
  const unknown = enabledIds.filter((id) => !known.has(id));
  const effective = filterPhasesByConfig(allPhases, enabledIds).map((p) => p.id);
  return { valid: unknown.length === 0, unknown, effective };
}

/** Phases for current run — respects enterprise `orchestraConfig.phases` filter. */
function getPhasesForState(state) {
  const mode = normalizeLoopMode(state?.loopMode);
  if (mode === LOOP_MODE_ENTERPRISE)
    return filterPhasesByConfig(SDLC_PHASES, state?.orchestraConfig?.phases);
  if (mode === LOOP_MODE_SDLC_7STAGE) return SDLC_7STAGE_PHASES;
  return CORE_PHASES;
}

function getPhasesForMode(mode, state) {
  if (state && typeof state === "object") return getPhasesForState(state);
  const m = normalizeLoopMode(mode);
  if (m === LOOP_MODE_ENTERPRISE) return SDLC_PHASES;
  if (m === LOOP_MODE_SDLC_7STAGE) return SDLC_7STAGE_PHASES;
  return CORE_PHASES;
}

function getPhaseIdsForState(state) {
  return getPhasesForState(state).map((p) => p.id);
}

function getPhaseIdsForMode(mode, state) {
  if (state && typeof state === "object") return getPhaseIdsForState(state);
  const m = normalizeLoopMode(mode);
  if (m === LOOP_MODE_ENTERPRISE) return PHASE_IDS;
  if (m === LOOP_MODE_SDLC_7STAGE) return SDLC_7STAGE_PHASE_IDS;
  return CORE_PHASE_IDS;
}

function getPhaseChain(stateOrMode) {
  if (typeof stateOrMode === "object" && stateOrMode !== null) {
    const mode = normalizeLoopMode(stateOrMode.loopMode);
    if (mode === LOOP_MODE_ENTERPRISE)
      return buildPhaseChain(getPhasesForState(stateOrMode));
    if (mode === LOOP_MODE_SDLC_7STAGE) return SDLC_7STAGE_PHASE_CHAIN;
    return CORE_PHASE_CHAIN;
  }
  const mode = stateOrMode;
  const m = normalizeLoopMode(mode);
  if (m === LOOP_MODE_ENTERPRISE) return ENTERPRISE_PHASE_CHAIN;
  if (m === LOOP_MODE_SDLC_7STAGE) return SDLC_7STAGE_PHASE_CHAIN;
  return CORE_PHASE_CHAIN;
}

function getPhaseInfo(phaseId) {
  return PHASE_MAP[phaseId] || null;
}

function getAgentForPhase(phaseId) {
  return PHASE_AGENT_MAP[phaseId] || "orchestra-planner";
}

function getNextPhase(phaseId, stateOrMode) {
  const chain =
    typeof stateOrMode === "object" && stateOrMode !== null
      ? getPhaseChain(stateOrMode)
      : getPhaseChain(stateOrMode || LOOP_MODE_CORE);
  const info = chain[phaseId];
  return info ? info.nextPhase : "done";
}

function getPrevPhase(phaseId, stateOrMode) {
  const chain =
    typeof stateOrMode === "object" && stateOrMode !== null
      ? getPhaseChain(stateOrMode)
      : getPhaseChain(stateOrMode || LOOP_MODE_CORE);
  const info = chain[phaseId];
  return info ? info.prevPhase : null;
}

function getPhaseCategory(phaseId) {
  const info = PHASE_MAP[phaseId];
  return info ? info.category : null;
}

function getPhaseStage(phaseId) {
  const info = PHASE_MAP[phaseId];
  return info ? info.stage : null;
}

function getPhaseStageOrder(phaseId) {
  const info = PHASE_MAP[phaseId];
  return info ? info.stageOrder : null;
}

function getPhaseStepOrder(phaseId) {
  const info = PHASE_MAP[phaseId];
  return info ? info.stepOrder : null;
}

function isDiscoveryPhase(phaseId) {
  return getPhaseCategory(phaseId) === "discovery";
}

function isDesignPhase(phaseId) {
  return getPhaseCategory(phaseId) === "design";
}

function isPlanningPhase(phaseId) {
  return getPhaseCategory(phaseId) === "planning";
}

function isExecutionPhase(phaseId) {
  return getPhaseCategory(phaseId) === "execution" || phaseId === "implement";
}

function isQualityPhase(phaseId) {
  return getPhaseCategory(phaseId) === "quality";
}

function isReleasePhase(phaseId) {
  return getPhaseCategory(phaseId) === "release";
}

function isOperationsPhase(phaseId) {
  return getPhaseCategory(phaseId) === "operations";
}

function isSdlc7StagePhase(phaseId) {
  return SDLC_7STAGE_PHASE_MAP[phaseId] !== undefined;
}

function isPlanStagePhase(phaseId) {
  return getPhaseStage(phaseId) === "plan";
}

function isDesignStagePhase(phaseId) {
  return getPhaseStage(phaseId) === "design";
}

function isBuildStagePhase(phaseId) {
  return getPhaseStage(phaseId) === "build";
}

function isTestStagePhase(phaseId) {
  return getPhaseStage(phaseId) === "test";
}

function isReviewStagePhase(phaseId) {
  return getPhaseStage(phaseId) === "review";
}

function isDeployStagePhase(phaseId) {
  return getPhaseStage(phaseId) === "deploy";
}

function isOperateStagePhase(phaseId) {
  return getPhaseStage(phaseId) === "operate";
}

function isReadonlyPhase(phaseId) {
  const info = PHASE_MAP[phaseId];
  return info ? info.readonly : true;
}

function getImplementPhaseId(mode) {
  return normalizeLoopMode(mode) === LOOP_MODE_ENTERPRISE
    ? "implementation"
    : "implement";
}

/**
 * Check if a subagent output contains the required end token for a phase.
 * Returns the matched token or null if not found.
 */
function checkPhaseEndToken(phaseId, output) {
  const tokens = SDLC_7STAGE_END_TOKENS[phaseId];
  if (!tokens) return null;
  for (const token of tokens) {
    if (output && output.includes(token)) {
      return token;
    }
  }
  return null;
}

/**
 * Check if a stage has completed by finding its exit token in the output.
 * Returns the stage name if completed, null otherwise.
 */
function checkStageExitToken(output) {
  if (!output) return null;
  for (const [stage, token] of Object.entries(SDLC_7STAGE_STAGE_EXIT_TOKENS)) {
    if (output.includes(token)) {
      return stage;
    }
  }
  return null;
}

/**
 * Get the expected end tokens for a phase.
 */
function getExpectedEndTokens(phaseId) {
  return SDLC_7STAGE_END_TOKENS[phaseId] || [];
}

/**
 * Get the stage exit token for a stage.
 */
function getStageExitToken(stage) {
  return SDLC_7STAGE_STAGE_EXIT_TOKENS[stage] || null;
}

/**
 * Check if we're at the last step of a stage.
 */
function isLastStepOfStage(phaseId, state) {
  const phaseInfo = PHASE_MAP[phaseId];
  if (!phaseInfo || !phaseInfo.stage) return false;
  
  const phases = getPhasesForState(state);
  const stagePhases = phases.filter(p => p.stage === phaseInfo.stage);
  const lastStep = stagePhases[stagePhases.length - 1];
  return phaseId === lastStep.id;
}

/**
 * Get the next stage after the current stage.
 */
function getNextStage(currentStage) {
  const stages = ["plan", "design", "build", "test", "review", "deploy", "operate"];
  const idx = stages.indexOf(currentStage);
  if (idx === -1 || idx === stages.length - 1) return null;
  return stages[idx + 1];
}

/**
 * Get all phase IDs for a given stage.
 */
function getPhaseIdsForStage(stage, state) {
  const phases = getPhasesForState(state);
  return phases.filter(p => p.stage === stage).map(p => p.id);
}

function advancePhase(state) {
  const ids = getPhaseIdsForState(state);
  const current = state.currentPhase;
  const next = getNextPhase(current, state);
  if (next === "done") {
    state.currentPhase = "done";
    state.currentPhaseIndex = ids.length;
    state.phaseCategory = null;
    return false;
  }
  state.currentPhase = next;
  state.currentPhaseIndex = ids.indexOf(next);
  state.phaseCategory = getPhaseCategory(next);
  return true;
}

function reviewerNeedsFix(input) {
  const blob = [
    input.summary,
    input.result,
    input.output,
    input.final_text,
  ]
    .filter(Boolean)
    .join("\n");
  return /\bFIX_REQUIRED\b/i.test(blob) || /\bVERIFY_FAIL\b/i.test(blob);
}

module.exports = {
  CORE_PHASES,
  CORE_PHASE_IDS,
  SDLC_PHASES,
  PHASE_IDS,
  SDLC_7STAGE_PHASES,
  SDLC_7STAGE_PHASE_IDS,
  SDLC_7STAGE_PHASE_CHAIN,
  SDLC_7STAGE_PHASE_MAP,
  PHASE_MAP,
  PHASE_CHAIN,
  CORE_PHASE_CHAIN,
  ENTERPRISE_PHASE_CHAIN,
  PHASE_AGENT_MAP,
  LOOP_MODE_CORE,
  LOOP_MODE_ENTERPRISE,
  LOOP_MODE_SDLC_7STAGE,
  normalizeLoopMode,
  filterPhasesByConfig,
  validatePhaseFilter,
  getPhasesForState,
  getPhasesForMode,
  getPhaseIdsForState,
  getPhaseIdsForMode,
  getPhaseChain,
  getPhaseInfo,
  getAgentForPhase,
  getNextPhase,
  getPrevPhase,
  getPhaseCategory,
  getPhaseStage,
  getPhaseStageOrder,
  getPhaseStepOrder,
  getImplementPhaseId,
  isDiscoveryPhase,
  isDesignPhase,
  isPlanningPhase,
  isExecutionPhase,
  isQualityPhase,
  isReleasePhase,
  isOperationsPhase,
  isSdlc7StagePhase,
  isPlanStagePhase,
  isDesignStagePhase,
  isBuildStagePhase,
  isTestStagePhase,
  isReviewStagePhase,
  isDeployStagePhase,
  isOperateStagePhase,
  isReadonlyPhase,
  checkPhaseEndToken,
  checkStageExitToken,
  getExpectedEndTokens,
  getStageExitToken,
  isLastStepOfStage,
  getNextStage,
  getPhaseIdsForStage,
  advancePhase,
  reviewerNeedsFix,
};
