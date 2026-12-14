/**
 * Cross-platform orchestra spawn syntax — Cursor, OpenCode, Qoder, Kiro,
 * Claude Code, Codex CLI, and DeepAI Code.
 * Installed to ~/.cursor/hooks/lib/ and used by orchestra hooks.
 *
 * Host capabilities differ in ways the loop must respect rather than average:
 *   - Cursor / Qoder / Claude / Codex / OpenCode have an agent surface the
 *     hooks can chain; Kiro is conductor-driven through native subagents.
 *   - DeepAI Code has no hook config and no ambient rule.
 *   - DeepAI delegation does NOT copy parent history into the child, so every
 *     round must restate the brief. That is a correctness rule, not a style
 *     preference.
 */
"use strict";

const PHASE_AGENTS = [
  "orchestra-planner",
  "orchestra-implementer",
  "orchestra-verifier",
  "orchestra-reviewer",
];

const PLATFORMS = {
  cursor: {
    id: "cursor",
    label: "Cursor IDE",
    orchestrator: "Parent Cursor Agent (hooks ambient) or `orchestra` conductor agent",
    spawnTool: "Task",
    spawnSyntax:
      'Task(subagent_type="orchestra-planner", prompt="goal + handoff…")',
    spawnExample:
      "Launch Task with subagent_type set to orchestra-planner | orchestra-implementer | orchestra-verifier | orchestra-reviewer",
    phaseChain:
      "Hooks auto-chain phases on subagentStop after each marker (PLAN_READY, IMPLEMENT_DONE, VERIFY_PASS, ORCHESTRA_COMPLETE). Parent may also spawn manually.",
    entryPoint: "Ambient hooks → first phase agent, OR Task → orchestra conductor → phases",
    statePath: "~/.cursor/hooks/state/orchestra.json",
    health: "node ~/.cursor/hooks/orchestra-health.js",
    fixScript: "bash install.sh --cursor && restart Cursor",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode CLI / desktop",
    orchestrator: "`orchestra` primary agent (default_agent in opencode.json)",
    spawnTool: "subagent",
    spawnSyntax:
      'subagent(agent="orchestra-planner", description="3–5 word label", prompt="goal + handoff…")',
    spawnExample:
      "Call the subagent tool with agent name orchestra-planner (then implementer, verifier, reviewer) and a short description",
    phaseChain:
      "No Cursor hooks — the orchestra conductor MUST subagent-spawn each phase sequentially and wait for completion markers.",
    entryPoint: "default_agent: orchestra — user talks to conductor only",
    statePath: "~/.config/opencode/hooks/state/orchestra.json",
    health: "node ~/.config/opencode/hooks/orchestra-health-opencode.js",
    fixScript: "bash scripts/fix-opencode-response.sh --disable-remote-mcp",
  },
  qoder: {
    id: "qoder",
    label: "Qoder CLI",
    orchestrator: "Parent Qoder Agent (hooks ambient) or `orchestra` conductor agent",
    spawnTool: "Agent",
    spawnSyntax:
      'Agent(subagent_type="orchestra-planner", description="3–5 word label", prompt="goal + handoff…")',
    spawnExample:
      "Launch the Agent tool with subagent_type set to orchestra-planner | orchestra-implementer | orchestra-verifier | orchestra-reviewer",
    phaseChain:
      "Hooks in ~/.qoder/settings.json (PascalCase events) auto-chain on SubagentStop markers; hook stdin carries `agent_type`, normalized by lib/io.js.",
    entryPoint: "Ambient hooks → first phase agent, OR `qoder --agent orchestra`",
    statePath: "~/.qoder/hooks/state/orchestra.json",
    health: "node ~/.qoder/hooks/orchestra-health.js",
    fixScript: "bash install.sh --qoder && restart Qoder CLI",
  },
  kiro: {
    id: "kiro",
    label: "Kiro CLI (V3)",
    orchestrator: "`orchestra` custom agent (flat ~/.kiro/agents/orchestra.json)",
    spawnTool: "invoke_sub_agent",
    spawnSyntax:
      'invoke_sub_agent(agent_name="orchestra-planner", prompt="goal + handoff…") or the per-agent subagent/orchestra-planner tool',
    spawnExample:
      "Invoke Kiro native subagent/orchestra-planner (backed by invoke_sub_agent), then implementer, verifier, reviewer as each result returns",
    phaseChain:
      "Conductor-driven: Kiro invokes each native subagent; SubagentStop hooks normalize agent_name/last_assistant_message, record bookkeeping, and never emit Cursor Task/Qoder Agent JSON.",
    entryPoint: "Kiro custom agent `orchestra` (global flat JSON under ~/.kiro/agents/)",
    statePath: "~/.kiro/hooks/state/orchestra.json",
    health: "node ~/.kiro/hooks/orchestra-health.js",
    fixScript: "bash install.sh --kiro && restart Kiro CLI",
    notes: [
      "Tools use V3 selectors: read, write, shell, web, @mcp, subagent/<name>; permissions.rules replaces allowedTools/toolAliases/toolsSettings.",
      "Global standalone hooks are ~/.kiro/hooks/*.json with version v1; no loop_limit.",
      "Do not use Cursor Task(subagent_type=...) or OpenCode/Qoder tool-call JSON on Kiro.",
    ],
  },
  deepai: {
    id: "deepai",
    label: "DeepAI Code",
    orchestrator:
      "Top-level thread acting as conductor (no ambient hooks; AGENTS.md + orchestra-loop skill)",
    spawnTool: "mcp__deepai-code__delegate_task",
    spawnSyntax:
      'delegate_task(task="goal + prior findings + handoff…", role="implementation", mode="wait", clientRequestId="orchestra-implementer-<runId>")',
    spawnExample:
      "Delegate one task per phase with delegate_task; role=design|implementation|test|review; check orchestrator_capabilities first",
    phaseChain:
      "No auto-chain: the conductor thread runs the phase order itself and re-delegates each round. Children are app-owned subagents of THIS thread, not top-level threads.",
    entryPoint:
      "Invoked orchestra-loop skill, or an explicit 'run the orchestra loop on X' in a DeepAI Code thread",
    statePath: "~/.cursor/hooks/state/orchestra.json (shared; PCORE_STATE_DIR overrides)",
    health: "node scripts/health-deepai.js",
    fixScript: "bash install.sh --project (bundle/ + context/ are read in place; skills via ~/.agents/skills)",
    noAmbient: true,
    notes: [
      "Hidden/agent-index diet does not apply: DeepAI resolves agents from its own provider catalog (orchestrator_capabilities), not from ~/.config/opencode/agents.",
      "A follow-up review round is a NEW delegate_task carrying the original brief + prior findings + unresolved objections; never deepai_thread_send on childThreadId.",
      "One clientRequestId per round, reused across retries of that round, so a retry is not a second billable run.",
      "Never launch a top-level thread just because the task said 'subagent'; that is separate work, not delegation.",
    ],
  },
  "claude-code": {
    id: "claude-code",
    label: "Claude Code CLI",
    orchestrator: "Parent Claude Agent (hooks ambient) or `orchestra` conductor agent",
    spawnTool: "Agent",
    spawnSyntax:
      'Agent(subagent_type="orchestra-planner", description="3–5 word label", prompt="goal + handoff…")',
    spawnExample:
      "Launch the Agent tool (V2.1.63+; `Task` is the kept alias) with subagent_type set to the orchestra-* phase agent",
    phaseChain:
      "Hooks in .claude/settings.json fire SubagentStop; a SubagentStop `decision:\"block\"` + reason keeps the subagent running and feeds the reason as its next instruction — the natural phase-advance channel. Agent defs: .claude/agents/*.md (name+description frontmatter).",
    entryPoint: "Ambient hooks → first phase agent, OR `claude --agent orchestra`",
    statePath: "~/.claude/hooks/state/orchestra.json (not installed by install.sh yet)",
    health: "not automated yet — adapter + docs bridge shipped",
    fixScript: "manual: copy bundle/agents to .claude/agents (md frontmatter is shared)",
  },
  codex: {
    id: "codex",
    label: "OpenAI Codex CLI",
    orchestrator: "Parent Codex session (multi_agent stable) or `orchestra` instructions",
    spawnTool: "spawn_agent",
    spawnSyntax:
      'spawn_agent(agent_type="orchestra-planner", message="goal + handoff…")',
    spawnExample:
      "Call spawn_agent with agent_type set to the orchestra-* phase agent; custom agents live in .codex/agents/<name>.toml (name, description, developer_instructions)",
    phaseChain:
      "Codex hooks (~/.codex/hooks.json, gated by features.hooks) include SubagentStart/SubagentStop, but install.sh does not wire them yet — the conductor drives phases with completion markers.",
    entryPoint: "`codex` session with AGENTS.md (natively read) or `codex exec --sandbox workspace-write --ask-for-approval never`",
    statePath: "~/.codex/state/orchestra.json (not installed by install.sh yet)",
    health: "not automated yet — adapter + docs bridge shipped",
    fixScript: "manual: convert bundle/agents markdown to .codex/agents/*.toml (no frontmatter install yet)",
  },
};

