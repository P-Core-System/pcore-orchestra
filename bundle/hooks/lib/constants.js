"use strict";

// --- Core caps ---
const LIFECYCLE_MAX_EVENTS = 200;
const MEMORY_MAX_COMPLETED = 100;
const MEMORY_MAX_RECENT_FILES = 50;
const MEMORY_MAX_ERROR_PATTERNS = 50;
const HISTORY_MAX_RUNS = 50;
const HISTORY_DISPLAY_COUNT = 10;
const TOKEN_HISTORY_MAX_RUNS = 100;
const TOKEN_TIPS_MAX = 200;
const TOKEN_CONTEXT_RUNS = 5;
const PROMPT_MIN_LENGTH = 8;
const GOAL_MAX_LENGTH = 2000;
const CLASSIFICATION_MULTISTEP_MIN_LENGTH = 120;
const DEFAULT_MAX_ITERATIONS = 8;
const DEFAULT_STALL_THRESHOLD_MS = 300000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 60000;
const DEFAULT_STALE_THRESHOLD_MS = 600000;
const CRASH_RECOVERY_THRESHOLD_MS = 600000;
const RECENT_GOALS_DISPLAY_COUNT = 5;
const TOP_FILES_DISPLAY_COUNT = 5;
const TOP_ERRORS_DISPLAY_COUNT = 3;
const SEMANTIC_RECALL_TOP_K = 3;
const STALL_ATTEMPTS_ABORT_THRESHOLD = 2;
const STOP_NUDGE_LOOP_LIMIT = 3;

// --- Pattern learning caps (user coding behavior)
const MEMORY_MAX_PROJECT_PATTERNS = 20;
const MEMORY_MAX_USER_PREFERENCES = 30;
const PATTERN_RECALL_TOP_K = 5;

// --- Loop modes ---
const LOOP_MODE_CORE = "core";
const LOOP_MODE_ENTERPRISE = "enterprise";
const LOOP_MODE_SDLC_7STAGE = "sdlc-7stage";

// --- V3 Enterprise caps ---
const MAX_EPICS = 50;
const MAX_MILESTONES = 100;
const MAX_STORIES = 500;
const MAX_TASKS = 2000;
const MAX_BACKLOG_ITEMS = 500;
const MAX_TECH_DEBT_ITEMS = 200;
const MAX_ADRS = 200;
const MAX_RETROSPECTIVES = 100;
const MAX_CHANGELOG_ENTRIES = 500;
const MAX_RELEASES = 100;
const MAX_DAILY_ENTRIES = 365;
const MAX_METRICS_POINTS = 1000;
const MAX_SLOS = 20;
const MAX_INCIDENTS = 200;

// --- Project identity ---
const PROJECT_YAML_NAME = "project.yaml";
const PROJECT_JSON_NAME = "project.json";
const PROJECT_IDENTITY_VERSION = 1;

// --- Semver ---
const SEMVER_MAJOR = "major";
const SEMVER_MINOR = "minor";
const SEMVER_PATCH = "patch";
const INITIAL_VERSION = "1.0.0";
const INITIAL_BUILD = 1;

// --- Core ambient loop (default) ---
const CORE_PHASES = [
  { id: "plan", category: "core", agent: "orchestra-planner", readonly: true },
  { id: "implement", category: "core", agent: "orchestra-implementer", readonly: false },
  { id: "verify", category: "core", agent: "orchestra-verifier", readonly: true },
  { id: "review", category: "core", agent: "orchestra-reviewer", readonly: true },
];

const CORE_PHASE_IDS = CORE_PHASES.map((p) => p.id);

