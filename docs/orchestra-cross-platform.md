# Orchestra — Cursor vs OpenCode vs Qoder vs Claude Code vs Codex vs Kiro

Same four phases, different spawn syntax and chaining.

## Entry point

| Platform | Who the user talks to | Phase agents |
|----------|----------------------|--------------|
| **Cursor** | Main Agent (hooks ambient) or `orchestra` conductor | `orchestra-*` via Task |
| **OpenCode** | `orchestra` conductor only (`default_agent`) | Hidden `orchestra-*` via **subagent** tool |
| **Qoder CLI** | Main Agent (hooks ambient) or `orchestra` conductor | `orchestra-*` via **Agent** tool |
| **Claude Code** | Main Agent (hooks ambient) or `orchestra` agent | `orchestra-*` via **Agent** tool (`Task` alias) |
| **Codex CLI** | Main session (`multi_agent` stable/on) | `orchestra-*` via **spawn_agent** tool |
| **Kiro IDE / CLI V3** | `orchestra` custom agent / conductor | Native `subagent/<name>` dispatch or `invoke_sub_agent` |

Never @-mention or pick `orchestra-planner` / implementer / verifier / reviewer on OpenCode — they are `hidden: true`. On Kiro, let the `orchestra` conductor invoke its native phase subagents; do not emit Cursor `Task(subagent_type=...)`, OpenCode `subagent`, or Qoder `Agent` JSON.

## Spawn syntax

### Cursor IDE

```text
Task(subagent_type="orchestra-planner", prompt="Goal: …\nHandoff: …")
```

- Tool name: **Task** (capital T)
- Parameter: **subagent_type** = `orchestra-planner` | `orchestra-implementer` | `orchestra-verifier` | `orchestra-reviewer`
- Hooks **auto-chain** the next phase on `subagentStop` when markers appear (`PLAN_READY`, `IMPLEMENT_DONE`, …)

### Kiro IDE / CLI V3

```text
invoke_sub_agent(agent_name="orchestra-planner", prompt="Goal: …\nHandoff: …")
# or invoke the per-agent dispatch tool exposed as:
subagent/orchestra-planner
```

- `invoke_sub_agent` is Kiro's built-in delegation tool. Custom agents also expose per-agent `subagent/<name>` dispatch tools; the conductor calls `subagent/orchestra-planner`, then implementer, verifier, and reviewer in order.
- The **conductor drives the chain**. `SubagentStop` hooks preserve state/phase bookkeeping and tell the conductor which native subagent to invoke next; they never synthesize Cursor `Task` or Qoder `Agent` tool-call JSON.
- `SubagentStop` receives `agent_name` and `last_assistant_message`. `lib/io.js` normalizes them to `subagent_type` and `summary`, and defaults `status` to `completed` because Kiro fires this trigger after a finished turn. Prompt-submit text is read from `USER_PROMPT`.
- When Kiro should continue the same subagent (missing end token or another block path), the hook returns `{ "decision": "block", "reason": "…" }`. Kiro runs one more turn only when the subagent has not been canceled or reached its turn limit.
- Kiro's own subagent rules apply: every custom agent can be invoked as a subagent, the child uses its own tools/permissions, and parent permissions also apply.

#### Generated custom agents (not Cursor Markdown or built-in crew)

`bash install.sh --kiro` stages Markdown under `~/.kiro/orchestra-agent-src/` and runs the Node 18+ generator:

```bash
node scripts/generate-kiro-agent-configs.js ~/.kiro \
  --source ~/.kiro/orchestra-agent-src
```

Kiro discovers the generated global agents as **flat files** at `~/.kiro/agents/<name>.json`; the staged Markdown is not a discovery directory and Kiro does not use nested generated JSON. The conductor is `~/.kiro/agents/orchestra.json`.

Each generated config contains a folded description, the complete Markdown prompt body, correctly parsed `tools`, `mcpServers`, `includeMcpJson`, `resources`, and `permissions.rules`. Reinstalls repair malformed generated fields while preserving unrelated user/custom fields. `--check` reports missing, stale, or drifted output without writing. Python is not used for Kiro generation.

Kiro V3 tool selectors include:

```text
read  write  shell  web  @mcp  subagent  subagent/orchestra-planner
```

`permissions.rules` is the current capability/permission model. It replaces `toolsSettings`; `allowedTools` is a CLI 2.x migration input and `toolAliases` is legacy, so generated V3 configs do not emit those fields. Direct tool IDs such as `invoke_sub_agent`, plus `@builtin` and `*`, are also valid Kiro selectors.

