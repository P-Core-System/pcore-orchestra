# P-Core Orchestra — orchestra notes

## Repo type: single-repo

This is a **single repository** (not a monorepo). All source lives under `bundle/`, `scripts/`, `docs/`, `templates/`. Scope all reads and globs to this repo root only — do not scan sibling directories under `pcore/`.

## Performance scoping rules

- **Never glob `**/` from a parent directory** — it triggers scans of thousands of files across sibling projects.
- Use project-relative paths: `AGENTS.md`, `context/*.md`, `bundle/**/*.js` — not `**/AGENTS.md`.
- This repo has `.ignore`, `.cursorignore`, and `.gitignore` that exclude `node_modules/`, `templates/**/node_modules/`, and skill bundle copies. Respect them.
- When searching, use `rg` (respects `.ignore`) — not bare `find` or `grep -r`.
- Read only the files you need for the current task; do not dump-read directories.



## Agent Tool Access — Full Permissions (No Readonly Limits)

All agents in this repo have **full tool access**:

| Tool | Access | Purpose |
|------|--------|---------|
| Read | ✅ Full | Read any file in the repo |
| Write | ✅ Full | Create and edit any file in the repo |
| Shell/Bash | ✅ Full | Run any command (git, install.sh, tests, deploy scripts) |
| Web Search | ✅ Full | Search the web for documentation, references, solutions |
| Web Fetch | ✅ Full | Fetch content from URLs |
| Subagent | ✅ Full | Spawn specialist agents (planner, implementer, verifier, reviewer) |

No agent is limited to readonly. All agents can read, write, execute, search, and fetch as needed to complete tasks autonomously.

Core orchestra agents with full tool access:
- **orchestra-planner**: read, write, bash, web search, web fetch, subagent
- **orchestra-implementer**: read, write, bash, web search, web fetch, subagent
- **orchestra-verifier**: read, write, bash, web search, web fetch, subagent
- **orchestra-reviewer**: read, write, bash, web search, web fetch, subagent



## 7-Phase SDLC — Full Autonomous Loop

All agents have **full tool access** (not readonly):

| Tool | Access |
|------|--------|
| Read | ✅ Full |
| Write | ✅ Full |
| Shell/Bash | ✅ Full |
| Web Search | ✅ Full |
| Web Fetch | ✅ Full |
| Subagent | ✅ Full |

### 7-Phase SDLC Loop (PLAN → DESIGN → BUILD → TEST → REVIEW → DEPLOY → OPERATE)

| Phase | Agents | Tools |
|-------|--------|-------|
| PLAN | ai-trigger, product-owner, architect | read, write, bash, web_search, web_fetch, subagent |
| DESIGN | architect, tech-lead | read, write, bash, web_search, web_fetch, subagent |
| DESIGN (Design First) | PRD → Draft UI → visual + flow confirmation → code; no implementation before UI sign-off | read, write, bash, web_search, web_fetch, subagent |
| BUILD | coding-agent, engineer | read, write, bash, web_search, web_fetch, subagent |
| TEST | qa-agent, auto-retry | read, write, bash, web_search, web_fetch, subagent |
| REVIEW | review-agent | read, write, bash, web_search, web_fetch, subagent |
| DEPLOY | release-agent, release-manager | read, write, bash, web_search, web_fetch, subagent |
| OPERATE | sre-agent, sre-agent-2, on-call-engineer | read, write, bash, web_search, web_fetch, subagent |

No agent is limited to readonly. All 14 SDLC agents can read, write, execute, search, and fetch autonomously.

Orchestration loop: PLAN → DESIGN → BUILD → TEST → REVIEW → DEPLOY → OPERATE (strict order, no skipping).
Each phase gate must pass before the next phase starts.

## Design First — PRD → Draft UI → confirm → code

Orchestra follows a **Design First** approach. The DESIGN phase is not system design alone — it is:

1. **PRD** — product-owner writes the requirement and acceptance criteria (scope approved before any design work).
2. **Draft UI** — a clickable UI draft / prototype is drawn for the affected screens (layout, flow, design tokens, color system, reusable components).
3. **Visual + flow confirmation** — the user views the draft, walks the flow, and confirms it matches intent. Documents alone cannot show whether a screen feels right.
4. **Only then code** — BUILD starts only after the draft is confirmed. No implementation code is written before confirmation.

