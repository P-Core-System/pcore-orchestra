#!/usr/bin/env node
"use strict";

const { readStdinJson, emit } = require("./lib/io.js");
const { loadState, saveState } = require("./lib/state-manager.js");
const {
  detectContextInWorkspaces,
  buildContextInjection,
  AMBIENT_CONTEXT,
  PARENT_HANDOFF_CONTEXT,
} = require("./lib/context-detector.js");
const { loadLongTermMemory, buildMemoryContext } = require("./lib/memory-manager.js");
const { detectCrashRecovery } = require("./lib/checkpoint-manager.js");
const { buildTokenContextForSession } = require("./lib/token-tracker.js");
const {
  detectProjectYamlInWorkspaces,
  buildProjectYamlInjection,
} = require("./lib/context-detector.js");
const {
  syncWorkspaceIdentity,
  buildIdentitySyncNotice,
} = require("./lib/workspace-identity.js");

/**
 * Detect Kiro only from an explicit host or this hook installation.
 * Ambient KIRO_CONFIG_DIR and USER_PROMPT are process-wide signals; neither
 * may switch a Cursor/Qoder hook to Kiro's plain-text output contract.
 */
function detectSessionHost() {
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

function emitSessionContext(text, host) {
  if (host !== "kiro") {
    emit({ additional_context: text });
    return;
  }
  if (text) process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

async function main() {
  const input = await readStdinJson();
  const state = loadState();

  const identitySync = syncWorkspaceIdentity(state, input);
  const identityNotice = buildIdentitySyncNotice(identitySync);

  // Cache-shaped injection: stable prefix first, dynamic tail last (prompt-cache friendly).
  const staticParts = [AMBIENT_CONTEXT, PARENT_HANDOFF_CONTEXT];

  const ctx = detectContextInWorkspaces(input);
  const ctxBlock = buildContextInjection(ctx, state.currentPhase);
  if (ctxBlock) staticParts.push(ctxBlock);

  const pyMeta = identitySync?.pyMeta || detectProjectYamlInWorkspaces(input);
  if (pyMeta) {
    const identity = identitySync?.identity || require("./lib/project-identity.js").loadProjectIdentity(pyMeta.root);
    const pyBlock = buildProjectYamlInjection(identity);
    if (pyBlock) staticParts.push(pyBlock);
  }

  const dynamicParts = [];
  if (identityNotice) dynamicParts.push(identityNotice);

  if (state.active) {
    const crash = detectCrashRecovery(state);
    if (crash) {
      dynamicParts.push(
        `Orchestra was ACTIVE when session ended (possible crash or restart).`,
        `Goal: ${crash.goal}`,
        `Last phase: ${crash.phase} (iteration ${crash.iteration}).`,
        `Last activity: ${crash.last_activity}.`,
        `To resume: say "resume orchestra" or "continue orchestra".`,
        `To discard: say "stop orchestra" or "new goal".`
      );
    } else {
      dynamicParts.push(
        `Orchestra ACTIVE â€” goal: ${state.goal}`,
        `Mode: ${state.loopMode || "core"}. Phase: ${state.currentPhase}. Continue with the matching subagent.`
      );
    }

    if (state.memory?.phases_completed?.length > 0) {
      const completed = state.memory.phases_completed.map((p) => p.phase).join(" â†’ ");
      dynamicParts.push(`Phases completed so far: ${completed}`);
    }
  }

  const ltm = loadLongTermMemory();
  const memQuery = state.goal || input.prompt || input.goal || "";
  const memCtx = buildMemoryContext(ltm, memQuery ? { query: memQuery } : undefined);
  if (memCtx) dynamicParts.push(memCtx);

  const tokenCtx = buildTokenContextForSession();
  if (tokenCtx) dynamicParts.push(tokenCtx);

  const host = detectSessionHost(input);
  emitSessionContext([...staticParts, ...dynamicParts].join("\n\n"), host);
}

main().catch(() => {
  emit({});
});

