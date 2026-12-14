"use strict";

// Qoder CLI sends agent_type/agent_id on SubagentStop; Cursor sends
// subagent_type. Kiro V3 sends agent_name/agent_id plus
// last_assistant_message on SubagentStop. Cursor tool/lifecycle events carry
// conversation_id while sessionStart/sessionEnd carry session_id — accept all
// documented aliases at the IO boundary so hooks stay host-agnostic.
function normalizeHookInput(input) {
  if (input && typeof input === "object") {
    if (!input.subagent_type && !input.subagentType) {
      if (input.agent_type) input.subagent_type = input.agent_type;
      else if (input.agentType) input.subagent_type = input.agentType;
      else if (input.agent_name) input.subagent_type = input.agent_name;
      else if (input.agentName) input.subagent_type = input.agentName;
    }
    // Kiro SubagentStop fires only after a finished subagent turn, so the
    // shared completed-status gate needs a default when Kiro omits it.
    if (input.hook_event_name === "SubagentStop" && !input.status) {
      input.status = "completed";
    }
    if (!input.summary && typeof input.last_assistant_message === "string") {
      input.summary = input.last_assistant_message;
    }
    // Kiro Prompt Submit exposes the submitted text through USER_PROMPT.
    // Keep an explicitly supplied stdin prompt authoritative. This is payload
    // normalization only; host selection uses hook-local markers, never
    // process-wide environment variables.
    if (
      !input.prompt &&
      typeof process.env.USER_PROMPT === "string" &&
      process.env.USER_PROMPT
    ) {
      input.prompt = process.env.USER_PROMPT;
    }
    if (
      !process.env.PCORE_SESSION_ID &&
      !process.env.OPENCODE_SESSION_ID &&
      !process.env.CLAUDE_CODE_SESSION_ID &&
      !process.env.CLAUDE_SESSION_ID &&
      !process.env.CURSOR_TRACE_ID
    ) {
      const sid =
        input.session_id ||
        input.sessionId ||
        input.conversation_id ||
        input.conversationId;
      if (sid) process.env.PCORE_SESSION_ID = String(sid);
    }
  }
  return input;
}

function readStdinJson() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => {
      try {
        resolve(normalizeHookInput(data ? JSON.parse(data) : {}));
      } catch {
        resolve({});
      }
    });
  });
}

function emit(obj) {
  process.stdout.write(JSON.stringify(obj));
}

module.exports = { readStdinJson, emit, normalizeHookInput };
