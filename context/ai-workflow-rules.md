# AI Workflow Rules

## Repo type detection

Before any task, determine the repo type:

- **Single-repo** — one project, one `package.json` / `composer.json` / `pyproject.toml` at root. Scope all reads to this repo root.
- **Monorepo** — multiple subprojects in subdirectories, each with its own `AGENTS.md` or `package.json`. **Never glob `**/` from the monorepo root** — it triggers scans of thousands of files. Work in one subproject at a time; read that subproject's `AGENTS.md` and `context/` individually.

If the workspace root has subdirectories with their own `AGENTS.md` files, treat it as a monorepo. Use `.ignore` / `.cursorignore` / `.gitignore` at the root to exclude heavy subtrees.

## Performance scoping

- Use `rg` (respects `.ignore`) for search — not bare `find` or `grep -r`.
- Read only the files needed for the current task — do not dump-read directories.
- Cap tool output: `tool_output.max_lines=300, max_bytes=12288` (already set via `applyTokenProfile`).
- For monorepos: open the subproject directory, not the root, when possible.
- **Monorepo `opencode.json` `instructions` scoping**: `NARROW_INSTRUCTIONS` uses `**/AGENTS.md` etc. which match every subproject. In large monorepos, this can still inflate tokens. Best practice: scope `instructions` per subproject (e.g., `subproject1/AGENTS.md`, `subproject2/AGENTS.md`) in each subproject's `opencode.json` rather than relying on root-level globs. The `BROAD_INSTRUCTION_GLOBS` denylist (`**/**`, `**/templates/**`, `**/context/**`) is enforced by `filterBroadInstructions()` to strip known token-inflating patterns. Watcher ignores and tool output caps already bound memory/CPU.

## Approach

Build this project incrementally using spec-driven workflow aligned with the **Six-File Context Methodology**. Context files define what orchestra is, how hooks fit together, and current progress. Orchestra subagents read target project `context/` when present before acting.

## Ordered improvement workflow

All routes apply the five-step algorithm in order: question requirements and identify accountable people, consider safe deletion, simplify, accelerate, then automate. The core planner and 7-stage PLAN agents record the decisions; the implementer keeps the order and reports evidence; the verifier and reviewer check actual execution. The existing phase chain, project invariants, safety controls and human approvals remain binding. The 10% add-back heuristic is not a deletion quota.

## Scoping rules

- Work on one concern per change: hooks, agents, install, or init-context — not all at once unless tightly coupled.
- Prefer small verifiable increments (health check passes after each hook change).
- Do not combine unrelated project bridges with agent prompt rewrites in one commit.
- **Conductor artifacts are durable, never /tmp**: plan/baseline/proof artifacts resolve via `plan-artifact.js` `resolveArtifactDir()` — `<workspace>/data/conductor` first, then `PCORE_ARTIFACT_DIR`, then the global state plans dir; a path under the OS temp dir is never returned (a `/tmp` wipe must not take conductor evidence with it).

## Repo-type scoping (single-repo vs monorepo)

**Single repo** (this repo, pcore-orchestra):
- Scope all reads and globs to this repo root.
- Use project-relative paths: `AGENTS.md`, `context/*.md`, `bundle/**/*.js` — not `**/AGENTS.md`.
- `.ignore` / `.cursorignore` / `.gitignore` at root exclude `node_modules/`, caches, and skill bundle copies. Respect them.

**Monorepo** (e.g., `pcore/` root containing 10 subprojects):
- Work in ONE subproject at a time. Read that subproject's `AGENTS.md` and `context/` individually.
- Never glob `**/` from the monorepo root — it scans 4,700+ files across subprojects.
- The monorepo root has `.ignore` / `.cursorignore` / `.gitignore` that exclude heavy subtrees (large sibling apps, `vendor/`, `node_modules/` — see `scripts/setup-repo-scoping.sh` output). Respect them.
- Use `rg` (respects `.ignore`) for search — not bare `find` or `grep -r`.
- Generate scoping files for any new repo: `bash scripts/setup-repo-scoping.sh /path/to/repo`.

## When to split work

Split if a change combines:

- Hook logic changes and new subagent behavior definitions.
- Install script changes and template content generation.
- Cross-repo pointer/config updates for a sibling project and standalone repo feature work (separate repos).

## Handling missing requirements

- Do not invent Cursor hook payload fields — inspect behavior or document assumptions in `progress-tracker.md`.
- If a target project lacks `context/`, orchestra still works; context injection is optional.
- Ambiguous product behavior: resolve in `project-overview.md` before implementing.

## Design First — PRD → Draft UI → confirm → code

Every orchestration that touches user-facing UI follows Design First:

1. **PRD** — product scope and acceptance criteria are approved (product-owner) before any design work.
2. **Draft UI** — a clickable UI draft is drawn for the affected screens: layout, user flow, design tokens, color system, and reusable components.
3. **Confirm** — the user views the draft, walks the flow, and signs off visually. A document cannot show whether a screen feels right.
4. **Code only after confirmation** — BUILD starts only once the draft is confirmed. No implementation code is written before UI sign-off.