Why: a written layout is not a rendered layout. Finding a wrong flow after coding means rewrite, rewrite, rewrite. A confirmed draft gives the implementer a fixed target instead of a guessing game. Design tokens, color system, and reusable components must be defined before components are built — agents cannot guess them consistently.

PRDs and context docs still capture requirements, constraints, business rules, and edge cases. They complement the UI draft; they do not replace it.

```mermaid
flowchart TD
    A[PRD + requirements] --> B[UI draft / clickable prototype]
    B --> C{Confirmed?}
    C -- No --> B
    C -- Yes --> D[Design tokens + component spec]
    D --> E[Agent writes code]
    E --> F[Test against confirmed draft]
```

## Application building context

Read the following files in order before implementing or making architectural decisions:

0. `context/harness-scaffold-loop.md` — agent architecture hierarchy (harness, scaffold, loop)
1. `context/project-overview.md` — product definition, goals, features, scope
2. `context/architecture.md` — system structure, boundaries, storage, system design & infrastructure, invariants
3. `context/code-standards.md` — Node hook scripts, agent markdown, install conventions
4. `context/ui-context.md` — Studio dashboard UI + docs presentation tokens; skip unless editing Studio, README, or docs
5. `context/ai-workflow-rules.md` — scoping, doc sync, verification, six-file integration
6. `context/progress-tracker.md` — current phase, completed work, next steps

Update `context/progress-tracker.md` after each meaningful implementation change. If architecture or scope changes, update the relevant context file before continuing.

## Layout

| Path | Role |
|------|------|
| `bundle/` | Source payload installed to `~/.cursor/`, `~/.config/opencode/`, and `~/.qoder/` |
| `bundle/hooks/` | Hook source of truth — installed to `~/.cursor/` and `~/.qoder/` (8 commands + `lib/`) |
| `bundle/agents/` | P-Core Orchestra agent definitions — source of truth, mirrored to OpenCode |
| `bundle/agent-registry.json` | Generated SSOT (v2): agents, hook agents, capability allowlists, conductor task allowlist; regenerate via `scripts/gen-agent-registry.js` |
| `bundle/skills/` | Cursor skills — orchestra-loop + intake/verify + UI (ui-ux-pro-max, brand, design-system, ui-styling, web-design-master) + Cloudflare skills |
| `bundle/skills-cursor/` | Cursor built-in skills (babysit, canvas, loop, review, shell, sdk, etc.) |
| `bundle/rules/orchestra-loop.mdc` | Cursor always-on rule |
| `bundle/opencode/` | OpenCode agents, skills, ambient plugin, health check, state |
| `bundle/opencode/agents/` | OpenCode orchestra subagent definitions |
| `bundle/opencode/skills/` | OpenCode skills — mirrors Cursor (orchestra + UI + Cloudflare) |
| `bundle/opencode/hooks/` | Byte-identical hook mirror + OpenCode health check (invoked by the conductor) |
| `bundle/opencode/state/` | Default shared state file |
| `bundle/qoder/agents/` | Qoder CLI agent definitions (converted frontmatter; generated by `scripts/sync-qoder-agents.js`) |
| `bundle/config/cursor/` | CLI autonomy patch, `permissions.json`, `sandbox.json` (merged on install) |
| `bundle/config/opencode/` | OpenCode autonomy profile (permission + agents; MCP preserved) |
| `scripts/merge-autonomy-config.js` | Merges autonomy + token profile into `~/.cursor` + `~/.config/opencode` during install |
| `scripts/lib/context-budget.js` | Index SSOT: visible-agent allowlist, `INDEXED_SKILLS`, role step caps, flat-name dedupe, index cost report |
| `scripts/orchestra-context-diet.js` | Hide agents / lazy-index unused skills / neutralize doc-as-agent; `--check` is the CI gate |
| `bundle/hooks/lib/request-budget.js` | Per-day free-model request ledger: quota latch + duplicate-work guard (mirrored) |
| `scripts/orchestra-budget.js` | Budget CLI: `status` / `charge` / `observe` / `check` / `sync-opencode` (reads `opencode.db`) |
| `scripts/orchestra-startup-doctor.js` | Startup **weight** diagnostics + safe `--repair` (state dirs, inotify, index, backups) |
| `scripts/health-deepai.js` | DeepAI Code host health (shared skills, state, matrix, lazy catalogs) |
| `scripts/merge-qoder-settings.js` | Merges orchestra hooks into `~/.qoder/settings.json` (PascalCase events; idempotent) |
| `scripts/sync-qoder-agents.js` | Cursor → Qoder agent frontmatter conversion (`--check` for drift) |
| `scripts/enrich-agent-capabilities.js` | Writes explicit `tools:` allowlists from the readonly policy (`--check` drift gate) |
| `project-bridge/` | Per-repo `.cursor` bridge to global hooks |
| `templates/context/` | Blank six-file context templates (JavaScript Mastery methodology) |
| `templates/AGENTS.md` | Entry-point template for target projects |
| `scripts/init-context.sh` | Bootstrap `context/` + `AGENTS.md` in any repo |
| `install.sh` / `install.ps1` | Install bundle to global `~/.cursor/` + `~/.config/opencode/` + `~/.qoder/` |