// --- SDLC 7-stage pipeline (opt-in loop mode "sdlc-7stage") ---
// PLAN→DESIGN→BUILD→TEST→REVIEW→DEPLOY→OPERATE. Only the BUILD stage writes
// code (coding-agent is readonly: false); every other stage is readonly.
const SDLC_7STAGE_PHASES = [
  {
    id: "plan",
    category: "plan",
    agent: "ai-trigger",
    readonly: true,
    approvalAgents: ["product-owner", "architect"],
    exitToken: "PLAN_READY",
    requiredTokens: ["ISSUE_READY", "SCOPE_APPROVED", "SPEC_DRAFTED"],
  },
  {
    id: "design",
    category: "design",
    agent: "tech-lead",
    readonly: true,
    approvalAgents: ["architect"],
    exitToken: "DESIGN_SIGNED_OFF",
    requiredTokens: ["DESIGN_SIGNED_OFF"],
  },
  {
    id: "build",
    category: "build",
    agent: "coding-agent",
    readonly: false,
    approvalAgents: ["engineer"],
    exitToken: "BUILD_COMPLETE",
    requiredTokens: ["CODE_READY", "PR_APPROVED"],
  },
  {
    id: "test",
    category: "test",
    agent: "qa-agent",
    readonly: true,
    approvalAgents: ["auto-retry"],
    exitToken: "TESTS_PASS",
    requiredTokens: ["TESTS_PASS", "TESTS_PASSING"],
  },
  {
    id: "review",
    category: "review",
    agent: "review-agent",
    readonly: true,
    approvalAgents: [],
    exitToken: "REVIEW_APPROVED",
    requiredTokens: ["REVIEW_APPROVED"],
  },
  {
    id: "uat",
    category: "uat",
    agent: "uat-agent",
    readonly: true,
    approvalAgents: ["product-owner", "product-manager"],
    exitToken: "UAT_COMPLETE",
    requiredTokens: ["UAT_COMPLETE"],
  },
  {
    id: "deploy",
    category: "deploy",
    agent: "release-agent",
    readonly: true,
    approvalAgents: ["release-manager"],
    exitToken: "DEPLOY_COMPLETE",
    requiredTokens: ["ROLLOUT_COMPLETE", "RELEASE_APPROVED"],
  },
  {
    id: "post-deploy-verify",
    category: "post-deploy-verify",
    agent: "sre-agent",
    readonly: true,
    approvalAgents: ["observer", "sre"],
    exitToken: "POST_DEPLOY_COMPLETE",
    requiredTokens: ["POST_DEPLOY_COMPLETE"],
  },
  {
    id: "operate",
    category: "operate",
    agent: "sre-agent",
    readonly: true,
    approvalAgents: ["sre-agent-2", "on-call-engineer"],
    exitToken: "OPERATE_STEADY_STATE",
    requiredTokens: ["SLO_HEALTHY", "ESCALATION_HANDLED", "INCIDENT_CLOSED"],
  },
];
const SDLC_7STAGE_PHASE_IDS = SDLC_7STAGE_PHASES.map((p) => p.id);