function spawnLine(platform, agentId) {
  // Data-driven so adding a host to PLATFORMS cannot silently fall through to
  // the Cursor wording (which is how a DeepAI handoff would tell the conductor
  // to use Cursor's Task tool).
  const p = PLATFORMS[platform];
  if (!p) return `launch **${agentId}** via Cursor **Task** tool (subagent_type)`;
  if (p.id === "opencode") return `call **${p.spawnTool}** tool → agent \`${agentId}\``;
  if (p.id === "codex") return `call **${p.spawnTool}** tool → agent_type \`${agentId}\``;
  if (p.id === "kiro") {
    return `invoke Kiro native **subagent/${agentId}** (backed by \`invoke_sub_agent\`)`;
  }
  if (p.id === "deepai") {
    return `delegate one task via **${p.spawnTool}** → role+task carries the brief (no history copy)`;
  }
  return `launch **${agentId}** via ${p.label} **${p.spawnTool}** tool (subagent_type)`;
}

function handoffBlock(platform = "cursor") {
  const p = PLATFORMS[platform] || PLATFORMS.cursor;
  return [
    "Orchestra handoff (all platforms):",
    "Pass ONLY: goal (1 line) + plan summary (3–5 bullets) + prior failures.",
    "Do NOT pass full chat history, tool logs, or file contents.",
    "Phase commit gate: git clean before next phase (except .cursor/orchestra-plan.md).",
    "",
    `${p.label} spawn: ${p.spawnExample}`,
    `Phase chain: ${p.phaseChain}`,
    "Cross-platform: docs/orchestra-cross-platform.md",
  ].join("\n");
}