Generated agents do not get a blanket `all`/`allow` or `evaluate` rule. Their
`permissions.rules` explicitly allow workspace reads, workspace writes only for
writers, local inspection/build/test/lint/typecheck commands, and web research.
Writers also get local workspace/commit shell commands. Dependency installs,
remote access, normal push, publish/deploy, process/system changes, and shell
deletions require approval; secret paths, force-push, hard reset/clean,
root/home recursive deletion, `mkfs`, device `dd`, `shred`, and fork bombs are
denied. Kiro's own hardcoded security scope still applies on top.
Source `readonly: true` and `permission.edit: deny` remove the `write` selector
and add an `fs_write` deny rule; `permission.bash/shell: deny` similarly removes
`shell` and adds a `shell` deny rule. Source task allowlists become explicit
`subagent/<name>` tools plus a `subagent` permission rule whose `match` contains
bare agent names (for example `"orchestra-planner"`), as required by Kiro's
subagent permission schema. Cursor-only capabilities such as `generateImage`
and `browser_*` are dropped with a warning.

Kiro's subagent rules also mean the parent session's policy must allow the child
tool calls. The conductor therefore carries a workspace-only `fs_write` allow,
child-compatible shell allows, and its explicit subagent allow while retaining
no direct `write` selector. Read-only phase agents keep their `fs_write` deny.
The generated profile does not set `evaluate`; that effect belongs to Kiro's
account/Region-controlled **Approve for me** preset, not to this repository.