// --- Phase chain V3 (enterprise SDLC; opt-in) ---
const SDLC_PHASES = [
  { id: "idea", category: "discovery", agent: "business-analyst", readonly: true },
  { id: "analysis", category: "discovery", agent: "business-analyst", readonly: true },
  { id: "requirements", category: "discovery", agent: "business-analyst", readonly: true },
  { id: "functional-req", category: "discovery", agent: "product-manager", readonly: true },
  { id: "nonfunctional-req", category: "discovery", agent: "product-manager", readonly: true },
  { id: "user-stories", category: "design", agent: "product-manager", readonly: true },
  { id: "acceptance-criteria", category: "design", agent: "product-manager", readonly: true },
  { id: "use-cases", category: "design", agent: "architect", readonly: true },
  { id: "domain-model", category: "design", agent: "architect", readonly: true },
  { id: "risk-analysis", category: "design", agent: "architect", readonly: true },
  { id: "architecture-review", category: "design", agent: "architect", readonly: true },
  { id: "tech-selection", category: "design", agent: "tech-lead", readonly: true },
  { id: "folder-structure", category: "design", agent: "tech-lead", readonly: true },
  { id: "coding-standards", category: "design", agent: "tech-lead", readonly: true },
  { id: "sprint-planning", category: "planning", agent: "project-manager", readonly: true },
  { id: "milestone-planning", category: "planning", agent: "project-manager", readonly: true },
  { id: "task-breakdown", category: "planning", agent: "project-manager", readonly: true },
  { id: "implementation", category: "execution", agent: "orchestra-implementer", readonly: false },
  { id: "unit-testing", category: "execution", agent: "qa-engineer", readonly: true },
  { id: "integration-testing", category: "quality", agent: "qa-engineer", readonly: true },
  { id: "regression-testing", category: "quality", agent: "automation-engineer", readonly: true },
  { id: "performance-testing", category: "quality", agent: "performance-engineer", readonly: true },
  { id: "security-review", category: "quality", agent: "security-engineer", readonly: true },
  { id: "accessibility-review", category: "quality", agent: "accessibility-reviewer", readonly: true },
  { id: "documentation", category: "release", agent: "documentation-writer", readonly: true },
  { id: "release-candidate", category: "release", agent: "release-manager", readonly: true },
  { id: "production-release", category: "release", agent: "devops-engineer", readonly: true },
  { id: "monitoring", category: "operations", agent: "sre", readonly: true },
  { id: "analytics", category: "operations", agent: "observer", readonly: true },
  { id: "maintenance", category: "operations", agent: "sre", readonly: true },
  { id: "retrospective", category: "operations", agent: "project-manager", readonly: true },
  { id: "continuous-improvement", category: "operations", agent: "project-manager", readonly: true },
];

const PHASE_IDS = SDLC_PHASES.map((p) => p.id);

// --- Quality gate IDs ---
const QUALITY_GATES = [
  "build", "tests", "coverage", "lint", "security",
  "reviewer-approval", "docs-updated", "version-updated",
  "changelog-updated", "roadmap-updated", "memory-updated",
  "daily-journal-updated", "release-notes-updated", "tech-debt-recorded",
  "production-checklist",
];

// --- Phase outcome contract ---
// A core phase may only advance when its subagent emits one of these end
// tokens. Enterprise SDLC phases have no token contract (warning only).
// SDLC 7-stage tokens are layered on top; core wins the `review` collision
// so the 4-step loop tokens are unchanged.
const SDLC_7STAGE_END_TOKENS = {
  plan: ["PLAN_READY"],
  design: ["DESIGN_SIGNED_OFF"],
  build: ["BUILD_COMPLETE"],
  test: ["TESTS_PASS"],
  review: ["REVIEW_APPROVED"],
  deploy: ["DEPLOY_COMPLETE"],
  uat: ["UAT_COMPLETE"],
  "post-deploy-verify": ["POST_DEPLOY_COMPLETE"],
  operate: ["OPERATE_STEADY_STATE"],
};

const PHASE_END_TOKENS = {
  ...SDLC_7STAGE_END_TOKENS,
  implement: ["IMPLEMENT_DONE"],
  verify: ["VERIFY_PASS", "VERIFY_FAIL"],
  review: ["ORCHESTRA_COMPLETE", "FIX_REQUIRED"],
};

// Lifecycle event emitted when the outcome gate refuses to advance.
const PHASE_BLOCKED_EVENT = "phase_blocked";

// Agents that must chain through subagentStop but are not referenced by any
// phase chain (the delivery / engineering team). Registry SSOT input —
// scripts/gen-agent-registry.js derives the hook matcher from these.
const DELIVERY_EXTRA_AGENTS = [
  "backend-engineer",
  "frontend-engineer",
  "full-stack-engineer",
  "database-engineer",
  "code-reviewer",
  "platform-engineer",
  "cloud-engineer",
  "infrastructure-engineer",
];

// --- OpenBot P-Core agents (integrated into the orchestra loop) ---
// OpenBot base agents for P-Core System, spawned as orchestra subagents.
const PCORE_AGENTS = [
  "pcore-dev",
  "pcore-docs",
  "pcore-marketing",
  "pcore-social",
  "pcore-trader",
  "junior-peter",
];