function ambientContextBlock() {
  return [
    "Global orchestra (ambient ON): for implement/fix/build/refactor tasks,",
    "run plan → implement → verify → review.",
    "",
    "Cursor: hooks chain phases on subagentStop — Task subagent_type orchestra-*.",
    "OpenCode: default_agent orchestra — subagent tool spawns hidden orchestra-* phases.",
    "Kiro: conductor invokes native subagent/<name> (invoke_sub_agent); hooks never emit Cursor Task JSON.",
    "",
    "Phase agents (never user entry on OpenCode): orchestra-planner, orchestra-implementer, orchestra-verifier, orchestra-reviewer.",
    "Skip: pure questions, 'no orchestra', trivial hi/thanks.",
    "Docs: docs/orchestra-cross-platform.md",
  ].join(" ");
}

function toolsMatrixMarkdown() {
  return `| Capability | Cursor | OpenCode | Qoder CLI | Kiro CLI | Claude Code | Codex CLI | DeepAI Code |
|------------|--------|----------|-----------|----------|-------------|-----------|-------------|
| Spawn subagent | \`Task\` + \`subagent_type\` | \`subagent\` tool + agent name | \`Agent\` + \`subagent_type\` | \`invoke_sub_agent\` / \`subagent/<name>\` | \`Agent\` (alias \`Task\`) + \`subagent_type\` | \`spawn_agent\` + \`agent_type\` | \`delegate_task\` (+ \`orchestrator_capabilities\` first) |
| Agent definitions | \`~/.cursor/agents/*.md\` | \`~/.config/opencode/agents/*.md\` | \`~/.qoder/agents/*.md\` | \`~/.kiro/agents/*.json\` (flat V3) | \`.claude/agents/*.md\` (name+description frontmatter) | \`.codex/agents/*.toml\` (name, description, developer_instructions) | none — provider catalog owns models/agents |
| Conductor agent | Optional (\`orchestra.md\`) | Required (\`default_agent: orchestra\`) | Optional (\`--agent orchestra\`) | \`orchestra.json\` (conductor-driven) | Optional (\`--agent orchestra\`) | AGENTS.md instructions | the top-level thread itself |
| Phase auto-chain | Hooks (\`subagentStop\`) | Conductor loops subagent calls | Hooks (\`SubagentStop\`, \`settings.json\`) | Conductor invokes native subagents after hook bookkeeping | Hooks (\`SubagentStop\` block+reason) | Not wired yet (hooks gated by \`features.hooks\`) | Conductor re-delegates each round |
| History to child | copied into Task prompt | copied into subagent prompt | copied into Agent prompt | passed in the native subagent prompt | copied into Agent prompt | copied into spawn payload | **NOT copied** — restate the brief every round |
| Ambient policy | rule \`orchestra-loop.mdc\` | ambient plugin on system prompt | rule + hooks | hooks + steering | CLAUDE.md | AGENTS.md | skill \`orchestra-loop\` + AGENTS.md (no ambient) |
| Hooks config | \`~/.cursor/hooks.json\` (\`version:1\`) | Plugin policy (no hooks) | \`~/.qoder/settings.json\` | \`~/.kiro/hooks/*.json\` (\`version:"v1"\`) | \`.claude/settings.json\` / \`~/.claude/settings.json\` | \`~/.codex/hooks.json\` / \`.codex/hooks.json\` | none available |
| Prompt index diet | skills + agents dir | hidden agents + lazy skills | \`~/.qoder/skills\` | flat generated JSON agents | \`~/.claude/skills\` | \`~/.agents/skills\` | \`~/.agents/skills\` (shared with Codex) |
| MCP | Cursor MCP config | \`opencode.json\` → \`mcp\` (remote can block startup) | \`settings.json\` mcpServers or \`.mcp.json\` | agent \`mcpServers\` + \`includeMcpJson\` | \`.mcp.json\` + \`claude mcp add\` (also serves \`claude mcp serve\`) | \`config.toml\` \`[mcp_servers.x]\` stdio + \`url=\` HTTP | app-managed |
| Plan file | \`.cursor/orchestra-plan.md\` | Same path (shared) | Same path (shared) | Same path (shared) | Same path (shared) | Same path (shared) | Same path (shared) |
| State | \`~/.cursor/hooks/state/orchestra.json\` | \`~/.config/opencode/hooks/state/orchestra.json\` | \`~/.qoder/hooks/state/orchestra.json\` | \`~/.kiro/hooks/state/orchestra.json\` | shared hook state (not installed yet) | not installed yet | shared (\`PCORE_STATE_DIR\`) |`;
}

