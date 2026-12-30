# Architecture

> NOTE (2026-11-10, pre-existing): this file is 57.7KB, over the 40KB
> context-slim budget (`progress-tracker.md` Next Up). The overage predates
> this round — do not grow it further; prefer new subsections only for
> invariants/boundaries, details go in `docs/`.

## Stack

| Layer | Technology | Role |
|-------|------------|------|
| IDE integration | Cursor hooks API | `sessionStart`, `beforeSubmitPrompt`, `subagentStop`, `stop` |
| IDE integration | Kiro hooks API | Standalone `~/.kiro/hooks/orchestra-hooks.json` (`version: "v1"`, PascalCase `SessionStart` / `UserPromptSubmit` / `SubagentStop` / `Stop`); `settings.json` merge is legacy compatibility. Prompt/session host detection uses explicit `PCORE_HOOK_HOST` or the installed `.kiro` path / `orchestra-hooks.json` marker, never ambient `KIRO_CONFIG_DIR` |
| Hook runtime | Node.js 18+ | Cross-platform hook scripts |
| Agent definitions | Markdown frontmatter | `~/.cursor/agents/orchestra-*.md`; Kiro: Node-generated flat V3 JSON at `~/.kiro/agents/<name>.json` |
| Persistent state | JSON file | `~/.cursor/hooks/state/orchestra.json` |
| Team session store | SQLite + JSON fallback | `team-sessions.db`, `session-store.js`, `team-claims.js`, `team-discussions.js` (partitioned by `project_slug`, JSON fallback when SQLite unavailable); `activations` table + `<state>/team-activations.jsonl` audit for post/wake auto-activation |
| Team auto-activation | OpenCode synthetic API | `team-activation.js` + `opencode-synthetic.js` (+ byte-identical OpenCode mirrors): durable post/wake → `POST /api/session/{id}/synthetic`; group same-team or explicit `--to`/`wake.to`, sender excluded by claimKey + sessionId, stale/sessionless/no-URL skipped, `(eventKind,eventId,recipient,projectSlug)` reserved BEFORE send (at-most-once), sent/skipped/failed audit, 500-row cap, fail-open; kill switch `PCORE_TEAM_ACTIVATE=0`, URL from claim `server_url` / `PCORE_OPENCODE_SERVER_URL` |
| Project context | Markdown six files | `context/*.md` in target repos |
| Install | Bash + PowerShell | `install.sh`, `install.ps1`, `scripts/init-context.*`; incoming Orchestra hook commands define trusted normalized targets (Node launcher plus explicit projected `hooks/orchestra-*.js` path). The shared non-executing tokenizer and serializer reject controls/shell syntax and emit quoted parser-compatible Node targets without changing POSIX/drive/UNC spelling or case semantics. Dot segments normalize; drive-qualified, backslash-relative, and backslash-UNC targets use `path.win32` separator/case semantics, while slash-based POSIX relative/absolute targets use case-sensitive `path.posix` semantics and a distinct identity from UNC. Extended Windows device prefixes are unsupported and foreign. Benign legacy args remain owned and are replaced, while unknown launchers, arbitrary roots, and shell/spoof forms remain foreign. Complete owned flat entries/groups are replaced; mixed managed+foreign groups are preserved with an ambiguity warning and make check mode fail until resolved. Selected-host checks use this same predicate through `check-installed-outputs.js`; no-follow boundaries use `safe-managed-path.js`; OpenCode install/check share `opencode-managed-state.js` for the post-merge/post-sanitize owned projection and deterministic lazy catalog, while `opencode-agent-ownership.js` derives the only mutable/removable agent paths from the trusted bundle; foreign root/nested agents are never normalized or deleted, including scoped uninstall; selected config directories are honored and the active PATH binary must match the requested stable version; Bash dry-run probes OpenCode/npm in a disposable HOME/TMPDIR/XDG/cache root; `merge-autonomy-config.js` handles Cursor/OpenCode only; Kiro stages Markdown, then `merge-kiro-settings.js` + `generate-kiro-agent-configs.js` produce hooks and flat V3 agents/rules, never legacy YAML/CLI/crew config; Codex health strictly validates managed core TOML and only warns on malformed foreign files |
| Free-model ops | Bash + systemd/cron | `scripts/update-free-models.sh` (`--refresh`/`--apply`/`--check`/`--schedule`), `scripts/systemd/pcore-free-models.{service,timer}` (weekly OnCalendar; cron fallback) |
| Repo scoping | `.ignore` + `.cursorignore` + `.gitignore` | Cross-tool ignore files prevent scanning `node_modules/`, `vendor/`, `venv/`, caches |
| Harness observability | Node.js + JSON | `bundle/hooks/lib/harness-observability.js` — fail-open input/spawn/permission event log (`input.received`, `input.classified`, `spawn.attempted`, `spawn.result`, `permission.denied`), ring-capped `harness-observability.json`, `PCORE_STATE_DIR`-aware; byte-identical Cursor/OpenCode mirrors (invariant 18) |
| Scoping scripts | Bash | `scripts/setup-repo-scoping.sh` (auto-detect single vs monorepo), `scripts/opencode-maintenance.sh` (DB/log housekeeping) |

## System boundaries