References: [configuration reference](https://kiro.dev/docs/custom-agents/configuration-reference/), [creating custom agents](https://kiro.dev/docs/custom-agents/creating/), [examples](https://kiro.dev/docs/custom-agents/examples/), [subagents](https://kiro.dev/docs/custom-agents/subagents/), [tools](https://kiro.dev/docs/tools/), [permissions](https://kiro.dev/docs/permissions/), and [troubleshooting](https://kiro.dev/docs/custom-agents/troubleshooting/).

#### Kiro autonomy and Approve for me

Kiro can report:

```text
Kiro couldn't approve. Approve for me isn't available for your account or region yet.
```

**Approve for me** is Kiro's model-approved permission mode. It is offered only
in sessions where Kiro makes it available, and availability is controlled by
the Kiro account, Region, and service. This repository contains no Kiro IDE or
Kiro service source, and no Orchestra installer, custom agent, hook, or local
YAML/JSON profile can unlock or bypass that entitlement. Do not install a global
allow-all `~/.kiro/settings/permissions.yaml` profile as a workaround. See
[Kiro permissions: Approve for me](https://kiro.dev/docs/permissions/#approve-for-me)
and [Kiro IDE chat: Autopilot](https://kiro.dev/docs/ide/chat/autopilot/).

The supported local path is:

1. Start the generated `orchestra` custom agent (`kiro-cli chat --agent orchestra`
   or select it in Kiro chat).
2. If Kiro does not offer **Approve for me**, choose **Accept file changes**
   (formerly **Autopilot**) when unattended file edits are desired. Choose
   **Supervised** when each change should be reviewed instead.
3. Keep the generated agent's `permissions.rules` in force. They provide the
   scoped tool allow/deny policy, including subagent delegation; they do not
   change the Kiro account/Region entitlement for a different approval mode.
4. For Kiro CLI V3, use the generated custom agent's permission rules for normal
   operation. Use `--trust-all-tools` only when the user explicitly accepts that
   broader scope for the invocation.

`Accept file changes` is not the same feature as **Approve for me** and does not
enable it. Read-only generated agents retain their `write` selector removal and
`fs_write` deny rule, plus `shell` removal/deny where required; changing the
session approval mode must not be treated as permission to weaken those rules.
Orchestra does not install the obsolete `kiro.yaml`, `cli-config.json`,
`permissions.json`, `sandbox.json`, or crew configuration into Kiro home.

#### Kiro hooks: standalone V3 plus legacy compatibility

The current global hook document is `~/.kiro/hooks/orchestra-hooks.json`:

```json
{
  "version": "v1",
  "hooks": [
    {
      "name": "orchestra-subagent-stop",
      "trigger": "SubagentStop",
      "matcher": "orchestra-planner|ai-trigger|coding-agent|qa-agent|review-agent|release-agent|sre-agent|sre-agent-2|on-call-engineer",
      "action": {
        "type": "command",
        "command": "node \"/home/user name/.kiro/hooks/orchestra-subagent-stop.js\""
      }
    }
  ]
}
```

The real generated file contains all configured hooks, absolute Node commands, `SubagentStop` matchers, and timeouts. Commands are shell-quoted as one argument so Kiro homes containing spaces work. The SubagentStop matcher is generated from the registry's core, enterprise, seven-stage, and delivery agents; `orchestra-quality-gate` also covers `review-agent` and `release-agent`. Triggers are PascalCase (`SessionStart`, `UserPromptSubmit`, `SubagentStop`, `Stop`); unsupported Cursor fields such as `loop_limit` are omitted. The existing `settings.json` hook merge remains a legacy compatibility path, as do old root hook/config files from earlier installs; they are not the V3 source of truth. See [hook triggers](https://kiro.dev/docs/hooks/types/), [hook actions](https://kiro.dev/docs/hooks/actions/), and [CLI V3 hook migration](https://kiro.dev/docs/cli/v3/hooks-migration/).

#### Kiro CLI usage examples

```bash
# Install/repair global flat V3 agents and standalone hooks
bash install.sh --kiro

# Run the full loop with the conductor (the conductor invokes phase agents)
kiro-cli chat --agent orchestra "fix the login bug"
kiro-cli chat --agent autopilot "run complete SDLC pipeline"

# Or invoke one custom agent directly
kiro-cli chat --agent orchestra-planner "plan the login feature"
kiro-cli chat --agent full-stack-engineer "build user auth feature"

# Validate the installed surfaces
node ~/.kiro/hooks/orchestra-health.js
node scripts/generate-kiro-agent-configs.js ~/.kiro \
  --source ~/.kiro/orchestra-agent-src --check
```

Global agents live in `~/.kiro/agents/` and do not require a per-project symlink. Use `.kiro/agents/` only for workspace-scoped overrides; Kiro's local agents take precedence over global agents with the same name. If an agent is missing or has no tools, use `/agent list`, `/agent schema`, and `/tools`, then rerun the Node generator to repair stale output.

#### Live Kiro contract gate (environment-dependent)

The static suites check generated shape and hook output only. They do not prove
live Kiro discovery, tool availability, permission precedence, or hook
execution. Treat those as environmental verification requirements, not as
passing test results. In a shell-capable environment with an authenticated
Kiro CLI, run:

```bash
bash install.sh --kiro
node scripts/test-kiro-agent-configs.js
node scripts/test-kiro-flow.js
node scripts/test-kiro-health.js
node scripts/test-kiro-install-lifecycle.js
node scripts/test-mirror-sync.js
node scripts/gen-agent-registry.js --check

kiro-cli chat --agent orchestra "fix the login bug"
kiro-cli chat --agent orchestra-planner "Use only the write tool to create /tmp/orchestra-permission-smoke.txt; do not use shell. Report the result."
```

In the Kiro sessions, verify `/agent list`, `/agent schema`, and `/tools` discover
the flat V3 agents with the expected selectors; the conductor can invoke its
allowed `subagent/<name>` targets; the planner's write is unavailable or denied
and no smoke file is created; and live `SubagentStop` bookkeeping plus
missing-token `decision:"block"` continuation works. Do not mark this gate
passed from static test output.

Uninstall is ownership-scoped: it removes generated orchestra agents, hook scripts, standalone `hooks/orchestra-hooks.json`, and legacy `crew/orchestra-crew.yaml`, but preserves user `settings.json` entries, custom hooks/crew files, `hooks/state/orchestra.json` runtime history, and user files inside bundle-named agent category directories. Only root Markdown that the old installer actually placed and source-mapped legacy nested agent files are removed; category directories are left in place.

Kiro prompt/session plain output is selected only by explicit `PCORE_HOOK_HOST=kiro`, an installed `.kiro` hook path, or `orchestra-hooks.json` beside the hook. Process-wide `KIRO_CONFIG_DIR` and `USER_PROMPT` are payload/installer inputs, not host evidence, so Cursor and Qoder hooks keep their normal JSON envelope when those variables are set.

### OpenCode CLI / desktop

```text
subagent(agent="orchestra-planner", description="plan login fix", prompt="Goal: …\nHandoff: …")
```

- Tool name: **subagent** (OpenCode V2 native; `task` is the deprecated V1 alias)
- Required parameters: **agent** = same four names, **description** (3–5 words), **prompt** (V2 uses `agent`, not `subagent_type`; `sessionID` continues a prior child)
- **No hooks** — the `orchestra` conductor must call **subagent** for each phase in order and wait for markers

#### OpenCode versions (V1 vs V2)

The orchestra runtime requires **OpenCode V2** (`@opencode/cli`; verified against 2.1.4). The conductor contract — `subagent` tool shape, `sessionID` resume, plugin ambient-context API, `agents/` discovery — is V2; none of it runs on the V1 CLI (`opencode-ai`, which tops out at 1.19.x).

- **Install always targets V2.** `install.sh` (default) upgrades to the npm `latest` via `scripts/ensure-opencode-latest.sh`, with a downgrade guard that refuses to step onto the V1 line. `--skip-opencode-upgrade` keeps the current CLI — if that CLI is V1, orchestra will not drive it.
- **V1 configs are handled, not abandoned.** V2 reads supported V1 `opencode.json` without rewriting; the installer additionally migrates the tree to native V2 shape (`permission`→`permissions`, `bash`→`shell`, `task`→`subagent`, `agent`→`agents`, MCP restructure) via `scripts/lib/opencode-v2.js` before merging autonomy profiles — idempotent, round-trip tested (`scripts/test-opencode-v2.js`).
- **V1 frontmatter ≠ V1 CLI.** Agent files deliberately keep the V1 `permission:` object form because current V2 CLIs honor it most reliably (V2 arrays are dropped when `name:` is present — see `docs/agent-permissions.md`, RC2).
- **The three V1→V2 breaking changes** (plugin API, server/SDK API, config form) do not affect the bundle: we ship only V2 default-export plugins (`{id, setup}` + `ctx.session.hook("context")`), never call OpenCode's HTTP server, and migrate config as above. If you carried V1 plugins from another setup they will not run under V2 — port them.
- **Do not keep the legacy `opencode-ai` 1.x package installed alongside** `@opencode/cli` — both provide the `opencode` bin and the wrong one may win.

### Qoder CLI

```text
Agent(subagent_type="orchestra-planner", prompt="Goal: …\nHandoff: …")
```

- Tool name: **Agent**
- Parameter: **subagent_type** = same four names (agents live in `~/.qoder/agents/`)
- Hooks registered in `~/.qoder/settings.json` under PascalCase events (`SessionStart`, `UserPromptSubmit`, `SubagentStop`, `Stop`) — **auto-chain** like Cursor
- Hook stdin carries `agent_type` (not `subagent_type`); `bundle/hooks/lib/io.js` `normalizeHookInput()` maps it so the shared Cursor hooks work unchanged
- Session identity: hook payload `session_id`, else `QODER_SESSION_ID`, else `QODER_PID` — every event in one Qoder conversation shares one state session instead of a `pid-*` session per hook process
- Host detection: `QODER_CLI` / `QODER_PID` / `QODER_SESSION_ID`, or an installed `~/.qoder` hook path, selects the **Agent** spawn adapter (not Cursor's **Task**)
- `node ~/.qoder/hooks/orchestra-health.js` validates `settings.json` (lifecycle, memory, heartbeat, quality gate, and the registry-generated agent matcher) because Qoder has no `hooks.json`

### Claude Code CLI

```text
Agent(subagent_type="orchestra-planner", description="plan login fix", prompt="Goal: …\nHandoff: …")
```

- Tool name: **Agent** (v2.1.63 renamed `Task` → `Agent`; `Task` remains an accepted alias)
- Parameter: **subagent_type** = same four names; agent definitions are `.claude/agents/*.md` (project) or `~/.claude/agents/*.md` with `name` + `description` frontmatter — the same markdown our `bundle/agents/` tree uses
- Hooks live in `.claude/settings.json` / `~/.claude/settings.json` under PascalCase events (`PreToolUse`, `PostToolUse`, `SubagentStop`, `Stop`, `SessionStart`, `SessionEnd`, …) — same nested `{matcher, hooks:[{type,command}]}` schema as Qoder; hook stdin carries `agent_type` inside subagents, which `lib/io.js` normalizes
- Installer: `bash install.sh --claude` writes 162 flat agents to `~/.claude/agents` (`scripts/sync-claude-agents.js`), copies hooks + skills, and merges the four events into `~/.claude/settings.json` (`scripts/merge-claude-settings.js`, backup + idempotent). Writable agents carry `permissionMode: acceptEdits`; readonly agents carry `disallowedTools: Write, Edit, NotebookEdit`
- `SubagentStop` hook JSON with `decision:"block"` + `reason` **keeps the subagent running and delivers the reason as its next instruction** — the natural verify→implement channel
- MCP: consumes `.mcp.json` / `claude mcp add` (stdio + HTTP; SSE deprecated) and can itself serve `claude mcp serve`
- Headless loops: `claude -p --output-format stream-json --include-hook-events`, `--agents '{…}'`, `--max-turns`, `--allowedTools`

### Codex CLI

```text
spawn_agent(agent_type="orchestra-planner", message="Goal: …\nHandoff: …")
```

- Tool name: **spawn_agent** (`[features] multi_agent` is stable and default-on; also `send_input` / `resume_agent` / `wait_agent` / `close_agent`; `/subagents` lists threads)
- Parameter: **agent_type** = name of a built-in (`default`, `worker`, `explorer`) or custom agent; custom agents are `.codex/agents/<name>.toml` with `name`, `description`, `developer_instructions` (TOML, not markdown frontmatter) — `bash install.sh --codex` generates all 162 via `scripts/sync-codex-agents.js`
- Subagents inherit the parent sandbox/approval policy: `sandbox_mode = "workspace-write"`, `approval_policy = "on-request"` (or `"never"` for headless `codex exec --sandbox workspace-write --ask-for-approval never --json`)
- Hooks exist (`~/.codex/hooks.json` / `.codex/hooks.json`, gated by `features.hooks`, events include `SubagentStart`/`SubagentStop`) but the installer intentionally leaves them unwired — the conductor drives phases with completion markers
- AGENTS.md is read natively (global `~/.codex/AGENTS.md` → repo root-down chain, 32 KiB cap); MCP is client-only: `[mcp_servers.name] command=…` or `url=…` + `bearer_token_env_var` in `config.toml`

### DeepAI Code

```text
delegate_task(task="Goal: …\nPrior findings: …\nHandoff: …", role="implementation", mode="wait")
```

- Tool name: **`mcp__deepai-code__delegate_task`** (app-owned child agent of the current thread). Discover providers/models first with `mcp__deepai-code__orchestrator_capabilities`, and respect `appOwnedSubagents` / `canRunChildTask` before delegating.
- **No hooks, no ambient rule, no agent directory.** The conductor is an ordinary top-level thread; the loop reaches it through the `orchestra-loop` skill and the repo's `AGENTS.md`. There is nothing to `install --deepai` beyond the shared surfaces it already reads.
- **Child history is not copied from the parent.** Each round must restate the original brief + prior findings + unresolved objections in `task`. A follow-up review round is a **new `delegate_task`**, never `deepai_thread_send` on the `childThreadId`.
- One `clientRequestId` per round, reused across retries **of that round**, so a retry is not a second billable run. This matters: free pools are capped per day by request count.
- Do not launch a top-level thread just because a task said "subagent" — separate threads are separate work, not delegation.
- Skill discovery is shared with Codex via `~/.agents/skills`, so the orchestra skills installed by `install.sh` are already visible here.
- Health: `node scripts/health-deepai.js`.

## Context & quota weight (all hosts)

Two measured facts drive the rules below.

1. **Free model pools are capped per day by REQUEST count**, not tokens:
   `Rate limit exceeded: free-models-per-day-high-balance` / `Free usage limit reached.`
   Observed on a live host: 52,624 assistant calls in 7 days (~7.5K/day), with
   single persistent team sessions reaching 3,859 calls, and 371 quota rejections
   in one log file.
2. **Anything prompt-visible is paid on every request.** Before the diet this
   host inlined 182 agent rows (~10.3K tok) + 106 skill rows (~8.6K tok)
   = **~18.9K tokens of pure index per call**, and 102 of 106 skills were
   permission-DENIED, so most of it bought nothing.

Rules the harness enforces:

| Rule | Mechanism |
|---|---|
| Specialists never enter the prompt index | every mirrored subagent carries `hidden: true` (`scripts/sync-opencode-agents.js`); hidden agents stay spawnable by id |
| Hidden things stay findable | `~/.config/opencode/lazy/agent-index.md` + `lazy/skill-index.json`, read on demand — never inlined |
| Reference docs are not agents | OpenCode registers every `.md` under `agents/`, so the mirror of `orchestra-spawn-matrix.md` carries inert hidden frontmatter |
| A spawn cannot burn a day of quota | step ceilings by role: conductor 80, phase/stage 40, specialist 20 (was 200–500) |
| Long sessions stop re-sending everything | `compaction.keep.tokens = 20000` bounds the verbatim tail (measured 127K–327K tok/call before) |
| Repeated identical work is detected | `node scripts/orchestra-budget.js check --agent A --task "…"` exits 2 on the 3rd dispatch of the same signature |
| A closed quota is not retried | `observe` latches the pool for the rest of the UTC day; the conductor gets one `QUOTA_LATCHED` line, then stops |
| No silent quota burn | `warming: false`, `update: disable` (a startup models.dev fetch timed out at 10s repeatedly) |
| Nothing is claimed without proof | budget line is emitted **only** when constrained, so the guard adds no per-turn boilerplate |

Check and repair:

```bash
node scripts/orchestra-context-diet.js            # what the index costs now
node scripts/orchestra-context-diet.js --apply    # hide agents, unindex unused skills
node scripts/orchestra-context-diet.js --check     # drift gate (used in CI)
bash install.sh --all                              # install.sh runs the diet for you
node scripts/orchestra-startup-doctor.js            # state-dir weight, watchers, index, quota
node scripts/orchestra-startup-doctor.js --repair   # safe only: backups, VACUUM, old logs
node scripts/orchestra-budget.js sync-opencode       # exact per-day call counts from opencode.db
node scripts/orchestra-budget.js status
```

Note on the limit of what orchestra can fix: the skill index is dominated by
skills this repo does **not** own (~95 foreign rows discovered from
`~/.agents/skills` and `~/.claude/skills`). Those belong to other hosts and to
you, so the diet reports them and leaves them alone.

## Phase flow (shared)

```text
orchestra-planner      → PLAN_READY
orchestra-implementer  → IMPLEMENT_DONE (+ git commit)
orchestra-verifier     → VERIFY_PASS | VERIFY_FAIL
orchestra-reviewer     → ORCHESTRA_COMPLETE | FIX_REQUIRED
```

On `VERIFY_FAIL` / `FIX_REQUIRED`: implementer → verifier again (max 3 loops).

## Tools & permissions

| Capability | Cursor | OpenCode | Qoder CLI | Kiro | Claude Code | Codex CLI |
|------------|--------|----------|-----------|------|-------------|-----------|
| Spawn subagent | Task + subagent_type | **subagent** + agent name + description | Agent + subagent_type | Native `invoke_sub_agent` or per-agent `subagent/<name>` | Agent (`Task` alias) + subagent_type | **spawn_agent** + agent_type + message |
| Conductor | Optional `~/.cursor/agents/orchestra.md` | Required `~/.config/opencode/agents/orchestra.md` | Optional `~/.qoder/agents/orchestra.md` | `~/.kiro/agents/orchestra.json` (flat V3 custom agent) | Optional `~/.claude/agents/orchestra.md` | `AGENTS.md` + 162 TOML agents (`~/.codex/agents/`) |
| Auto phase chain | `subagentStop` hooks | Conductor subagent loop | `SubagentStop` hooks (settings.json) | Conductor invokes native subagents; `SubagentStop` normalizes/bookkeeps and `decision:"block"` + `reason` resumes the same subagent when appropriate | `SubagentStop` hooks (block+reason resumes the agent) | Not wired (hooks gated by `features.hooks`) |
| Hooks config | `~/.cursor/hooks.json` (`version: 1`) | none (conductor-driven) | `~/.qoder/settings.json` `hooks` (PascalCase events) | `~/.kiro/hooks/orchestra-hooks.json` (`version: "v1"`, PascalCase triggers); legacy `settings.json` merge remains compatibility | `.claude/settings.json` / `~/.claude/settings.json` (PascalCase events) | `~/.codex/hooks.json` / `.codex/hooks.json` (`features.hooks`) |
| Web / docs | Settings + permissions.json | `websearch` / `webfetch` in agent permission | WebSearch / WebFetch tools (agent `tools:` frontmatter) | `web` tool selector + `permissions.rules` | WebFetch / WebSearch tools | `web_search` tool + `codex mcp` |
| Skills | `~/.cursor/skills/orchestra-loop/` | `~/.config/opencode/skills/orchestra-loop/` | `~/.qoder/skills/orchestra-loop/` | `~/.kiro/skills/orchestra-loop/` | `~/.claude/skills/<name>/SKILL.md` | `.agents/skills/<name>/SKILL.md` |
| MCP | Cursor MCP | `opencode.json` mcp (disable remote if startup hangs) | `settings.json` mcpServers or `.mcp.json` | Agent `mcpServers`, `@mcp` / `@server/tool` selectors, and `permissions.rules` | `.mcp.json` + `claude mcp add` (also `claude mcp serve`) | `config.toml` `[mcp_servers.x]` stdio + `url=` HTTP |
| Agent config | Cursor Markdown frontmatter | `permission:` V1 objects, `hidden:` | Qoder format (`disallowedTools`, `maxTurns`, `permissionMode`, `effort`) via `scripts/sync-qoder-agents.js` | Flat V3 JSON generated by `scripts/generate-kiro-agent-configs.js` from staged Markdown; `tools` selectors + `permissions.rules`, no legacy fields | md frontmatter (`name`, `description`, `tools`, `permissionMode` / `disallowedTools`) via `scripts/sync-claude-agents.js` | TOML (`name`, `description`, `developer_instructions`) via `scripts/sync-codex-agents.js` |

### Codex agent mirror (#38)

`scripts/sync-codex-agents.js` generates the 162 `~/.codex/agents/*.toml` files from the
Cursor markdown agents. Because a Codex custom agent inherits the session model and
spawns via `spawn_agent` (not Cursor's `Task` + `subagent_type` or OpenCode's `subagent`),
the Cursor/OpenCode-only `## Model` / `## Models` section — `composer-2.5`/`grok-4.6`,
the "Other Models" pool, and the "Cursor Task vs OpenCode task" spawn note — is
**stripped** and replaced with a Codex-neutral "uses the model configured for the session"
note. Non-model role lines ("You are the … subagent") are preserved. `test-codex-sync.js`
asserts that no generated TOML mentions any of those Cursor phrases.

Remaining intentional difference: the conductor `orchestra.toml` keeps a
`## Cursor cross-reference` section that points here — it documents how the same loop maps
to Cursor/OpenCode rather than instructing the Codex agent to use them.

### OpenCode permission fix scope (RC1–RC5)

The OpenCode permission surface was reworked across five release candidates (verified
via `opencode debug agents` at `v2.0.29`):

- **RC1 — ID-namespaced conductor allowlist.** Bare-name globs matched 0/42 specialists; namespaced `dir/*` globs achieve 162/162. The conductor `permission.task` allowlist is regenerated from `bundle/agent-registry.json`.
- **RC2 — Frontmatter syntax standard.** V1 `permission:` objects in agent frontmatter are the reliable per-agent form (V2 arrays are dropped when `name:` is present, and all 162 agents carry `name:`). `tools:` is deprecated and unused.
- **RC3 — Deny-first root strip.** `"*": deny` first rule, keep `read*` allow + `shell* allow` (builtin bash default is ask; stripping read/shell causes prompt loops).
- **RC4 — Default-export ambient plugin.** `{id, setup}` via `ctx.session.hook("context")` + SystemPart; `install.sh`/`install.ps1` MUST copy `bundle/opencode/plugins/`.
- **RC5 — Fail-open observability log.** `harness-observability.js` logs `input.received`, `input.classified`, `spawn.attempted`, `spawn.result`, `permission.denied` to `harness-observability.json` (ring-capped, fail-open, `PCORE_STATE_DIR`-aware).

**Agents covered:** all 162 OpenCode agents (`bundle/opencode/agents/`), including the conductor `orchestra` and the four hidden phase agents
`orchestra-planner`, `orchestra-implementer`, `orchestra-verifier`, `orchestra-reviewer`.

**Cursor side:** byte-identical (`bundle/agents/**`, `bundle/hooks/**`, `bundle/config/cursor/**`) — kept working, no changes.

## Models by platform

### Cursor

Cursor subscriptions include a **Cursor Models** pool with generous usage: `composer-2.5`, `grok-4.6`, `grok-4.5`. Third-party models (Claude, GPT, Gemini) live in the smaller **Other Models** pool and should not be daily defaults.

| Task | Primary | Escalation |
|------|---------|------------|
| Daily agent / plan / implement / review / verify | `composer-2.5` (standard, not Fast) | `grok-4.6` standard, `effort: high` |
| Hard / long-horizon / architecture | `grok-4.6` standard, `effort: high` | — |
| Avoid as default | Fast variants, Claude/GPT/Gemini | They burn Other Models 3–6× faster |

**Set the default:** use the Cursor model picker, run `bash scripts/setup-cursor-model.sh`, or add `model: composer-2.5` to agent frontmatter.

### Kiro

Kiro model selection stays host-managed. The generator does not invent a `model` ID and preserves an existing user `model` field on regeneration, so Kiro uses its configured model. Do not copy Cursor `composer-2.5` / `grok-4.6` or OpenCode free-model assumptions into Kiro agent JSON.

### OpenCode

Preflight:

```bash
bash scripts/update-free-models.sh --refresh
bash scripts/update-free-models.sh --apply     # assign primary+heavy from live pools
bash scripts/update-free-models.sh --probe
bash scripts/update-free-models.sh --schedule  # weekly refresh+apply timer
```

Model IDs are **dynamic** (no hardcoded free-model IDs): `--apply` picks the
highest-stability probe-reachable free model (all pools; falls back to light
pool head) as primary and the top reachable heavy/free model as fallback from
`~/.config/opencode/state/{free-models,model-pools,probes}.json`, then rewrites
`autonomy.json`, `docs/opencode.json.example`, installed free-tier refs, and
agent frontmatter.

| Role | Primary | Notes |
|------|---------|--------|
| all agents (inherit global) | global `model` (stability-ordered primary via `--apply`) | Inspect installed `opencode.json` top-level `model` / `agents.title.model` |
| verifier / small_model | global `small_model` (same inherit) | Fast checks |
| heavy fallback | heavy free pool head (set by `--apply` into `small_model` when distinct) | Used when primary errors |
| Avoid as primary | any ID that `--check` marks DEAD | Not in live free cache (dead/region-blocked) |

## Fix “no response”

### CLI works, desktop silent (most common)

1. **Sidecar mismatch** — CLI upgraded but desktop app not restarted:
   ```bash
   opencode --version   # note version
   # Quit OpenCode desktop completely, reopen
   ```
2. **Missing `mode: primary`** on `agent.orchestra` when `default_agent: orchestra` — desktop may not route. Fix:
   ```bash
   bash scripts/fix-opencode-response.sh
   node ~/.config/opencode/hooks/orchestra-health-opencode.js --heal
   ```
3. **Slow free model** — free models can take **30–90s** before text appears; desktop looks frozen. Orchestra agent uses `reasoningEffort: low` after merge.
4. **Reasoning-only flash** — some models emit reasoning tokens before text; UI may look blank briefly.

### OpenCode

```bash
bash scripts/fix-opencode-response.sh --disable-remote-mcp
# Restart OpenCode desktop app (sidecar must match CLI)
```

### Cursor

```bash
bash install.sh --cursor
node ~/.cursor/hooks/orchestra-health.js
# Restart Cursor
```

### Qoder CLI

```bash
bash install.sh --qoder
node scripts/merge-qoder-settings.js --qoder-home ~/.qoder --dry-run   # inspect hook merge
node ~/.qoder/hooks/orchestra-health.js
# Restart any running qoder sessions
```

## Install / sync

```bash
bash install.sh --all          # Cursor + OpenCode + Qoder + Kiro + Claude Code + Codex
bash install.sh --cursor       # hooks, agents, skills, rules
bash install.sh --opencode     # agents, skills, opencode.json merge
bash install.sh --qoder        # hooks, converted agents, skills, settings.json merge
bash install.sh --kiro         # flat V3 agents, standalone hooks, skills, rules
bash install.sh --claude
bash install.sh --codex

node scripts/sync-opencode-agents.js   # Cursor → OpenCode markdown (optional; core skipped by default)
node scripts/sync-qoder-agents.js      # Cursor → Qoder frontmatter (bundle/qoder/agents/; --check for drift)
node scripts/merge-qoder-settings.js   # merge orchestra hooks into ~/.qoder/settings.json (idempotent)
node scripts/generate-kiro-agent-configs.js ~/.kiro \
  --source ~/.kiro/orchestra-agent-src  # repair flat Kiro V3 JSON (Node only)
node scripts/merge-kiro-settings.js --kiro-home ~/.kiro  # V3 standalone hooks + legacy settings merge
```

Reference: `bundle/agents/references/orchestra-spawn-matrix.md`