module.exports = {
  PHASE_AGENTS,
  PLATFORMS,
  spawnLine,
  handoffBlock,
  ambientContextBlock,
  toolsMatrixMarkdown,
  canRunInParallel,
};

/**
 * Check if two phases can run in parallel based on registry independence metadata.
 * Two phases are independent if they don't share any files, gates, or state keys.
 * @param {object} phaseA - First phase definition
 * @param {object} phaseB - Second phase definition
 * @param {object} registry - Agent registry from bundle/agent-registry.json
 * @returns {boolean} true if phases can run in parallel
 */
function canRunInParallel(phaseA, phaseB, registry) {
  if (!phaseA || !phaseB || !registry) return false;
  
  const agentA = registry.agentDetails?.find(a => a.id === phaseA.agent);
  const agentB = registry.agentDetails?.find(a => a.id === phaseB.agent);
  
  if (!agentA?.independence || !agentB?.independence) return false;
  
  const indA = agentA.independence;
  const indB = agentB.independence;
  
  // Use phase-specific files/gates/stateKeys if provided, else fall back to agent metadata
  const filesA = new Set(phaseA.files || indA.files || []);
  const filesB = new Set(phaseB.files || indB.files || []);
  for (const f of filesA) {
    if (filesB.has(f)) return false;
  }
  
  // Check gate overlap
  const gatesA = new Set(phaseA.gates || indA.gates || []);
  const gatesB = new Set(phaseB.gates || indB.gates || []);
  for (const g of gatesA) {
    if (gatesB.has(g)) return false;
  }
  
  // Check state key overlap
  const stateA = new Set(phaseA.stateKeys || indA.stateKeys || []);
  const stateB = new Set(phaseB.stateKeys || indB.stateKeys || []);
  for (const k of stateA) {
    if (stateB.has(k)) return false;
  }
  
  return true;
}