Design tokens, color system, and reusable components are defined before components are built. Agents cannot guess them consistently, and code written before a confirmed flow is rewrite risk.

PRDs and context docs capture requirements, constraints, business rules, and edge cases. They complement — not replace — the UI draft.

## Protected files

Do not modify without explicit instruction:

- User's existing `~/.cursor/hooks.json` entries unrelated to orchestra (install merges only).
- User projects' filled `context/*.md` when running `init-context` (no `--force`).

## Keeping docs in sync

Update when implementation changes — **mandatory, not optional**:

| If you change... | Update this file |
|---|---|
| Hook scripts, lib modules | `context/architecture.md` (system boundaries) + `context/progress-tracker.md` |
| Agent prompts | `context/architecture.md` (agents section) + `context/progress-tracker.md` |
| Install scripts | `README.md` (commands) + `context/architecture.md` + `context/progress-tracker.md` |
| Templates | `templates/` content + `context/progress-tracker.md` |
| Scoping/ignore files | `context/ai-workflow-rules.md` (scoping rules) + `context/architecture.md` + `context/progress-tracker.md` |
| Code standards | `context/code-standards.md` + `context/progress-tracker.md` |
| Project scope/features | `context/project-overview.md` + `context/progress-tracker.md` |

**Rule:** A commit that changes code but doesn't update the relevant context file is incomplete. The reviewer MUST flag it.

**Progress-tracker format:** `- YYYY-MM-DD — Description. Files: \`path\`. Impact: what changed.`

## Six-file integration rules

1. `init-context` copies blanks from `templates/context/`; never copies this repo's filled `context/`.
2. Planner must read all six files (or note missing files) before `PLAN_READY`.
3. Implementer must respect `architecture.md` invariants and `code-standards.md` in the target project.
4. Verifier runs checks listed in target `ai-workflow-rules.md` when present.
5. Reviewer confirms `progress-tracker.md` update requirement before `ORCHESTRA_COMPLETE`.

## Git workflow rules

- **Only the implementer commits** — planner, verifier, reviewer are read-only.
- Commits follow `<type>(<scope>): <description>` convention.
- Implementer commits after ALL changes, not mid-implementation.
- Verifier checks `git status --porcelain` for clean working tree.
- Reviewer reviews commit messages and suggests final commit on ORCHESTRA_COMPLETE.
- On FIX_REQUIRED loop, implementer commits fixes as a separate commit.
- Parent agent does NOT modify files or commit between phases.

## System design triggers

This project is local-only infrastructure (no servers, no network endpoints). System design concerns (object storage, CDN, caching, queues, rate limiting, load balancing, microservices, observability) are N/A for the hook scripts themselves. If adding a new service or external dependency, document it in `architecture.md` > System Design & Infrastructure first.

## Before moving to the next unit

1. `node bundle/hooks/orchestra-health.js` passes (or global install health after copy).
2. No invariant in `architecture.md` violated.
3. `progress-tracker.md` updated.
4. README reflects new commands or paths.

---

## Agent Tool Access — Full Permissions

All agents in this repo have **full tool access** (not readonly):

| Tool | Access |
|------|--------|
| Read | ✅ Full |
| Write | ✅ Full |
| Shell/Bash | ✅ Full |
| Web Search | ✅ Full |
| Web Fetch | ✅ Full |
| Subagent | ✅ Full |

Core orchestra agents with full tool access:
- **orchestra-planner**: read, write, bash, web_search, web_fetch, subagent
- **orchestra-implementer**: read, write, bash, web_search, web_fetch, subagent
- **orchestra-verifier**: read, write, bash, web_search, web_fetch, subagent
- **orchestra-reviewer**: read, write, bash, web_search, web_fetch, subagent

No agent is limited to readonly. All agents can read, write, execute, search, and fetch as needed.

Orchestration loop: plan → implement → verify → review (→ FIX_REQUIRED on failure). Phases run strictly sequentially; pass the plan inline every phase.

---

## 7-Phase SDLC — Full Agent Tool Access

All SDLC agents have **full tool access** (not readonly):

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

Orchestration loop: PLAN → DESIGN → BUILD → TEST → REVIEW → DEPLOY → OPERATE (strict order).
Each phase gate must pass before the next phase starts.

---

## NVIDIA Provider Proxy — Multi-Key Setup

Orchestra agents route through the shared NVIDIA NIM proxy:

- **Listen**: `127.0.0.1:4310` → `https://integrate.api.nvidia.com`
- **Keys file**: `/var/lib/openbot/.config/secrets/nvidia-keys.txt` (hot-reloaded every 15s)
- **Service**: `openbot-nim-proxy.service` (User=openbot)
- **Multi-key rotation**: round-robin, 429 cooldown 45s, 401/403 cooldown 5min, 5xx patient retry
- **OpenCode config**: `providers.nvidia.settings.baseURL = http://127.0.0.1:4310/v1`