// --- Team auto-activation (post/wake -> OpenCode synthetic input) ---
/** Kill switch: PCORE_TEAM_ACTIVATE=0 disables the automation entirely. */
const TEAM_ACTIVATE_ENV = "PCORE_TEAM_ACTIVATE";
/** Server URL override used at claim time and when sending synthetic input. */
const TEAM_ACTIVATION_URL_ENV = "PCORE_OPENCODE_SERVER_URL";
/** Activation audit cap per state dir (oldest trimmed first). */
const TEAM_ACTIVATION_CAP = 500;
/** Max characters in one synthetic activation text. */
const TEAM_ACTIVATION_TEXT_MAX = 2000;
/** Timeout for `opencode api` info/send calls, in milliseconds. */
const TEAM_ACTIVATION_TIMEOUT_MS = 10000;
/** Activation event kinds (dedupe key prefix). */
const TEAM_ACTIVATION_EVENTS = Object.freeze(["post", "wake"]);

module.exports = {
  TEAM_ACTIVATE_ENV,
  TEAM_ACTIVATION_URL_ENV,
  TEAM_ACTIVATION_CAP,
  TEAM_ACTIVATION_TEXT_MAX,
  TEAM_ACTIVATION_TIMEOUT_MS,
  TEAM_ACTIVATION_EVENTS,
  LIFECYCLE_MAX_EVENTS,
  MEMORY_MAX_COMPLETED,
  MEMORY_MAX_RECENT_FILES,
  MEMORY_MAX_ERROR_PATTERNS,
  HISTORY_MAX_RUNS,
  HISTORY_DISPLAY_COUNT,
  TOKEN_HISTORY_MAX_RUNS,
  TOKEN_TIPS_MAX,
  TOKEN_CONTEXT_RUNS,
  PROMPT_MIN_LENGTH,
  GOAL_MAX_LENGTH,
  CLASSIFICATION_MULTISTEP_MIN_LENGTH,
  DEFAULT_MAX_ITERATIONS,
  DEFAULT_STALL_THRESHOLD_MS,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_STALE_THRESHOLD_MS,
  CRASH_RECOVERY_THRESHOLD_MS,
  RECENT_GOALS_DISPLAY_COUNT,
  TOP_FILES_DISPLAY_COUNT,
  TOP_ERRORS_DISPLAY_COUNT,
  SEMANTIC_RECALL_TOP_K,
  STALL_ATTEMPTS_ABORT_THRESHOLD,
  STOP_NUDGE_LOOP_LIMIT,
  LOOP_MODE_CORE,
  LOOP_MODE_ENTERPRISE,
  LOOP_MODE_SDLC_7STAGE,
  MAX_EPICS,
  MAX_MILESTONES,
  MAX_STORIES,
  MAX_TASKS,
  MAX_BACKLOG_ITEMS,
  MAX_TECH_DEBT_ITEMS,
  MAX_ADRS,
  MAX_RETROSPECTIVES,
  MAX_CHANGELOG_ENTRIES,
  MAX_RELEASES,
  MAX_DAILY_ENTRIES,
  MAX_METRICS_POINTS,
  MAX_SLOS,
  MAX_INCIDENTS,
  PROJECT_YAML_NAME,
  PROJECT_JSON_NAME,
  PROJECT_IDENTITY_VERSION,
  SEMVER_MAJOR,
  SEMVER_MINOR,
  SEMVER_PATCH,
  INITIAL_VERSION,
  INITIAL_BUILD,
  CORE_PHASES,
  CORE_PHASE_IDS,
  SDLC_PHASES,
  PHASE_IDS,
  SDLC_7STAGE_PHASES,
  SDLC_7STAGE_PHASE_IDS,
  SDLC_7STAGE_END_TOKENS,
  QUALITY_GATES,
  PHASE_END_TOKENS,
  PHASE_BLOCKED_EVENT,
  DELIVERY_EXTRA_AGENTS,
  PCORE_AGENTS,
};