## Commands

```bash
# Install orchestra globally (Cursor + OpenCode + Qoder + Claude Code + Codex + DeepAI Code)
# Merges Cursor CLI/permissions/sandbox + OpenCode autonomy (MCP preserved) + Qoder/Claude settings.json hooks
bash install.sh
bash install.sh --all        # all five installer hosts (default); DeepAI Code needs no installer flag — see docs/orchestra-cross-platform.md
bash install.sh --cursor     # Cursor only
bash install.sh --opencode   # OpenCode only
bash install.sh --qoder      # Qoder CLI only
bash install.sh --claude     # Claude Code only
bash install.sh --codex      # Codex CLI only
bash install.sh --project    # + project bridge in cwd
bash install.sh --dry-run    # preview without changes
bash install.sh --uninstall  # remove Orchestra files from selected hosts + restore merged config

# Context diet (what the per-request prompt index costs; keep it lean)
node scripts/orchestra-context-diet.js                 # report
node scripts/orchestra-context-diet.js --apply         # hide agents, lazy-index skills
node scripts/orchestra-context-diet.js --check         # CI drift gate
node scripts/orchestra-context-diet.js --restore       # undo skill moves

# Free-model quota (limited per DAY by REQUEST count, not tokens)
node scripts/orchestra-budget.js sync-opencode         # exact per-day counts from opencode.db
node scripts/orchestra-budget.js status
node scripts/orchestra-budget.js check --agent A --task "same brief"   # exit 2 = duplicate work

# Startup weight (state dirs, watchers, index cost; --repair = safe ops only)
node scripts/orchestra-startup-doctor.js
node scripts/orchestra-startup-doctor.js --repair

# Health (DeepAI Code — no hooks/agents to install; checks shared surfaces)
node scripts/health-deepai.js

# Pin cheap Cursor model default (Composer 2.5 standard)
bash scripts/setup-cursor-model.sh

# Validate OpenCode free models (config + all agent frontmatter)
bash scripts/update-free-models.sh --check
bash scripts/update-free-models.sh --refresh  # refetch list first
bash scripts/update-free-models.sh --refresh --apply  # dynamic primary+heavy from live pools
bash scripts/update-free-models.sh --pools    # print frontend/heavy/light pools
bash scripts/update-free-models.sh --schedule # weekly timer (systemd; cron fallback)

# Autonomy merge only (no full bundle copy)
node scripts/merge-autonomy-config.js --all

# Bootstrap six-file context in a project (orchestra-aware)
bash scripts/init-context.sh /path/to/your-project
bash scripts/init-context.sh /path/to/your-project --bridge

# Health / control (Cursor)
node ~/.cursor/hooks/orchestra-health.js
node ~/.cursor/hooks/orchestra-enable.js status
node ~/.cursor/hooks/orchestra-enable.js tokens

# Health (OpenCode)
node ~/.config/opencode/hooks/orchestra-health-opencode.js

# Health (Qoder) — shared Cursor hooks; settings.json events
node ~/.qoder/hooks/orchestra-health.js
```

## Six-file context + orchestra

Projects with a `context/` folder (six files) get automatic context injection at session start and when orchestra activates. The planner reads all six files before planning; implementer follows `code-standards.md` and `architecture.md` invariants; verifier checks against spec/progress-tracker; reviewer confirms doc sync per `ai-workflow-rules.md`.

Bootstrap templates: `bash scripts/init-context.sh <project-dir>`

## OpenCode integration

OpenCode uses a skill- and plugin-driven approach instead of a hooks config:

- **Ambient plugin** `bundle/opencode/plugins/orchestra-ambient.js` (default export `{ id, setup }`) appends the orchestra policy to each session's system prompt so any agent runs the loop; a plugin failure can never break session start