| Path | Owns |
|------|------|
| `bundle/hooks/orchestra-*.js` | Individual hook handlers |
| `bundle/hooks/lib/constants.js` | Named constants (no magic numbers) |
| `bundle/hooks/lib/io.js` | stdin/stdout helpers (`readStdinJson`, `emit`); normalizes Qoder `agent_type` / Kiro `agent_name` → `subagent_type`, Kiro `last_assistant_message` → `summary`, `SubagentStop` completed default, and `USER_PROMPT` → `prompt` |
| `bundle/hooks/lib/state-manager.js` | State CRUD (`loadState`, `saveState`, `startOrchestra`) |
| `bundle/hooks/lib/conductor-state.js` | Per-run conductor state (atomic, isolation-keyed by workspace+session+task) + registry + CLI; roster identity (`member`/`memberDisplay`/`team`/`teamId`/`teamDisplay`/`role`/`claimKey`, `ses-xxxx` fallback, `--member/--team/--role` + `PCORE_MEMBER_NAME`/`PCORE_TEAM_NAME`/`PCORE_MEMBER_ROLE`); guarded resume (`resumeRun` + `beginRun` `expectedClaimKey` → `{ok:false, code:RESUME_COLLISION, holder}` fail-open, one run one holder) |
| `bundle/hooks/lib/session-claims.js` | Named cross-CLI team sessions: claimKey `team/member/slug/sessionId`, `Name@slug` / `Team/Member@slug` display, 30-min stale heartbeat (`STALE_MS`), scope-overlap guard (`SCOPE_CONFLICT`), safe-write only (invariant 15), shared team roster (carve-out from invariants 30/31 — legacy worktree file merged into reads); re-claim renews the live slot in place via `findLiveSlot` (same key, `renewed: true`, holder identity preserved — sessionId/workspace/claimKey/member/team kept, only heartbeatAt/updatedAt always move and scope/role/branch/host move when explicitly provided; an EXPLICIT o.sessionId differing from the holder session mints a fresh slot instead of rewriting it; self-exclusion on the renewed key; stale mints fresh; `{ newSlot: true }` / CLI `--new-slot` hatches a parallel slot); byte-identical OpenCode mirror (invariant 18) |
| `bundle/hooks/lib/team-activation.js` | Pure `planActivations` + fail-open `activateEvent` over injected claim rows/sender; reserves the dedupe key before send, audits sent/skipped/failed, JSONL fallback via safe-write atomic writes; `opencode-synthetic.js` wraps `opencode api get/post` with an injectable runner and validates URL/session/text; both mirrored byte-identically (invariant 18) |
| `bundle/hooks/lib/project-manager.js` | Session project state + `backlogByMember(ps, opts)` HOD projection (teams / byMember / unassigned / busy; `item.assigned = { teamId, memberKey }` with legacy-field fallback; `opts.busyMembers` free-check holds busy members' items in `busy`; pure, no I/O) |
| `bundle/hooks/lib/team-dispatch.js` | Pure fan-out planner over `backlogByMember`: `planDispatch` (one sorted record per member, any N; unknown team → `[]`; scope normalize; branch `member/<team>/<member>`; `worktreePath` optional) + `shouldSkipOnConflict` guard (`SCOPE_CONFLICT` → skip-continue) + `buildDispatchPayload` additive `member`/`team`/`claimKey` (invariant 33) + `serializeDispatch` + leader-push `filterFreePlans`/`planLeaderPush` (busy slots skipped, never claimed over) + member-pull `requestWork` (grants next item with `claimKey`/`branch` when free; `busy`/`empty`/`unknown-member` refusals); no fs/cp/env (invariants 15/19); byte-identical OpenCode mirror (invariant 18) |
| `bundle/hooks/lib/team-discussion.js` | Team discussion threads (WI-10 leader/member pairing): directional kinds `m2m`/`l2m`/`m2l`/`l2l`/`group` with topology filter `2way`/`star`/`group`/`all` (`topologyOf`, `matchDiscussionFilter`); claim-key authorship; JSONL store `<state>/team-discussion.jsonl` (shared team thread — carve-out from 30/31, legacy worktree import), ring-capped at `DISCUSSION_CAP` lines with `pruneDiscussion` (oldest trimmed first); `post`/`list`/`resolve`/`react` via safe-write locks (invariant 15); lifecycle recorded as `discussion.*` domain events (invariant 19); byte-identical OpenCode mirror (invariant 18) |
| `bundle/hooks/lib/team-supervisor.js` | HOD autonomous sweep (pure): `sweep({backlog, claims, requests, opts})` grants pending FIFO requests first, HOD-pushes remainder to free members (busy never assigned, deterministic team/member order); `nextAction` (work/idle/release); `memberBranch`/`memberClaimKey`/`memberWorktree` (durable base, /tmp rejected per invariant 38); no fs/cp/env (invariants 15/19); byte-identical OpenCode mirror (invariant 18) |
| `bundle/hooks/lib/team-requests.js` | FIFO durable work-request queue: `team-requests.json` in the shared team dir (30/31 carve-out like claims/discussion/wakes), `enqueue`/`grant` (oldest-first per member)/`list` (pending-first FIFO, `--all` keeps granted), ring-capped; safe-write only (invariant 15), never domain files (invariant 19); byte-identical OpenCode mirror (invariant 18) |
| `bundle/hooks/lib/team-done.js` | SHA completion reports: `team-done.json` shared team inbox (30/31 carve-out), append-only `{member, team, sha, branch, summary}`; `isHexSha` gate (`DONE_BAD_SHA` / `DONE_NO_MEMBER` refusals); `latestByMember` for the HOD release decision; safe-write only (invariant 15); byte-identical OpenCode mirror (invariant 18) |
| `bundle/hooks/lib/team-research.js` | R&D option scoring (pure): `scoreOption` 0..100 (maturity 25 / maintenance 20 / license 20 binary / docs 15 / perf 10 / cost 10; missing inputs score 0) + `pickBest` (score desc, name-tiebreak, margins; empty → null, never throws); no fs/cp/env (invariants 15/19); byte-identical OpenCode mirror (invariant 18) |
| `scripts/team-sessions.sh` | Thin CLI over `session-claims.js` (`claim`/`heartbeat`/`release`/`list`/`who`/`check`/`gc`/`dispatch`/`discuss`/`request`, `--json`, `PCORE_PLATFORM=opencode` mirror select); `check` enforces WIP scope (exit 1 on violation); `dispatch --team T [--member M,J] [--session S] [--worktree-base D] [--dry-run] [--free-only]` fans out one member session from backlog (dry-run zero side effects; live claim→worktree→payload loop continues past `SCOPE_CONFLICT`; exits 0/2/1; `--free-only` leader-push skips live-claimed slots); `discuss post|list|react|resolve` (claim-key author, `--kind m2m|l2m|m2l|l2l|group`, `--topology` filter, post renews the author slot with `SCOPE_CONFLICT` → SKIP exit 2); `claim --new-slot` hatches a parallel slot instead of renewing the live one (dispatch/supervise/discuss-post default to reuse); `request --member M` member-pull (grants next backlog item + `claimKey`/`branch` when free, SKIP exit 2 when busy/empty); `supervise --team T [--dry-run]` HOD autonomous sweep (FIFO requests first via `team-supervisor.js`, claims + per-member `.pcore/state` worktrees + payloads, `SCOPE_CONFLICT` skips); `queue enqueue|list|grant` (FIFO `team-requests.json` intake); `done report|list` (SHA completion reports, `DONE_BAD_SHA` refusal without hex SHA) |
| `bundle/hooks/lib/loop-detector.js` | Loop-detection governance: `trackDelegation`, `detectCircularDelegation`, `trackToolCall`, `detectRepeatedToolCalls`, `isLoopBlocked`, `resetLoopState`; defaults 3 repeated tool calls in 5-min rolling window block; 5-deep delegation chain blocks circular delegation; byte-identical OpenCode mirror (invariant 18) |
| `bundle/hooks/lib/execution-budget.js` | Fail-open hierarchical budget ledger: parent-safe advisory lock around read→mutate→evaluate→atomic-write; task/agent-run/model-hour/project-day/project-month/global-day/global-month checks; canonical counters with legacy aliases; byte-identical OpenCode mirror (invariants 15/18/47) |
| `bundle/hooks/lib/prompt-classifier.js` | Prompt extraction and classification |
| `bundle/hooks/lib/phase-engine.js` | Phase chain definition and transitions |
| `bundle/hooks/lib/lifecycle-recorder.js` | Lifecycle events and phase timers |
| `bundle/hooks/lib/heartbeat-monitor.js` | Stall detection and heartbeat |
| `bundle/hooks/lib/memory-manager.js` | Short-term and long-term memory |
| `bundle/hooks/lib/memory-governance.js` | Governed memory lifecycle and retrieval; supplied project/category/source/ID predicates are intersected so project-scoped queries cannot return another project's records; unscoped queries remain supported |
| `bundle/hooks/lib/history-recorder.js` | Orchestration run history |
| `bundle/hooks/lib/checkpoint-manager.js` | Resumable tasks and crash recovery |
| `bundle/hooks/lib/context-detector.js` | Six-file workspace context detection |
| `bundle/hooks/lib/greenfield-scaffold.js` | Greenfield auto-scaffold (empty repo → init-project instruction) |
| `bundle/hooks/lib/version-manager.js` | Semver, changelog, release automation |
| `scripts/studio-service.sh`       | Studio v2 service manager (systemd/launchd/nohup)           |
| `bundle/hooks/lib/evidence-runner.js` | Command-evidence checks for quality gates |
| `bundle/hooks/lib/domain/constants.js` | Domain vocabulary: TICKET_STATES (10), additive-only ALLOWED_TRANSITIONS, SESSION_STATES/ACTIONS, DOMAIN_EVENT_TYPES (incl. `phase.outcome`, `session.claimed`/`session.heartbeat`/`session.released`), DOMAIN_EVENT_CAP |
| `bundle/hooks/lib/domain/entities.js` | 12 entity factories (`createTicket/Plan/Task/Session/SessionClaim/AgentRun/Event/Evidence/Verification/Review/Checkpoint/MemoryRef`) + `validateEntity` + `appendRing` |
| `bundle/hooks/lib/domain/state-machine.js` | Explicit ticket/session transitions: `canTransition`, `transition` (invalid → `{ok:false, code:"invalid_transition"}`, input never mutated), `reopen` (only COMPLETED→IN_PROGRESS path), `sessionTransition` (terminal rejection) |
| `bundle/hooks/lib/domain/completion.js` | Claimed-vs-verified gate: `claimDone`, `startVerification`/`recordVerification` (records commit+diffHash), `evaluateCompletion` → `{complete, reasons[], checks}`, `applyCompletion` |
| `bundle/hooks/lib/domain/store.js` | safe-write-only JSON store: `appendEvent` (withLock + readJsonSafe + ring cap + writeJson), `loadEvents` (corrupt → `.corrupt-<ts>` quarantine + defaults), `saveCheckpoint`/`loadCheckpoint` (session-filtered) |
| `bundle/hooks/lib/domain/index.js` | Domain barrel + `recordPhaseOutcome(state, outcome, subagentType)` → `phase.outcome` event + `recordSessionOutcome(claim, action)` → `session.claimed`/`heartbeat`/`released` (store-only, fail-open, invariant 19) |
| `bundle/opencode/hooks/lib/domain/` | Byte-identical mirror of all eight domain modules |
| `bundle/agents/` | Subagent prompts: every route carries the ordered five-step algorithm — planner/ai-trigger/architect record decisions, implementer keeps order and evidence, verifier/reviewer check actual execution; generated host mirrors preserve the guidance |
| `bundle/agents/00-*/` | Cross-cutting categories (business, domain, policy, tech, workflow) |
| `bundle/agents/01-idea/` … `14-research/` | SDLC phase categories, including the `07-*` team dirs |
| `bundle/agents/references/` | Shared spawn matrix and reference docs |
| `bundle/rules/orchestra-loop.mdc` | Always-on agent policy |
| `bundle/skills/orchestra-loop/` | Skill documentation |
| `bundle/skills/prompt-intake/` | Vague-goal intake before planning |
| `bundle/skills/verification-before-completion/` | Evidence-required verification |
| `bundle/skills/performance-engineering/` | Evidence-based performance investigation master prompt (measure → diagnose → optimize → verify) |
| `bundle/skills/{ui-ux-pro-max,brand,design-system,ui-styling}/` | Vendored UI skills (real assets; MIT — see `THIRD_PARTY.md`) |
| `bundle/config/cursor/` | CLI autonomy patch + `permissions.json` + `sandbox.json` |
| `bundle/config/opencode/autonomy.json` | OpenCode native-V2 profile — `agents` / `permissions[]` / `providers` (install merges via `scripts/lib/opencode-v2.js`; preserves `mcp`; legacy V1 configs are migrated in place) |
| `scripts/merge-autonomy-config.js` | Install-time merge for Cursor + OpenCode autonomy only (cache-backed free-model replacement; static deny-list offline fallback); its OpenCode owned input comes from pure `scripts/lib/opencode-managed-state.js`, also used by check-mode projection; Kiro V3 must not reuse this Cursor profile |
| `scripts/generate-kiro-agent-configs.js` + `scripts/merge-kiro-settings.js` | Kiro V3 Node surface: staged Markdown → flat `~/.kiro/agents/<name>.json` with prompts, selectors, and `permissions.rules`; no `all`/`allow` baseline or injected `evaluate`. Explicit `fs_read ./**`, writer/conductor-bridge `fs_write ./**`, local-shell allow, approval-gated installs/network/push/deploy/system changes and shell deletes, secret + destructive-command denies, web research allow, and MCP ask; `readonly`/`edit: deny` removes `write` + adds `fs_write` deny, shell deny removes `shell`, and subagent `match` uses bare names. Hook merger writes shell-quoted standalone `hooks/orchestra-hooks.json` (PascalCase V1) plus legacy `settings.json` compatibility; install writes no legacy Kiro YAML/CLI/crew config; uninstall is source-mapped and preserves user settings/state/agents. Kiro controls **Approve for me** by account/Region; supported local choices are **Accept file changes** / **Supervised** + generated rules |
| `scripts/update-free-models.sh` | Free-model catalog ops: `--refresh` (fetch+generate pools), `--check` (DEAD/UNREACHABLE/STALE validation), `--apply` (global model only — primary = highest-stability probe-reachable free model via `KNOWN_FREE` + probes; strips agent model overrides only at trusted-bundle-derived managed config names and exact bundle/installed agent paths), `--pools`, `--probe` (persist reachability/stability to probes.json), `--schedule` (weekly timer/cron) |
| `scripts/systemd/pcore-free-models.{service,timer}` | Weekly user timer (`OnCalendar=weekly`) invoking `--refresh --apply`; unit template uses `@REPO_ROOT@` substituted by `--schedule`; cron fallback when systemd missing |
| `bundle/opencode/agents/` | OpenCode mirrors (core + enterprise) |
| `bundle/qoder/agents/` | Qoder CLI conversions (all 160 agents; generated by `scripts/sync-qoder-agents.js` from `bundle/agents/` — `--check` enforced in CI) |
| `templates/context/specs/` | Unit spec blanks (methodology Part 3) |
| `project-bridge/` | Repo-local delegation only — no duplicate logic |
| `templates/context/` | Blank templates — never installed to `~/.cursor/` |
| `context/` | This repo's own six-file context (dogfooding) |

## Storage model

| Data | Location | Notes |
|------|----------|-------|
| Orchestra state | `~/.cursor/hooks/state/orchestra.json` | V3: full SDLC state, project management, versioning; session-namespaced keyed by session ID with `migrateToSessions()` |
| Orchestra state (Kiro) | `~/.kiro/hooks/state/orchestra.json` | Same state layout as Cursor; Kiro hooks read `~/.kiro/hooks/state/orchestra.json` |
| Kiro custom agents + global hooks | `~/.kiro/agents/<name>.json`; `~/.kiro/hooks/orchestra-hooks.json` | Flat V3 JSON from staged `~/.kiro/orchestra-agent-src/` Markdown (full prompts, valid selectors, `permissions.rules`); standalone `{version:"v1", hooks:[...]}` with PascalCase triggers and absolute Node commands |
| Conductor runs | `~/.config/opencode/hooks/state/conductor-runs/<ws>/<sid>/<tid>.json` | One atomic JSON per orchestra run; keyed by workspace (slug) + session + 12-hex task id (`conductor-state.js`) |
| Conductor run index | `~/.config/opencode/hooks/state/conductor-runs/index.json` | `{ version, updated_at, runs: { "<ws>/<sid>/<tid>": {...} } }` registry of live sessions/tasks for `who`/`resume`/stall detection; run records carry roster fields (`member`/`team`/`role`/`claimKey`), filterable via `--member/--team` |
| Team session claims | `<state>/team-sessions.json` (shared; legacy worktree file merged into reads) | Named member slots keyed by claimKey (`team/member/slug/sessionId`); live/heartbeat/released + 30-min stale pruning (`gc`); overlapping live scopes block with `SCOPE_CONFLICT`; written only via `session-claims.js` safe-write |
| Team discussion threads | `<state>/team-discussion.jsonl` (shared; legacy worktree file merged into reads) | Directional messages (`m2m`/`l2m`/`m2l`/`l2l`/`group`) authored by claim keys; ring-capped at `DISCUSSION_CAP` = 500 lines (oldest trimmed first; `pruneDiscussion` drops aged resolved threads); written only via `team-discussion.js` safe-write locks |
| Team request queue | `<state>/team-requests.json` (shared team inbox — 30/31 carve-out) | FIFO `{member, team, topic}` rows (`pending` → `granted`); written only via `team-requests.js` safe-write locks |
| Team completion reports | `<state>/team-done.json` (shared team inbox — 30/31 carve-out) | Append-only `{member, team, sha, branch, summary}`; SHA shape-gated; written only via `team-done.js` safe-write locks |
| Long-term memory | `~/.cursor/hooks/state/orchestra-memory.json` | Persistent across sessions, capped at 100 goals |
| Studio service PID/port/log | `~/.local/state/orchestra-studio/` + `~/.local/log/orchestra-studio/` | Managed by studio-service.sh |
| Token usage | `~/.cursor/hooks/state/orchestra-tokens.json` | Per-run estimates, aggregates, improvement tips |
| Plan artifact | `<project>/.cursor/orchestra-plan.md` | Approved plan for implement→verify→review (gitignored) |
| Agent registry | `bundle/agent-registry.json` | Generated SSOT v2 (160 agent files, 27 hook agents, 160/side coverage, per-agent `capabilities.tools`/`readonly`/`model`/`independence`) — also regenerates the conductor `permission.task` allowlist; `--check` gate in CI |
| Domain events | `<state>/domain-events.json` (`bundle/hooks/state/` in-repo, `PCORE_STATE_DIR` redirect in tests/CI) | Ring-capped domain event log (`DOMAIN_EVENT_CAP` = 500, oldest trimmed) — written **only** by `domain/store.js` via safe-write; every subagent stop appends a `phase.outcome` |
| Domain checkpoint | `<state>/domain-checkpoint.json` | Resume checkpoint (Scenario J domain half): sessionId, ticketId, completed/running/pendingTasks, lastEventId, lastVerifiedCommit, createdAt; session-filtered on load. Both files gitignored as `domain-*.json` |
| Cycle reports | `~/.cursor/hooks/state/cycles/{run_id}.json` | Production audit per completed run |
| Memory index | `<state>/memory-index.json` | JSON inverted index for fast goal recall. Entries keep goal/outcome/lessons/duration/phase_count so index hits render like semantic hits; lexical ranking is IDF-weighted (rare query tokens dominate), so a rare-token match outranks common-token matches |
| Memory FTS | `<state>/memory-fts.db` | SQLite FTS5 mirror of the same goals (`node:sqlite`); fused with the JSON index by reciprocal rank fusion, best-effort — absent/unwritable or `PCORE_FTS_DISABLE=1` degrades to JSON-only |
| Learned patterns | `<state>/orchestra-memory.json` (`project_patterns`, `plan_outcomes`) | `learnProjectPattern()` runs on every completed run: detects package manager + test framework from lockfiles/manifests, records task type and changed files (identical repeats deduped). `plan_outcomes` from verify/review feed a planning warning when the same task type needed fixes in ≥2 of ≥3 recent checks |
| Project management | `~/.cursor/hooks/state/orchestra-project.json` | Epics, milestones, stories, tasks, velocity, backlog |
| Daily planner | `~/.cursor/hooks/state/orchestra-daily.json` | Daily journal, progress reports, metrics |
| Version/release | `~/.cursor/hooks/state/orchestra-version.json` | Semver, changelog, release notes |
| Installed bundle | `~/.cursor/hooks`, `agents`, `skills`, `rules` | Copied from `bundle/` on install |
| Free-model cache | `~/.config/opencode/state/free-models.json` | Live Zen free catalog (written by `--refresh`; source of truth for `--apply` + merge) |
| Free-model pools | `~/.config/opencode/state/model-pools.json` | frontend/heavy/light pools (regenerated each `--refresh`; ordered by probes reachability/stability; `--apply` sets global `model`/`small_model` only — agents inherit) |
| Probe results | `~/.config/opencode/state/probes.json` | Model reachability + stability (`{modelId: {reachable, timestamp, error?, stability_score?}}`); feeds pool ordering and primary selection |
| Target project context | `<project>/context/*.md` | Created by `init-context` or manually |
| Target entry point | `<project>/AGENTS.md` | Points agents to six files |
| Project identity | `<project>/project.yaml` | Universal project identity, version, lifecycle, team, stack, environments |

## Auth and access

No network auth in orchestra itself. Hooks run locally with the user's Cursor session permissions. Do not store secrets in `orchestra.json` or hook scripts.

## System Design & Infrastructure

This project uses no external infrastructure — all hook scripts run locally on the developer machine.

| Concept | Status | Notes |
|---------|--------|-------|
| **Compute** | Local Node.js only | Scripts run on `node` via Cursor hooks — no server |
| **Database** | N/A (local JSON) | V3 uses structured JSON files with ring-buffer caps |
| **CI/CD** | Template generation | Auto-generates GitHub Actions, GitLab CI, Jenkins pipelines |
| **IaC** | Template generation | Auto-generates Docker, K8s, Terraform, Cloudflare configs |
| **Observability** | Local metrics | JSON-based metrics, health checks, daily reports |

## Phase Model — Adaptive Loops (V3.2)

### Core loop (default ambient)

```
plan → implement → verify → review
```

Agents: `orchestra-planner` → `orchestra-implementer` → `orchestra-verifier` → `orchestra-reviewer`.

**Project-type specialist inserts (core loop):** for medium/complex `PROJECT SCOPE`, the core spine stays fixed but the conductor inserts the project type's missing specialists — requirements/design (product-owner, product-manager, architect, ui-ux-designer per `project.yaml` `type`) + planning (project-manager) before implement; type's engineer pairs implementer; type's tester pairs verifier; type's reviewer pairs reviewer. Each insert ends with its own token (`DESIGN_SPEC_COMPLETE`, `TASK_BREAKDOWN_COMPLETE`). Routing table lives in `bundle/opencode/agents/orchestra.md` and `bundle/agents/orchestra.md`.

### Corporate tier (large org / multi-team)

Escalated via scope signals (`project.type: enterprise`, `team.members` > 4, multi-service, program/portfolio). Conductor wires the coordination + governance agents: `agent-selector` (team roster) → `project-type-classifier` (pipeline template) → `workflow-orchestrator` (multi-track plan) → per-track Full Delivery loops each with its own `scrum-master` + `project-manager`, then a governance committee (`business-strategist`, `product-owner`, `product-manager`, `stakeholder-advocate` at design; `compliance-officer`, `legal-advisor`, `security-executive-advisor` at release), closed out by `release-manager`, `ops-manager`, `documentation-writer`, `sre`/`observer`, `incident-responder`. Tokens: `TEAM_SELECTED`, `PROJECT_CLASSIFIED`, `WORKFLOW_PLAN_READY`, `GOVERNANCE_PASS`, `CORPORATE_RELEASE_COMPLETE`.

### Named team sessions (WI-9)

For 4+ member teams the HOD (orchestra head) assigns work per team/member via `backlogByMember` (`item.assigned = { teamId, memberKey }`); each member claims a named cross-CLI slot (`bash scripts/team-sessions.sh claim --member M --team T --scope <paths>`), heartbeats it, and releases it when done. Fan-out runs one session per member from the backlog: `bash scripts/team-sessions.sh dispatch --team Alpha [--member M,J] [--session S] [--worktree-base D] [--dry-run] [--json]` plans via pure `team-dispatch.js` (`planDispatch` sorted deterministic, unknown team → `[]`, branch `member/<team>/<member>`), claims each member scope in order, `mkdir`s the per-member `worktreePath/.pcore/state`, and emits additive `member`/`team`/`claimKey` spawn payloads — continuing past `SCOPE_CONFLICT` skips (exits 0 all claimed / 2 partial / 1 error). Overlapping live scopes block a claim (`SCOPE_CONFLICT`); parallel dispatch serializes same-claim, shared-worktree, and scope-conflicting phases (invariant 32); spawn provenance carries `member`/`team`/`claimKey` (invariant 33); claim/release lifecycle is recorded as `session.*` domain events (invariant 19); every handoff carries the commit-discipline clause — commit claimed scope on the per-member branch/worktree and report the SHA (invariant 26).

### Team discussion + pull pairing (WI-10)

The pairing channel rides on the same claim slots: `bash scripts/team-sessions.sh discuss post --member M --team T --kind m2m|l2m|m2l|l2l|group --body B [--to X] [--topic T]` renews the author slot first (claim lifecycle; `SCOPE_CONFLICT` → SKIP exit 2) and stores the message in the shared JSONL thread (`team-discussion.js`, `DISCUSSION_CAP` 500, `pruneDiscussion`); `discuss list [--topology 2way|star|group|all] [--kind K] [--member M] [--all]` reads with the topology filter matrix (member-filtered lists see both m2m directions plus same-team `group` broadcasts and same-team `m2l`/`l2m` star legs; `m2m`/`l2l` stay pairwise-private, and a member filter without a team never leaks another team's star legs); `react`/`resolve` need a live author claim. Lifecycle is recorded as `discussion.*` domain events. Direction matters: `l2m`/`m2l` are the star push/pull legs between leader and member, `m2m`/`l2l` the 2way pairs, `group` the broadcast. The HOD pushes only to idle slots (`dispatch --free-only`, `planLeaderPush` over `backlogByMember` `busyMembers` free-check); a member pulls when free (`bash scripts/team-sessions.sh request --member M`, `requestWork` grants the next backlog item with the `claimKey`/`branch` to claim, SKIP exit 2 when busy or the backlog is empty). The Studio stream replays `discussion.*` 1:1 at `/api/ws` with `?type=`/`?team=` filters (invariant 36).

### Enterprise SDLC (opt-in)

Activated by `/enterprise` or complexity signals (architecture, migration, multi-service, security audit, etc.).

```
idea → analysis → requirements → functional-req → nonfunctional-req →
user-stories → acceptance-criteria → use-cases → domain-model →
risk-analysis → architecture-review → tech-selection → folder-structure →
coding-standards → sprint-planning → milestone-planning → task-breakdown →
implementation → unit-testing → integration-testing → regression-testing →
performance-testing → security-review → accessibility-review →
documentation → release-candidate → production-release →
monitoring → analytics → maintenance → retrospective → continuous-improvement
```

State fields: `loopMode` (`core` | `enterprise` | `sdlc-7stage`), canonical `currentPhase` (legacy `phase` dual-written on save).
### Phase Categories

| Category | Phases | Agents |
|----------|--------|--------|
| **Discovery** (01-idea → 04-nonfunctional-req) | idea, analysis, requirements, functional-req, nonfunctional-req | business-analyst, product-manager |
| **Design** (05-user-stories → 12-coding-standards) | user-stories, acceptance-criteria, use-cases, domain-model, risk-analysis, architecture-review, tech-selection, folder-structure, coding-standards | architect, tech-lead |
| **Planning** (13-sprint-planning → 15-task-breakdown) | sprint-planning, milestone-planning, task-breakdown | project-manager |
| **Execution** (16-implementation → 17-unit-testing) | implementation, unit-testing | backend-engineer, frontend-engineer, full-stack-engineer, database-engineer |
| **Quality** (18-integration-testing → 21-security-review) | integration-testing, regression-testing, performance-testing, security-review, accessibility-review | qa-engineer, automation-engineer, security-engineer |
| **Release** (22-documentation → 24-production-release) | documentation, release-candidate, production-release | documentation-writer, release-manager, devops-engineer |
| **Operations** (25-monitoring → 31-continuous-improvement) | monitoring, analytics, maintenance, retrospective, continuous-improvement | sre, observer, project-manager |

## Agent Architecture: Harness > Scaffold > Loop

Layered view: `docs/layer-diagram.md` (graph, patterns, trade-offs, import rules).
Harness calls scaffold; scaffold defines loop.

## Enterprise Quality Gates

Every orchestration must pass all applicable gates before completion:

1. ✓ Build passes
2. ✓ Tests pass
3. ✓ Coverage acceptable
4. ✓ Lint passes
5. ✓ Security passes
6. ✓ Reviewer approves
7. ✓ Documentation updated
8. ✓ Version updated
9. ✓ Changelog updated
10. ✓ Roadmap updated
11. ✓ Project memory updated
12. ✓ Daily journal updated
13. ✓ Release notes updated
14. ✓ Technical debt recorded

## Version Management

Automatic semantic versioning:

| Change Type | Bump | Example |
|------------|------|---------|
| Breaking API/behavior change | MAJOR | 1.2.3 → 2.0.0 |
| New feature (backward compatible) | MINOR | 1.2.3 → 1.3.0 |
| Bug fix / patch | PATCH | 1.2.3 → 1.3.4 |

Build number auto-increments. Format: `MAJOR.MINOR.PATCH+BUILD` (e.g., `1.4.2+106`).

Release names follow theme-based naming (e.g., 1.0.0 "Genesis", 2.0.0 "Evolution").

## Universal Project Identity System (V3.1)

Every managed project declares its identity in `project.yaml` (or `project.json` as fallback) at the project root.

### Schema Categories

| Section | Fields | Managed By |
|---------|--------|------------|
| `project` | name, slug, display_name, type, category, owner, description | Developer |
| `version` | current, channel, release_name, build_number | Orchestra (auto-bump) |
| `lifecycle` | stage, status, started, updated | Orchestra (stage transitions) |
| `team` | lead, members (name, role, contact) | Developer |
| `repository` | url, branch, provider, visibility | Developer |
| `stack` | languages, frameworks, databases, infrastructure, package_manager, runtime | Developer |
| `environments` | development, staging, production (url, branch, auto_deploy) | Developer |
| `integrations` | ci_cd, monitoring, analytics, error_tracking, logs | Developer |
| `ai` | assistant, context_dir, entry_point, rules | Orchestra |
| `infrastructure` | cloud, regions, dns, cdn | Developer |
| `security` | authentication, authorization, audit_log, secrets_manager | Developer |
| `compliance` | standards, data_region | Developer |
| `observability` | health_endpoint, metrics, tracing, alerting | Developer |
| `backup` | strategy, retention_days, schedule | Developer |
| `disaster_recovery` | rpo_minutes, rto_minutes, plan | Developer |
| `_pcore` | version, initialized, last_orchestration, orchestration_count | Orchestra (auto) |

### Library Module

`bundle/hooks/lib/project-identity.js` provides:

- `loadProjectIdentity(rootDir)` — reads `project.yaml` (YAML) or `project.json` (JSON), merges with defaults
- `validateProjectIdentity(identity)` — validates required fields, warns on non-standard values
- `identityToState(identity)` — maps identity fields to orchestra state format
- `buildIdentitySummary(identity)` — human-readable summary for context injection
- `findProjectIdentity(rootDir)` — finds identity file in project root

### Context Detection Integration

The context detector now checks for `project.yaml` alongside six-file context:

- `detectProjectYamlInWorkspaces(input)` — finds project.yaml in workspace roots
- `buildProjectYamlInjection(projectIdentity)` — builds context injection string
- `detectFullWorkspaceContext(input)` — detects both six-file and project identity

### Project Type Taxonomy

The system supports 13 project types: web, mobile, api, ai, devops, library, saas, internal-tool, oss, cli, game, data, ai-agent. See `templates/architectures/29-ai-agent-sdlc.md` for the `ai-agent` SDLC template (prompt lifecycle, guardrails, evaluation, multi-agent coordination).

### Bootstrap

```bash
# Bash
bash scripts/init-project.sh /path/to/project
bash scripts/init-project.sh /path/to/project --type api --name "Auth Service"

# PowerShell
powershell -File scripts/init-project.ps1 -Target . -Type web -Name "My App"
```

## Agent Team Structure

| # | Agent | Category | Readonly | Responsibility |
|---|-------|----------|----------|----------------|
| 1 | business-analyst | Discovery | Yes | Idea collection, business analysis, requirements |
| 2 | product-manager | Discovery | Yes | Functional/non-functional reqs, user stories |
| 3 | architect | Design | Yes | Domain model, risk analysis, architecture review |
| 4 | tech-lead | Design | Yes | Tech selection, folder structure, coding standards |
| 5 | project-manager | Planning | Yes | Sprint/milestone planning, task breakdown |
| 6 | backend-engineer | Execution | No | Backend implementation |
| 7 | frontend-engineer | Execution | No | Frontend implementation |
| 8 | full-stack-engineer | Execution | No | Full-stack implementation |
| 9 | database-engineer | Execution | No | Database schema, migrations, optimization |
| 10 | qa-engineer | Quality | Yes | Integration, regression, smoke tests |
| 11 | automation-engineer | Quality | Yes | E2E, performance, chaos tests |
| 12 | security-engineer | Quality | Yes | Security review, threat modeling |
| 13 | accessibility-reviewer | Quality | Yes | Accessibility audit |
| 14 | documentation-writer | Release | Yes | All documentation |
| 15 | release-manager | Release | Yes | Release candidate, production release |
| 16 | devops-engineer | Release | Yes | CI/CD, IaC, deployment |
| 17 | sre | Operations | Yes | Monitoring, SLOs, incident response |
| 18 | observer | Operations | Yes | Analytics, performance dashboard |
| 19 | code-reviewer | Review | Yes | Code review, quality gates |
| 20 | performance-engineer | Quality | Yes | Performance testing, profiling |
| 21 | platform-engineer | Infrastructure | Yes | Cloud infrastructure, Kubernetes |
| 22 | cloud-engineer | Infrastructure | Yes | Cloud provider config |
| 23 | infrastructure-engineer | Infrastructure | Yes | IaC, networking, security groups |
| 24 | planner | Core | Yes | Research codebase, produce implementation plan |
| 25 | implementer | Core | No | Execute plan, write code |
| 26 | verifier | Core | Yes | Run checks, validate quality |
| 27 | reviewer | Core | Yes | Final approval/rejection |
| 28 | uat-agent | UAT | Yes | User acceptance testing between review and deploy; product owner + product manager sign-off |

## Invariants

1. Hook scripts must exit quickly and emit valid JSON on stdout; never throw uncaught errors (use `.catch(() => emit({}))`).
2. All planning/analysis agents are **readonly** — no file edits.
3. Installed global hooks merge into existing `hooks.json`; never overwrite unrelated hook entries.
4. `init-context` must not overwrite existing `context/` or `AGENTS.md` files without explicit `--force`.
5. Six-file read order is fixed: overview → architecture → code-standards → ui-context → ai-workflow-rules → progress-tracker.
6. Context injection references paths relative to workspace root, not absolute machine paths.
7. Every orchestration must pass all applicable quality gates before marking complete.
8. Version must be bumped according to semver rules on every orchestration that changes code.
9. Changelog must be updated on every orchestration.
10. Technical debt must be recorded if any shortcuts were taken.
11. All agents must output structured data for downstream consumption.
12. Phase chain is extensible — new phases can be added by creating agent + hook entry.
13. Orchestra hooks and Kiro V3 agent generation remain **Node.js only** — no Python hook runtime or Kiro generator dependency. Optional Python 3 is only for unrelated UI/design skill scripts such as `ui-ux-pro-max` `search.py`, not install/health.
14. Vendored UI skills ship **real directories** (`data/`, `scripts/`) — never symlink stubs into the bundle.
15. State writes are atomic: all non-conductor state goes through `bundle/hooks/lib/safe-write.js` (`atomicWrite` tmp+rename; `updateState` with advisory lock) — never raw `fs.writeFile` on shared state, never silent corrupt-reset (quarantine + backup instead). Team-session claims (`session-claims.js` → `team-sessions.json`) use the same path (`withLock` + `readJsonSafe` + `writeJson`).
16. A phase only advances when `bundle/hooks/lib/phase-outcome.js` approves: correct end token (`PLAN_READY` / `IMPLEMENT_DONE` / `VERIFY_PASS|VERIFY_FAIL` / `ORCHESTRA_COMPLETE|FIX_REQUIRED`) AND, at the gate-enforced phases **verify** and **review** (`GATE_ENFORCED_PHASES`), no failed quality gates. Failed gates block with `phase_blocked` + corrective follow-up and `state.last_outcome = failed-gates`. **plan/implement are not gate-enforced**: they advance on their own end token while red evidence stays visible (verify re-runs evidence on entry; the implementer cannot clear gates, so blocking them would deadlock the fix loop). Failed-gates is evaluated **before** the empty-output advance, so silent/whitespace output can never finish a run with red gates; empty output at a non-gate-enforced phase (or with green gates) still advances with a warning (never bricks the loop). The verify/review verdict is the **last line carrying a phase token** — the scan runs backwards, so prose quoting `VERIFY_FAIL` cannot force a fix replay and a trailing `VERIFY_PASS` wins; tokens are phase-scoped (review only recognises `ORCHESTRA_COMPLETE|FIX_REQUIRED`), and plan/implement keep a blob-wide token match.
17. `permission.task` on both conductors is **deny-first** (`"*": deny` first rule, `edit: deny`, `readonly: true` on Cursor) and generated from `bundle/agent-registry.json` between BEGIN/END markers — coverage must stay 162/162, additive only.
18. `bundle/hooks/**` and `bundle/opencode/hooks/**` stay byte-identical per file (only the health entry differs: `orchestra-health.js` vs `orchestra-health-opencode.js`); enforced by `scripts/test-mirror-sync.js`. The team-session surface (`session-claims.js`, `conductor-state.js` roster, domain `session.*` + `discussion.*` + `wake.*`, `spawn-adapter.js` gates, `handoff-enforcer.js` clause, `project-manager.js` projection, `team-dispatch.js` fan-out, `team-discussion.js` threads, `session-wake.js` nudges, `distill-learnings.js` candidates, `team-supervisor.js` sweep, `team-requests.js` queue, `team-done.js` SHA reports, `team-research.js` scoring) is mirrored the same way.
19. **Domain writes are safe-write-only**: `bundle/hooks/lib/domain/store.js` is the sole writer of `domain-events.json` / `domain-checkpoint.json` (withLock + readJsonSafe + writeJson; corrupt files quarantine to a `.corrupt-<ts>` sibling, never silent reset; ring-capped). The domain module is **fail-open** from the hooks' point of view (lazy guarded `require` + `try/catch`) and must never change stdout, quality gates, or the `orchestra.json` shape — Phase 2 domain data lives only in the `domain-*.json` files. `recordSessionOutcome` (claim/heartbeat/release → `session.claimed`/`heartbeat`/`released` via `createSessionClaim`) is store-only the same way. The default state dir is `~/.config/opencode/hooks/state` (shared with the other state writers), NEVER a path inside the shipped bundle — `PCORE_STATE_DIR` overrides it, and `.gitignore` covers `bundle/{hooks,opencode/hooks}/lib/state/` as defence in depth.
20. **Completion is claimed-vs-verified**: an agent setting `agent_status: "claimed_done"` (`claimDone`) NEVER completes a ticket — `evaluateCompletion` requires passed verification recorded at the current commit, required acceptance results, required human review (when `humanReview.required`), and green gates; staleness is only asserted when BOTH commits are known (`null` = unknown, not stale). `ALLOWED_TRANSITIONS` is additive-only (extension point); `reopen()` is the only COMPLETED→IN_PROGRESS path. A team-session slot claim (`session.claimed`) is roster presence only — it never completes a ticket.
21. **Evidence records are immutable and ring-capped**: a verify/review run appends one `evidence.run` event (`domain/evidence.js` → `store.appendEvent`) holding per-gate records `{gate, command, args, exitCode, durationMs, ok, stdoutExcerpt, stderrExcerpt, startedAt}` **plus a `details` field** — the human-readable verdict, clamped to `DETAILS_MAX` (`evidence-record.js`) because the security-FAIL path embeds a whole `generateSecurityReport` and was unbounded in `state.qualityGates`, the evidence report and the domain log alike. Those records are produced by `buildEvidenceRecord` itself, called from `applyEvidenceToGates` — the builder is wired in, not merely documented and unit-tested, and `runCmd` carries `command`/`args`/`startedAt` so the provenance is real (a verdict derived from git OUTPUT passes its own ok/fail through `derived()`, so a `git diff` exit code never stands in for the gate verdict). The shape is asserted at the **hook boundary** (`scripts/test-evidence-runner.js` reads `domain-events.json` after a real hook run), because a pure-function assertion cannot see what the hooks actually persist. Records are append-only — a stored record is never rewritten in place, excerpts are clamped (`EXCERPT_MAX`) and secret material is redacted before it is persisted, and the host log stays bounded by `DOMAIN_EVENT_CAP` (oldest trimmed first). `evidenceDigest` is stable over **sorted** gates, so the same set of gates always hashes identically regardless of completion order.
22. **The docs-updated gate is diff-derived and fails closed**: its verdict comes from `evidenceDocsUpdated`, which diffs the **real** git range for doc-ish paths against, in order, `state.baseCommit` (explicit caller contract), the **run-start** `state.diffBase` (written by `recordRunDiffBase` from `startOrchestra`), or `HEAD` **plus the last commit** (`HEAD~1..HEAD`). The base is recorded at **run start, never at gate time**: with a gate-time `HEAD` default the committed range `HEAD...HEAD` is empty, so the gate could only ever see the uncommitted worktree and blocked every implementer who COMMITTED their docs — at verify AND review — with `reason: "no-doc-changes"`. A recorded base that does not resolve in the current tree (worktree/rebase drift) degrades to `HEAD` (state drift is not a git error), while an **explicit** `baseCommit` git cannot resolve still fails closed. The last-commit fallback only applies to a session with no recorded run base, so a real run never borrows the previous commit's docs as its own evidence. A git failure **inside** a repository is a FAIL with `reason: "git-error"` (fail closed, never an implicit pass); only a directory that is not a git repository at all yields `SKIPPED: skip-no-git`. The "progress-tracker mentioned in the summary" probe in `orchestra-quality-gate.js` is an **additional accept signal only** — it can add a pass, never mask a diff-derived FAIL.
23. **The security scan is core-loop and blocking on critical/high**: `security` is in `CORE_REQUIRED_GATES` (`evidence-runner.js`), so the default core loop scans on every final review — not enterprise-only. The scan walks dot-directories (`.github/...` included) and extensionless files (`.env`, `Dockerfile`), understands unquoted `KEY=value` secrets, and calls `checkOwaspTop10` (surfaced as **advisory** categories, never blocking). Only **critical/high** block (`evidenceSecurity.ok === false`); medium/low are reported as non-blocking. Self-scan false positives must be declared in `SELF_SCAN_EXCLUSIONS` with an id, a documented reason, a scoping file regex **and a rule/label regex** — a file-only entry silences every rule at every severity in that file, which is how a planted GitHub token in `security-scanner.js` stayed invisible (audit B3).
24. **CI secret scan and shellcheck are blocking, and CI cannot disagree with the loop**: `.github/workflows/ci.yml` runs `node scripts/scan-secrets.js --dir . --fail-on=high` as a required step — exit 1 on any high/critical finding, exit 2 on a usage error or an undocumented allowlist entry. `scripts/scan-secrets.js` is a thin CLI over the **same** `security-scanner.js` the loop uses, and the two now share its scope (the **workspace root**) and its allowlist reader (`loadSecretScanAllow`/`isAllowedFinding`/`parseAllowPattern` in `security-scanner.js`), so the in-loop `evidenceSecurity` gate and CI can never disagree: a `ghp_` token in `scripts/` blocks both, and an allowlist entry silences the same finding in both. False positives belong in `.secret-scan-allow` as `pattern | reason` (an entry with no reason is a hard error in BOTH); the narrow form `file:<sub> + label:<sub>` is required for executable trees, because a directory entry would silently allow a real secret dropped into it; findings inside the allowlist itself are reported as a non-blocking self-scan. `shellcheck` runs **blocking at `--severity=error`** (real shell defects: `local` outside a function, `$10` without braces); `node --check` covers `scripts/**`, `bundle/hooks/**` and `bundle/opencode/hooks/**`.
25. **The human-review queue has a real producer**: `pendingReview()` (`domain/review-queue.js`) is a pure projection of `store.loadEvents()` and opens on `review.requested` **or a `phase.outcome` with a `block` / `needs_human` decision**, closing on `review.resolved` or an `advance`. `block` is an opener because that is the decision `phase-outcome.js` really emits for a red required gate (`advance|block|fix`); with `needs_human` as the only opener the queue disagreed with `needsHuman()` in `orchestra-quality-gate.js` (which already treats `block` as needing a person), held nothing, and rendered "nothing is queued for triage" on every run — an inert feature. Since 2026-10-26 `recordPhaseOutcome` also **emits** the opener: every `phase.outcome` carries `payload.ticketId` (minted at intake by `startOrchestra` into `state.memory.ticketId`, `acCount` filled from the plan's `## Done when` by `countAcceptanceCriteria`), and a `block`/`needs_human` decision appends a `review.requested` event — ticket from memory, else a `BLOCKED` ticket with `humanReview.required` is created — so queue items dedup on a stable ticket key (`keyOf`). `scripts/test-review-queue.js` asserts that every decision `phase-outcome.js` can emit is classified by one side of the queue; `scripts/test-review-queue-producer.js` asserts the producer end-to-end. Rendering stays best-effort: lazy + try/catch, never able to change a gate verdict, the stdout envelope or the exit code (invariant 19).

26. **Handoff includes an evidence digest and work-item context**: the 2500-char handoff (`handoff-enforcer.js`) emitted at verify/review boundaries now carries a structured evidence digest (gate names + pass/fail, e.g. `tests:PASS docs-updated:FAIL security:PASS`) built by `buildHandoffEnforcement`, plus a work-item summary (`ticketId` from `state.memory.ticketId` or `state.goal`, AC count if available) so the next agent resumes with concrete proof, not bare bullets. The digest is clamped with `... [+N chars]` when it would exceed the limit. When `state.memory.fix_cycles` reaches 2 (`ESCALATION_AFTER_FIX_CYCLES`), both `buildPhaseHandoff` and `buildHandoffEnforcement` append an `Escalation (fix cycle N)` directive (root-cause, split scope, escalate to `grok-4.6` if still red); `handleFixRequired` increments the counter and stamps `fix_cycle` on the `fix_required` lifecycle event. Every handoff also carries the commit-discipline clause (`COMMIT_DISCIPLINE_CLAUSE`): commit claimed scope on the per-member branch/worktree first, then report the commit SHA — never report done with uncommitted work, destructive-git, or out-of-scope/foreign-worktree writes.

27. **Six-file context is validated at verify entry**: `context-detector.validateSixFileContext(cwd)` is invoked by `orchestra-subagent-stop.js` when the verify phase starts; it reads all six `context/*.md` files and returns `{files: [...], missing: [], progressTrackerTouched: boolean}` where `progressTrackerTouched` compares `progress-tracker.md` mtime against `state.memory.progressTrackerClaimedAt`. The result is recorded as `state.memory.progressTrackerTouchedAt` and any missing files are surfaced via `state.qualityGates.missingContext` for the verifier to see. A missing context file does not block the phase but is a visible quality signal.

28. **Memory retrieval is wired into session start and prompt building**: `memory-manager.buildMemoryContext(state)` calls `memory-index.searchMemoryIndex` with a query derived from `state.goal` / `state.activeWorkItem`, caps results at 3, and injects them as `state.memory.context`. `orchestra-prompt.js` and `orchestra-session-start.js` both call `buildMemoryContext` so the retrieved memories are available to the next agent. `semantic-memory.js` provides the BM25-lite token-overlap scoring, and `searchMemoryIndex` is hybrid: it fuses that JSON inverted index with a SQLite FTS5 mirror (`memory-fts.js`, built on `node:sqlite`) by reciprocal rank fusion. FTS is strictly best-effort — if `node:sqlite` is unavailable, the state dir is unwritable, or `PCORE_FTS_DISABLE=1` is set, retrieval degrades to the JSON index without throwing, and the write path still succeeds. Covered by `scripts/test-memory-retrieval.js` (semantic scoring) and `scripts/test-memory-hybrid.js` (dual write, prune sync, fusion ranking, fail-open, kill switch, mirror identity) — the path is exercised end-to-end, not merely unit-tested.

29. **Progress-tracker is touched when a phase claims it**: at verify entry, `progressTrackerClaimedAt` is set to `Date.now()` (or the existing `state.memory.progressTrackerClaimedAt` if already set), and `progressTrackerTouchedAt` records the validation timestamp. This allows `validateSixFileContext` to detect whether the file was modified since the claim — a meaningful proxy for "the verifier actually read it". The claim timestamp persists across the loop via `state.memory`.

30. **Git worktree isolation per run**: each orchestra run creates a git worktree at `.pcore/worktrees/<runId>/` checked out at the base commit (`worktree-manager.js`). This provides complete filesystem isolation between concurrent runs — each run has its own working directory, its own `.pcore/state/` for domain events, conductor runs, and review queues. Team-session claims, discussion threads, and wakes are carved OUT: one shared roster/thread/inbox across sessions (legacy worktree files merged into reads, writes always shared) so pairing survives worktree isolation. The worktree is created at run start (`ensureWorktree` in `orchestra-subagent-stop.js`) and cleaned up at run end (`cleanupWorktree`). `detectWorkspaceRoot` in `evidence-runner.js` uses `state.worktreePath` when available so evidence checks run in the correct worktree.

31. **Run-state partitioning by worktree**: domain events (`domain/store.js`), conductor runs (`conductor-state.js`), and review queues (`domain/review-queue.js`) all accept an optional `worktreePath` parameter. When provided, they read/write from `worktreePath/.pcore/state/` instead of the global state dir. Team-session claims, discussion threads, and wakes are carved OUT of this rule — always the shared team dir (legacy worktree files merged into reads) so cross-session pairing survives worktree isolation. This ensures concurrent runs have fully isolated state — domain events, review queues, and conductor run records never cross-contaminate.

32. **Parallel phase execution safety**: phases can run in parallel when the agent registry proves independence (`orchestra-spawn-matrix.js` `canRunInParallel`). Independence is determined by comparing files touched, gates accessed, and state keys used — no shared resources means safe parallelism. Team sessions add WIP gates (`spawn-adapter.js` `canDispatchInParallel`): same `claimKey` serializes, a shared `worktreePath` across different claims serializes (teammate worktree), and overlapping claimed scopes serialize (`SCOPE_CONFLICT` via `scopesOverlap`; fail-open to the registry gate on scope-check error). Gate enforcement still applies: a phase with failed gates blocks its dependents. The conductor (`orchestra-subagent-stop.js`) spawns independent phases concurrently when `canRunInParallel` returns true.

33. **Host-agnostic spawn adapter**: `spawn-adapter.js` abstracts subagent spawning across Cursor (Task tool), OpenCode (`subagent` tool + agent name; V1 name `task`), Qoder (Agent tool + `subagent_type`; hook stdin `agent_type` normalized by `io.js` `normalizeHookInput()`), Claude Code (native `Agent` tool + `subagent_type`; v2.1.63 renamed `Task`→`Agent`, alias kept), Codex (native `spawn_agent` tool + `agent_type`; `[features] multi_agent` stable/default-on), and Kiro (native `invoke_sub_agent` / per-agent `subagent/<name>`; conductor-driven, with `SubagentStop` normalization and `{decision:"block",reason}` resume instead of hook-synthesized spawns). All hosts return a normalized `{success, result, error, artifacts}` response. Spawn provenance (`buildSpawnProvenance`) passes `member`/`team`/`claimKey` through additively, and `spawn()` inherits the caller's `--member` assignment from the payload or the `PCORE_MEMBER_NAME`/`PCORE_TEAM_NAME`/`PCORE_MEMBER_ROLE` env chain (keys added only when a value exists, so team-less payloads stay byte-identical). The adapter is a pure abstraction — platform-specific logic is confined to the adapter, keeping the conductor platform-agnostic. **Wired into hook chain**: for Cursor, OpenCode, Qoder, Claude Code, and Codex, `orchestra-subagent-stop.js` calls `spawnSubagent()` (which uses `spawnAdapter.spawn()`) at phase transitions, fix loops, and parallel phases with host detection via environment variables and `state.host`. Kiro deliberately skips adapter emission while preserving state/phase bookkeeping; its conductor invokes `subagent/<name>` natively, and block/resume uses `{decision:"block", reason}`.

34. **MCP server contract**: the MCP server (`mcp-server.js`) exposes run/status/gates/history via read-only resources (`run://<runId>`, `run://<runId>/gates`, `run://<runId>/evidence`, `run://<runId>/handoff`) and tools (`get_run_status`, `get_gate_results`, `get_evidence`, `list_runs`). It reads from worktree-partitioned state (conductor-runs, domain-events) and never mutates run state. **Knowledge tools** (`knowledge-tools.js`) extend the same server with a project-doc surface for remote connectors: read-only `search_docs`/`read_doc`/`read_context`/`search_memory` over an allowlist (`docs/**`, `context/*.md`, top-level markdown; secret-named and out-of-root paths denied; 200 KB cap). The **write side is a store, never a file edit**: `share_knowledge` queues a `pending` row, `review_knowledge` flips status (`approved`/`rejected`/`applied`), `list_knowledge` reads back — all in the SQLite database `knowledge-store.js` maintains at `~/.pcore/state/knowledge.db` (lazy `node:sqlite`, JSON-inbox fallback on a Node without it, pre-existing `knowledge-inbox.json` imported once), with every row partitioned by `project.slug` so one connector cannot read another project's data. The same store backs **chat threads + pairing** (`start_thread`/`post_message`/`get_thread`/`list_threads`/`pair_thread`/`list_pairs`) so a conversation started in a remote connector can be resumed by id or external binding in the local CLI. The server also serves the MCP **`prompts` capability** (`master-prompts.js`): project-aware `orchestra_plan`/`orchestra_implement`/`orchestra_verify`/`orchestra_review`/`project_knowledge` masters that embed project identity + `approved` knowledge, over `prompts/list`/`prompts/get` and the `get_master_prompt`/`list_master_prompts` tools. **The server never edits docs, context, or hook state directly, because a remote client is untrusted input** — it records status; a human or phase reads `approved` rows and edits files. Two transports share one `McpServer` class (capabilities `resources`+`tools`+`prompts`) so the surface cannot drift: stdio (`start()`, auto-started on run start via `orchestra-prompt.js`, stopped on run end via `orchestra-subagent-stop.js`) and **Streamable HTTP** (`startHttp()` — the mode ChatGPT/Claude remote connectors require; loopback bind needs no auth, any non-loopback bind refuses to start without `PCORE_MCP_TOKEN`; stateless per-request). CLIs: `scripts/mcp-knowledge-server.js` (one-shot), `scripts/mcp-service.sh` (managed systemd/launchd/nohup service + `cloudflared` `tunnel`, loopback default, `--expose` refuses without a token), `scripts/mcp-register.js` (idempotent `mcpServers` registration into `.mcp.json`/`~/.cursor/mcp.json`). Docs: `docs/mcp-chatgpt.md`. Module-level `Map` tracks stdio instances per `runId`; `process.on('exit'/'SIGTERM'/'SIGINT')` ensures cleanup on crash. Tests: `test-mcp-knowledge.js`, `test-mcp-knowledge-store.js`, `test-mcp-prompts.js`, `test-mcp-service.sh`.

35. **Studio is a separate read-only application that consumes the run store (conductor-runs, domain-events, orchestra-tokens, orchestra-history) without writing to any hook state. It discovers worktree-partitioned state directories server-side — `server/state-dirs.js` is the sole discovery owner, exposed to the client via `GET /api/state-dirs`; the former client module `studio/src/lib/stateResolver.ts` was deleted (Node `fs`/`child_process` cannot run in the browser) — and provides a visual dashboard for WorkItems, runs, gates, evidence, reviews, and tokens. Studio installs via `install.sh --studio` and launches via `orchestra-studio`.**

36. **Studio v2 server is read-only over hook state.** `server/studio-api.js` binds `127.0.0.1` (never a remote interface by default — no `--host` flag), serves the SPA plus `/api/*`, and reads conductor/domain/token state through the moved data-layer readers only (`server/readers.js`, ported from `studio/src/lib/`) — no raw writes to any hook state file, and none in `server/` at all. The single write path is `PATCH /api/workitems/:id`, which validates the domain transition (table-driven by `ALLOWED_TRANSITIONS`, with TRIAGE↔DRAFT and NEEDS_HUMAN↔BLOCKED mapped) and appends a domain event through `store.appendEvent` (invariant 19's sole writer). `server/ws.js` replays derived `phase.*` / `gate.*` / `run.completed` events at `/api/ws` plus 1:1 `discussion.posted` / `discussion.resolved` / `discussion.reaction` thread events (`runId` null, keyed by message id + team), accepts no mutations, and filters per connection via `?type=` / `?team=` (`parseWsFilter` + `matchWsEvent`; empty filter subscribes to all, so the Studio loopback story is unchanged); `server/graph-builder.js` is a pure function (no fs, no clock, deterministic). State files are written only by hooks via Phase 0 safe-write; the server never bypasses `store.appendEvent`. Spec: `docs/studio-v2-architecture.md` §8.

37. **Tool-surface access control uses a registry gate, not dispatch-layer edits.** Tool access restrictions (e.g. sale-only catalog tools) are enforced by a descriptor flag (`saleOnly`) on the tool registration + a single-preset gate key in `checkPermissions`, keyed by slug with no role escape. The dispatch layer (`executeTools`, `getJsonSchemas`) is never edited for access control -- consumers are limited to the registry's context-aware call sites. The system prompt (`general-system-prompt.md`) is aligned to the actual tool surface so it never advertises removed tools. The gate may key on a single preset identifier; adding a second preset of the same class must convert to set-membership. Reference: a sibling project's catalog tools marked `saleOnly: true`, removed from general context (absent, not refusal-guarded); all client entry points funnel the same choke point.

38. **Conductor artifacts live in durable storage, never /tmp.** Plan, baseline, and live-proof artifacts resolve through `plan-artifact.js` `resolveArtifactDir()`: `<workspace>/data/conductor` first (survives /tmp wipes), then `PCORE_ARTIFACT_DIR`, then the global state plans dir — a candidate under the OS temp dir is rejected and falls through. All artifact writes go through safe-write `atomicWrite` (invariant 15); artifact names are basename-confined (no traversal). Covered by `scripts/test-plan-artifact.js`.

39. **Live proof outranks fixtures for live targets.** An ops script whose production path is authenticated HTTP (or any live target) is proven only by a real run on the target box showing both the failure path and the fixed path — fixture-only green is insufficient evidence. The run is pinned as `evidence-runner.js` `liveProofRecord{target, authed, realRun}` (target names the box, authed whether production auth was carried, realRun that a real command executed); the verifier's live-proof row fails without it. Covered by the verifier `## Live-proof bar` section.

40. **Environment deltas are recorded before adjudication, never fixed by weakening checks.** When a check passes in one environment but fails in another, the verifier records the delta (runtime version, dependency tree, env/secret names only, network reachability, filesystem paths) under Gaps first. A failure explained entirely by a recorded delta is an environment gap — fix the environment or pin the dependency. Target projects carry the `## Environment Divergence` template block in `templates/context/ai-workflow-rules.md`. Covered by the verifier `## Environment-divergence checklist` section.

41. **Session wakes nudge within a team, never across teams; learning candidates never auto-apply.** A wake (`session-wake.js` → `team-wakes.jsonl`, shared team inbox, invariants 15 + 30/31 carve-out) is requested only between two live claim slots of the SAME team — same-team slots pair across workspaces and projects (the shared state dir is the trust root). A team mismatch returns `WAKE_CROSS_SCOPE` with a `wake.denied` audit and no delivery. At most `WAKE_RATE_MAX` (5) requests per author claim key per rolling hour (`WAKE_THROTTLED` + `wake.throttled` past it); only the target slot holder can ack (`WAKE_DENIED` otherwise). Wakes carry the discussion context that caused them (`threadId`/`messageId`/`topic`/`topology`) and `team-discussion.js` `getThread` re-opens that view read-only. Triggers are fail-open and never throw: discussion `@mention` → wake, dispatch grant → assign wake, phase-outcome `block`/`escalate` → leader/HOD wake (lazy require inside `recordPhaseOutcome`, invariant 19 preserved). `server/ws.js` replays `wake.*` 1:1 (`runId` null, wake id + team keyed) through the same `?type=`/`?team=` filter matrix, still server→client only with no mutations. Learning rides the same channel: `recordSessionOutcome` `learned` action (`session.learned` with additive `{outcome, lessons, threadRef}`) feeds pure `distillLearnings` (throttle/denied/resolved-thread/escalation/session-lesson rules) merged into `learn-candidates.json` in the durable artifact dir (ring-capped, invariant 15/38); `approveCandidate` flips `pending` → `approved`/`rejected` only with an explicit human `{decision, by}` (`LEARNING_NEEDS_HUMAN` otherwise). Learnings are now risk-tiered (`classifyRisk`): only reversible coordination kinds (`AUTO_KINDS`) may be adopted without a human via `autoApply`, and anything touching secrets, permissions, destructive commands, deploy, auth, **a quality gate, or how often the agent asks the user** (`GATED_KEYWORDS`) stays pending for `approve`. `decayStale` expires adopted patterns not re-confirmed within `ttlDays` (default 45) so a learning system cannot fossilize into a wrong one. Covered by `scripts/test-session-wake.js` (67 checks) + `scripts/test-learning-loop.js` (31 checks).
42. **The per-request prompt index is a budgeted, ownership-scoped surface.** OpenCode inlines name+description of every non-hidden agent and every discovered skill into EVERY request, so an unhidden specialist tree is charged per call, per model, forever (measured: 182 agents ~10.3K tok + 106 skills ~8.6K tok = ~18.9K tok/request on a live host, 102 of those skills permission-DENIED). Rules: every mirrored subagent carries `hidden: true` (generated by `scripts/sync-opencode-agents.js`); hidden agents remain spawnable by path-qualified id; discovery moves to `<config>/lazy/agent-index.md` + `lazy/skill-index.json`; `INDEXED_SKILLS` owns the physical skill set. `scripts/lib/opencode-agent-ownership.js` derives exact managed agent paths from `bundle/opencode/agents`, while the managed autonomy profile supplies the config-agent names; context diet/model assignment may remove models, normalize hidden/steps, neutralize docs, or delete explicit legacy paths only within those sets. Directory presence and frontmatter never establish ownership, foreign files and config-agent policy stay unchanged, and managed paths retain no-follow checks. Gate: `scripts/orchestra-context-diet.js --check`.
43. **Step ceilings bound worst-case request burn because free pools are limited per day by request count.** `scripts/lib/context-budget.js` owns the role caps (conductor 80, phase/stage 40, specialist 20), `clampSteps` never raises a value, and the caps live in the SSOT agent files. `bundle/hooks/lib/request-budget.js` (+ mirror, invariant 18) counts calls per UTC day per pool, but enforces the 600/pool and 1200/account ceilings only on pools `isFreePool()` classifies as free. Classification combines free-name suffixes with a `KNOWN_FREE`-aligned explicit list that includes `opencode/big-pickle`. OpenCode `#variant` selections normalize to their base pool before charging, classification, account aggregation, and quota latching. The ledger retains at most 32 pool rows through one deterministic highest-call/lexical-tie projection shared by `chargeCall`, canonical `opencode/*` database sync, and read-only reconciliation gates. A complete database query owns canonical OpenCode calls, including zero for disappeared pools; non-OpenCode scopes and non-call state stay ledger-owned. Non-free providers such as NVIDIA and Kiro remain observed but uncapped by this generic guard. The free account bucket outranks any single free pool, quota-day latches apply only to free pools, and the third identical dispatch is refused for every provider. Task/agent/cost/retry and loop safeguards remain separate. An unreadable or corrupt ledger fails open and never blocks real work.
44. **Startup weight is measured, and repair is scoped to what is safe.** `scripts/orchestra-startup-doctor.js` reports state-dir weight (session DB, WAL, legacy storage, logs, tool-output), inotify headroom (`max_user_instances` exhaustion shows up as sluggish first turns and "failed to subscribe", not as an error), watched skill files, per-request index cost, and per-day free-pool counts read straight from `opencode.db`. `--repair` performs only reversible maintenance (prune old config backups keeping 3, `VACUUM`/`ANALYZE`, trim logs/tool-output by age); worktrees and session history are reported and never deleted. `update: disable` and `warming: false` stay pinned, because a startup models.dev fetch timed out at 10s repeatedly and warming issues real model requests to keep sessions warm.
45. **Installer check is selected-host, complete, read-only, and no-follow.** `install.sh --check` and `install.ps1 -Check` call the same `scripts/check-installed-outputs.js` validator. For every selected installed host it compares all installer-owned copied trees, generated agents, and managed hook/config portions; missing, stale, differing, manifest-proven extra outputs, and any symbolic link at a managed source/destination component exit 1. Roots and nested components are inspected with `lstat` semantics before reads or traversal; this includes Kiro's `orchestra-agent-src`, generated JSON, and `.orchestra-managed-agents.json`. Reports quote paths and escape controls/non-ASCII as one deterministic line without file contents. A not-yet-installed host exits clean. Runtime state and unrelated user files, custom agents, custom skills, and config fields are excluded. Check mode never repairs, generates, or writes; ordinary Kiro generation also rejects managed links before mutation and removes only manifest-owned retired files.
46. **Design First is a BUILD gate for user-facing work.** The product-owner-approved PRD precedes a clickable UI draft; the user must confirm the visual flow before implementation begins. Planner and architect record this evidence, implementers do not bypass it, and verifier/reviewer reject completion when a user-facing BUILD lacks the confirmation. Non-UI installer and harness work records the gate as not applicable rather than fabricating UI evidence.
47. **Execution budgets are hierarchical and concurrency-safe.** `execution-budget.js` creates the state parent before taking the advisory lock, then performs one locked read→mutate→evaluate→atomic-write transaction; lock/write failure remains fail-open. It independently enforces task, per-run agent, model-hour, project-day, project-month, global UTC-day, and global calendar-month counters with 85% warnings. Persisted task, agent, and model limits are tightening-only; `checkBudget` applies the same projection without writing. `spawn-adapter.js` resolves worktree first, then a validated project identity root before workspace/root signals and generic cwd fallbacks; the phase hook forwards state, and budget/loop denials never enter raw-host fallback. Legacy counter aliases remain readable and dual-written, and Cursor/OpenCode copies stay byte-identical under invariant 18.

---

## Agent Tool Access Architecture

All agents run with full tool access (not readonly):
- Read, Write, Shell/Bash, Web Search, Web Fetch, Subagent
- Core orchestra agents: planner, implementer, verifier, reviewer
- No readonly restrictions on any agent
- All agents can autonomously build, test, commit, push, and deploy

---

## 7-Phase SDLC Architecture

Full agent-deployable SDLC architecture:

- **Control plane**: peter-pa (agents build, test, commit, push, prepare deploy packages)
- **Deploy target**: pcore-server (agents execute deploy when Peter says "deploy now")
- **7 SDLC phases**: PLAN → DESIGN → BUILD → TEST → REVIEW → DEPLOY → OPERATE
- **14 SDLC agents**: all with full tool access (read, write, bash, web_search, web_fetch, subagent)
- **Peter's preferences** (safety lines, not blockers):
  - No secrets in code, docs, commits, evidence
  - Deploy only on Peter's explicit "deploy now" command
  - No direct `sqlite3.connect` in `zolai/` code
  - No force-push to main/master
  - No sshd, port 22, EC2 security group changes

---

## NVIDIA Provider Proxy — Multi-Key Architecture

Orchestra agents use the shared NVIDIA NIM proxy:

- **Proxy**: `127.0.0.1:4310` → `https://integrate.api.nvidia.com`
- **Keys**: `/var/lib/openbot/.config/secrets/nvidia-keys.txt` (hot-reload 15s)
- **Service**: `openbot-nim-proxy.service` (User=openbot)
- **Multi-key rotation**: round-robin, 429 cooldown 45s, 401/403 cooldown 5min, 5xx patient retry
- **OpenCode config**: `providers.nvidia.settings.baseURL = http://127.0.0.1:4310/v1`
- **Docs**: `nim-proxy/NVIDIA-PROXY-PLATFORM-SETUP.md`