- **Config is native V2** (`agents`, `permissions[]`, `providers`, `snapshots`,
  `mcp.servers`, `compaction.buffer` + `compaction.keep.tokens`) — `bundle/config/opencode/autonomy.json`
  ships V2; `scripts/lib/opencode-v2.js` migrates any legacy V1 config in
  place during install/merge (behavior-preserving; oracle-tested via
  `opencode debug config` in `scripts/test-opencode-v2.js`)
- **Agents** are markdown files in `~/.config/opencode/agents/`, and every
  subagent mirror carries `hidden: true`. This is load-bearing, not cosmetic:
  OpenCode inlines the name+description of every non-hidden agent and every
  discovered skill into **every request**. Unhidden, the specialist tree cost
  ~18.9K tokens per call on this host, most of it for permission-denied
  capability. Hidden agents stay spawnable by their **path-qualified id**
  (`07-red-team/red-team-operator`); discovery of hidden capability lives in
  `~/.config/opencode/lazy/agent-index.md` + `lazy/skill-index.json`, read on
  demand and never inlined. `scripts/sync-opencode-agents.js` generates the
  flag — a hand-maintained mirror without it re-inflates every session.
- **Steps are the quota dial.** Free pools are capped per day by request count,
  so role ceilings are 80 (conductor) / 40 (phase + 7-stage) / 20 (specialist),
  declared in the SSOT agent files and enforced by `clampSteps`
  (`scripts/lib/context-budget.js`). Never raise one to "fix" a timeout.
- **Conductor** `orchestra.md` is `default_agent`; phase agents are `hidden: true`
- **Spawn:** OpenCode **`subagent`** tool (V1 name: `task`) + agent name (not
  Cursor **`Task`** + `subagent_type`)
- **Skills** at `~/.config/opencode/skills/` — orchestra-loop + UI skills + Cloudflare
- **State** at `~/.config/opencode/hooks/state/orchestra.json`
- **External discovery** via symlinks under `~/.agents/skills/` (orchestra-loop, prompt-intake, verification-before-completion, ui-ux-pro-max, brand, design-system, ui-styling, web-design-master)

Cross-platform spawn matrix: `docs/orchestra-cross-platform.md`

The OpenCode agents mirror the Cursor agents but use OpenCode's frontmatter format (`mode: subagent` instead of `readonly: true`).

## Qoder CLI integration

Qoder reuses the Cursor hook scripts with a settings.json event surface:

- **Agents** at `~/.qoder/agents/` — converted frontmatter (`disallowedTools`, `maxTurns`, `permissionMode`, `effort`) generated by `scripts/sync-qoder-agents.js` from `bundle/agents/` into `bundle/qoder/agents/`; run `--check` in CI to catch drift
- **Spawn:** Qoder **`Agent`** tool + `subagent_type` (same parameter name as Cursor's `Task`)
- **Hooks** registered in `~/.qoder/settings.json` under PascalCase events (`SessionStart`, `UserPromptSubmit`, `SubagentStop`, `Stop`) by `scripts/merge-qoder-settings.js` (idempotent, backs up, preserves model/security/mcpServers)
- **Hook input shim:** Qoder stdin carries `agent_type`; `bundle/hooks/lib/io.js` `normalizeHookInput()` maps it to `subagent_type` so the shared hooks work unchanged
- **Skills** at `~/.qoder/skills/{name}/SKILL.md` — same layout as Cursor, copied as-is
- **State** at `~/.qoder/hooks/state/orchestra.json` (or `PCORE_STATE_DIR`)

Cross-platform spawn matrix: `docs/orchestra-cross-platform.md`

---

## NVIDIA Provider Proxy — Multi-Key Setup

Orchestra agents use the shared NVIDIA NIM proxy:

- **Listen**: `127.0.0.1:4310` (loopback only)
- **Upstream**: `https://integrate.api.nvidia.com`
- **Keys file**: `/var/lib/openbot/.config/secrets/nvidia-keys.txt` (hot-reloaded every 15s)
- **Service**: `openbot-nim-proxy.service` (User=openbot)
- **Multi-key rotation**: round-robin, 429 cooldown 45s, 401/403 cooldown 5min, 5xx patient retry
- **Docs**: `nim-proxy/NVIDIA-PROXY-PLATFORM-SETUP.md`

OpenCode configs route NVIDIA provider through the proxy:
`providers.nvidia.settings.baseURL = http://127.0.0.1:4310/v1`

