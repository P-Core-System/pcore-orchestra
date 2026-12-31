# Changelog

All notable changes to **P-Core Orchestra** are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **v3.8.0 (2026-10-31) is the first annotated git tag.** Releases before this
> file was adopted (2026-10-26) were never tagged; the 3.7.0 entry below is a
> curated summary of the state at that date, not a commit boundary, so no
> retroactive `v3.7.0` tag was fabricated. Pre-3.7.0 history is thematic and lives
> in full in `git log` and `docs/index.md` (historical plans and audits).

## [Unreleased]

## [3.10.2] - 2026-12-31

> The `3.10.2` version link is the conventional post-publication target. Its
> presence does not assert that the remote `v3.10.2` tag or release already exists.

### Added
- **Kiro V3 host integration** — flat discoverable agent JSON, standalone PascalCase
  hooks, native subagent continuation, scoped permission rules, health and lifecycle
  checks, and source-mapped uninstall behavior now cover Kiro without installing its
  retired YAML, CLI, crew, or Cursor autonomy formats.
- **Governance and evaluation controls** — execution budgets and records, loop
  detection, governed project-scoped memory, agent contracts, strategic domain
  entities/events, security and observability evidence, UAT/post-deploy stages, and
  the OpenBot P-Core agents and local operational skills extend the harness.
- **Request-budget and context-diet tooling** — per-day free-pool accounting,
  duplicate-work checks, canonical OpenCode database reconciliation, bounded agent
  step ceilings, lazy specialist indexing, startup diagnostics, and DeepAI Code host
  parity reduce request and prompt-index waste.
- **Team and Studio reliability features** — recipient session auto-activation,
  SQLite session storage, WebSocket listener recovery, and repository-scoped Studio
  state/service handling improve multi-session coordination.
- **Design First workflow** — UI work now requires an approved PRD, a rendered draft,
  visual and flow confirmation, and defined tokens/components before BUILD begins.

### Changed
- **Seven-stage and five-step workflow guidance** — host mirrors, agent registries,
  stage agents, approval gates, ordered requirement/deletion/simplification/
  acceleration/automation evidence, model-neutral prompts, and on-demand context
  loading are synchronized across supported hosts while the core loop remains
  compatible.
- **Atomic state and accounting paths** — shared state, execution records, and
  hierarchical task/agent/model/project/global budgets use advisory locks plus
  atomic writes; project limits persist across resumed dispatches and concurrent
  writers retain their updates.
- **Dependencies and release security** — transitive `cross-spawn` and `ws` security
  updates, corrected scanner allowances, and health/sync coverage keep required
  security and generated-output gates aligned.

### Fixed
- **Managed hooks now upgrade safely and consistently** — reinstall refreshes stale
  complete Orchestra entries and removes duplicate managed entries while preserving
  foreign hooks and mixed managed/foreign groups. One explicit, non-executing
  ownership parser and serializer is shared by Qoder, Claude, and Kiro generation
  and by installer checks: slash-based POSIX targets retain case-sensitive identity,
  Windows drive and UNC targets retain case-insensitive separator semantics, and
  unsupported device paths, unknown launchers, shell syntax, and spoofed roots stay
  foreign. Generated paths with spaces are quoted without execution; Bash and
  PowerShell installer/check projections agree. The OpenCode permission oracle now
  bounds each child attempt and reports duration, status, signal, stage, and retained
  failure evidence, exposing isolated-HOME service-port conflicts instead of timing
  out without a cause.
- **Installer checks are complete and read-only** — selected-host `--check` validates
  managed outputs for Cursor, OpenCode, Qoder, Claude, Codex, and Kiro, rejects linked
  managed paths before traversal, escapes hostile filenames, and preserves unrelated
  user files. Bash dry-run now reports real file/directory and hook-merge previews;
  OpenCode and npm version probes run with isolated temporary HOME, TMPDIR, XDG,
  config, and cache paths. Success, helper failure, TERM, and INT tests prove the
  full disposable root is removed and caller roots stay unchanged.
- **Managed-output projections now match installation semantics** — OpenCode install
  and check share one pure post-migration/profile/sanitization projection and one
  deterministic lazy catalog, honor the selected config directory on Bash and
  PowerShell, and preserve foreign providers, models, permissions, hooks, fields,
  and files. Fresh hermetic installs pass immediate and repeated checks across all
  six hosts. Codex strictly validates managed core TOML while warning on malformed
  foreign files, Cursor model setup remains guidance rather than requiring every
  agent to carry one of five obsolete pins, and OpenCode upgrades fail unless the
  active PATH binary reports the requested stable version.
- **OpenCode agent ownership is explicit** — install and context-diet derive the
  managed path manifest from the trusted OpenCode bundle before model removal,
  hidden/step normalization, reference-doc neutralization, or stale managed-file
  cleanup. Foreign root and nested agents are no longer inferred from directory
  presence or frontmatter and remain byte-identical through Bash/PowerShell
  install, reinstall, health, diet, scoped uninstall, and repeated all-host
  checks. Managed links remain rejected before traversal.
- **Budget enforcement cannot be bypassed by aliases or variants** — free-pool
  classification, model normalization, empty-database truth, deterministic row caps,
  account latches, and canonical reconciliation now agree across status, check,
  verify, sync, and runtime spawn paths without capping paid providers.
- **Memory and records preserve isolation under load** — every supplied memory filter
  is intersected, explicit-ID lookup is linear, and concurrent execution-record
  transactions preserve records and indexes.
- **Host and generated-tree drift** — Kiro stage coverage, OpenCode spawn/permission
  routing, Claude/Codex/Qoder mirrors, registry allowlists, health paths, and
  host-neutral skill instructions now match their source contracts.
- **Team activation and Studio scoping regressions** — sender sessions are excluded,
  activation deduplication and secret scanning are corrected, listeners recover, and
  state no longer crosses repository scope.

### Security
- **State, scanner, and installer boundaries were tightened** — safe-write corruption
  quarantine, critical/high secret scanning, scoped Kiro permissions, linked-path
  rejection, and dependency advisory fixes close the post-3.10.1 findings without
  weakening fail-open hook behavior.

## [3.10.1] - 2026-11-16

### Added
- **SDLC 7-stage SDLC migration** — the core loop now defaults to PLAN→DESIGN→BUILD→TEST→REVIEW→DEPLOY→OPERATE with role-based approval gates and stage agents (ai-trigger, product-owner/architect, tech-lead, coding-agent, qa-agent, auto-retry, review-agent, release-agent, release-manager, sre-agent, sre-agent-2, on-call-engineer); hook-library foundation (constants, phase-engine, phase-outcome, subagent-stop); all 5 hosts Cursor/OpenCode/Qoder/Claude/Codex; registry 162→171 agents; core 4-loop backward compat preserved.

### Changed
- **Version bump** — pcore-orchestra released as 3.10.1 (patch); version strings synced across package.json, project.yaml, README, SECURITY.md, and docs.

## [3.10.0] - 2026-11-10

### Added
- **Team loop (Wave2/Wave3) + loop guardrails.** Named team sessions with HOD
  assignment (`backlogByMember`), `dispatch --team` fan-out, directional
  discussion threads (`team-discussion.js`, leader-push/member-pull), teammate
  wake nudges with scope/rate guards (`session-wake.js`), human-gated learning
  distillation (`distill-learnings.js`), and Studio live replay of
  `discussion.*`/`wake.*`; plus one-run-one-holder resume-collision guard,
  durable conductor artifact dir (`data/conductor/`, never `/tmp`), baseline
  adjudication (new-vs-foreign), live-proof bar, and environment-divergence
  checklist. Covered by `test-team-discussion.js` (59 checks),
  `test-session-wake.js` (65 checks), `test-learning-loop.js`,
  `test-resume-collision.js`, `test-plan-artifact.js`,
  `test-baseline-adjudication.js`, all wired into CI (invariants 30–41).
- **MCP knowledge hub — SQLite store, chat threads, project pairing, and master prompts.** The orchestra MCP server is now a two-way knowledge hub a remote connector (ChatGPT/Gemini) and a local CLI/IDE can both use, scoped per project:
  - **`bundle/hooks/lib/knowledge-store.js`** (mirrored) replaces the unbounded, lock-free `knowledge-inbox.json` with a `node:sqlite` database at `~/.pcore/state/knowledge.db`, every row partitioned by `project.slug`, with indexed `status`/`ts` and tables for `knowledge`, `chat_threads`, `chat_messages`, and `pairs`. It degrades gracefully to the JSON inbox on a Node without `node:sqlite`, and imports any pre-existing `knowledge-inbox.json` once into the table.
  - **New MCP tools**: `review_knowledge` (the missing human-review gate — promote `pending`→`approved`/`rejected`/`applied` without ever writing docs/context), plus the chat/pairing surface `start_thread`, `post_message`, `get_thread` (resume by thread id *or* by an external conversation binding), `list_threads`, `pair_thread`, `list_pairs`.
  - **First-class MCP `prompts` capability**: the server now advertises `prompts` and serves `bundle/hooks/lib/master-prompts.js` — project-aware plan/implement/verify/review/knowledge master prompts that embed the project identity and any `approved` knowledge. Reachable over both `prompts/list`/`prompts/get` and the `get_master_prompt` / `list_master_prompts` tools.
  - **`scripts/mcp-service.sh`** manages the Streamable-HTTP hub as a systemd/launchd/nohup service (loopback by default; a non-loopback bind is refused without a bearer token, mirroring the server's own guard) with a best-effort `tunnel` command that fronts the port with `cloudflared` for remote connectors.
  - **`scripts/mcp-register.js`** idempotently writes the stdio (or tunneled-HTTP) server into an `mcpServers` config (`.mcp.json` / `~/.cursor/mcp.json`) that Cursor, Claude Code, and Qoder read, preserving unrelated entries.
  - Covered by `test-mcp-knowledge-store.js`, `test-mcp-prompts.js`, and `test-mcp-service.sh`, all wired into CI.
- **CI now syntax- and lint-checks the PowerShell installers** — `scripts/lint-install-ps1.sh` (wired into the `test` job's hook-suites step) runs the PowerShell AST parser over `install.ps1` + `scripts/*.ps1` (a parse error fails CI, catching hand-edit breakage that no Linux/macOS test could otherwise see) and then PSScriptAnalyzer, using `scripts/psscriptanalyzer-settings.psd1` to suppress installer-inappropriate rules. ERROR-severity findings are blocking; WARNINGs are reported but non-blocking; the gate degrades to a clean SKIP when `pwsh`/the analyzer are unavailable so it never false-reddies an offline runner (#28).

### Fixed
- **`install.sh` no longer clobbers the user's global git `core.excludesfile`** — it now sets it only when currently unset (or already pointing at the orchestra ignore) and otherwise keeps the existing value with guidance to merge manually (#15).
- **`~/.agents/skills` is host-independent** — the shared Agent Skills discovery dir is now a copy from `bundle/skills` instead of a symlink to whichever host installed last, so removing/reinstalling one host no longer dangles it for the others; on uninstall each shared entry is pruned only once no remaining host still provides it (#26).
- **`--project` installs the bridge into the current repo** — the target is now `$PWD` (or an explicit `--project-dir PATH`) instead of the orchestra clone's parent directory; running it inside the clone is refused unless `--force-project` is passed (#22).
- **`install.sh --studio` Cursor dist path** — both host `studio/` parents are created before the copy, so the dashboard lands at `<host>/studio/dist/index.html` (matching the README) rather than one level too high (#19).
- **OpenCode agent model-strip no longer needs python3** — the frontmatter `model: opencode/…` cleanup runs through `node` (which the installer already requires) instead of a `python3` heredoc, so a machine without python3 can no longer abort the OpenCode install under `set -e` (#27).
- **`opencode-maintenance.sh` is scoped to `--opencode`** — a single-host install (e.g. `--cursor`) no longer drops unrelated files into `~/.local/bin`; the copy and its closing summary line are both gated on the OpenCode install flag (#24).
- **`ensure-opencode-latest.sh` verifies the upgrade instead of trusting it** — bun and npm results are now checked (`if cmd; then`), the `curl | bash` fallback is off unless `--allow-remote-script` is passed, a post-install `WARN` fires when the landed version differs from the registry tag, and `install.sh --dry-run` previews the upgrade via `--check` (#23).
- **`install.sh --mcp` produces a working MCP server** — the installed `hooks/lib/mcp-server.js` is now a launcher that boots the clone's real server (so `@modelcontextprotocol/sdk` resolves from the clone's `node_modules`, which a plain copy into the host dir could never reach); `npm install` failures are surfaced instead of swallowed via `2>/dev/null`, and the SDK's resolvability is verified before and after writing the launcher (#16).
- **`orchestra-health.js` no longer false-alarms on a fresh install and now checks every agent** — the memory file is treated as optional (`INFO … created on first run` instead of `MISS`, since `orchestra-memory.js` seeds it lazily), and the agent check reads `bundle/agent-registry.json` and cross-checks all 160 agents (printing `N/160 present`) instead of a hard-coded 27, degrading to the core-hook subset only when the clone isn't locatable (#25).
- **Codex TOML agents no longer carry Cursor-specific model/spawn guidance** — `sync-codex-agents.js` now rewrites each agent's `## Model`/`## Models` section (which named `composer-2.5`/`grok-4.6`, the Cursor "Other Models" pool, and the "Cursor Task vs OpenCode" spawn note) to a Codex-neutral "inherits the session model" note and scrubs the remaining Cursor tokens, preserving non-model role lines; a new `test-codex-sync.js` assertion fails if any generated TOML mentions those phrases (#38).
- **`install.ps1` no longer installs Qoder `agents\references\`** — after copying the Qoder agent tree, the Windows installer now strips `agents\references` (mirroring `install.sh`), so the no-frontmatter references doc can't be parsed as an agent config and abort Qoder headless runs with "Operation aborted" (#17).
- **`install.ps1` project bridge matches `install.sh`** — added `-ProjectDir PATH` and `-ForceProject`; `-Project` now resolves its target from `-ProjectDir` else the current directory (not the clone's parent) and **refuses to write the bridge into the orchestra clone itself** unless `-ForceProject` is passed. A new static `test-install-ps1-parity.sh` (runs in CI, since install.ps1 can't execute on Linux/macOS) guards both this and the #17 references strip against drift from `install.sh` (#22).

## [3.9.0] - 2026-10-31

### Added
- **`install.sh --uninstall`** — manifest-driven removal that deletes only Orchestra-owned files across all five hosts (never user-authored agents/skills) and restores merged `settings.json` / `hooks.json` / `opencode.json` from the `.bak-*` / `.bak.*` backups the installers wrote. Scope per host (`--cursor`, …) and combine with `--studio` to tear down the service.
- **CI `installer-smoke` job** — runs `install.sh` end to end (preflight + dry-run + a real offline install into a throwaway `$HOME` + `orchestra-health.js` + uninstall) on an **ubuntu + macOS** matrix; `main` now also builds on **push**, not just PR/manual dispatch.

### Changed
- **`install.sh` preflight** — fails fast, before touching any global config, on an unsupported OS (routes Windows users to `install.ps1`), missing `git`, or Node < 18.
- **README / `AGENTS.md`** — quick start pins the clone to the `v3.9.0` tag (`git clone --branch v3.9.0 --depth 1 …`) with a Releases badge; the Uninstall section documents `--uninstall`; the AGENTS command list is updated to five hosts.

## [3.8.0] - 2026-10-31

### Added
- **Claude Code + Codex CLI installer support** (`--claude` / `--codex`, both included in `--all`) — flat mirrors generated by `scripts/sync-claude-agents.js` (160 markdown agents; `disallowedTools` for readonly, `permissionMode: acceptEdits` for writable) and `scripts/sync-codex-agents.js` (160 TOML agents with TOML-safe `developer_instructions`); `scripts/merge-claude-settings.js` merges the four hook events into `~/.claude/settings.json` with backup + idempotency; `health-claude.js` / `health-codex.js`; Windows parity in `install.ps1` (issue #14)
- **`orchestra-install` skill** — an agent-facing install/setup/repair/upgrade playbook for all five hosts, shipped to every host skill tree and linked under `~/.agents/skills`
- Claude Code `SubagentStop` blocks now emit `decision:"block"` + `reason` (Cursor/Qoder/OpenCode keep `followup_message`); the `Stop` hook honors `stop_hook_active` to prevent nudge loops
- `CLAUDE_CODE_SESSION_ID` seeds the shared session state so Claude hook processes share one run

### Changed
- **Verdict-accurate phase outcomes** — `phase-outcome.js` now reads the last line carrying a phase token instead of scanning the whole output, so quoted `VERIFY_FAIL` text cannot force a fix replay and a trailing `VERIFY_PASS` wins; tokens are phase-scoped.
- **Binary verification/review rubrics** — verifier and reviewer agents ship explicit verdict discipline (final line is the verdict), PASS/FAIL evidence tables, and a fix-cycle escalation directive.
- **Lossless agent mirrors** — `sync-opencode-agents.js` preserves invested step budgets, gained `--check` drift detection, and core agent bodies are identical across Cursor, OpenCode, and Qoder (`scripts/test-agent-sync.js` guards parity).
- **Open-source publish** — project promoted to `production`/`stable`; version cut to **3.8.0** across `package.json`, `project.yaml`, README, and docs; `package.json` gained `repository` / `homepage` / `bugs` publish metadata; stale `docs/01` host rows corrected (Claude Code and Codex are now installed by `install.sh`, no longer "documented only").

### Fixed
- MCP `start()` no longer returns an internal record when two implicit starts collide in the same millisecond — callers always get a handle with `close()`; implicit run IDs are sequence-suffixed
- `scripts/studio-service.sh` uses a numeric `-lt` comparison in the `--port` scan, clearing the blocking shellcheck (`SC2071`) lint gate
- Bundled-skill dead relative links now point at upstream docs URLs (Cloudflare Access/WARP/WebSockets, n8n expressions); the macOS canvas example path is `$HOME`-generic (issue #12)
- Stale OpenCode V1 `task` tool / `task_id` guidance in the `orchestra-loop` skill (now `subagent` + `sessionID`)

## [3.7.0] - 2026-10-26

### Added
- **MCP knowledge server** — `search_docs` / `read_doc` / `read_context` / `search_memory` over a strict allowlist plus `share_knowledge` / `list_knowledge` into a pending-review inbox; Streamable HTTP transport (`startHttp()`, bearer-token policy for non-loopback binds) so ChatGPT and other remote MCP connectors can attach; guide in `docs/mcp-chatgpt.md`
- **Qoder CLI as the third installed host** — converted agent frontmatter (`scripts/sync-qoder-agents.js`, CI drift gate), PascalCase hooks merged into `~/.qoder/settings.json` (`scripts/merge-qoder-settings.js`), `agent_type` stdin shim, one-state-session-per-conversation fix
- **Claude Code + Codex native spawn bridge** (five-host matrix) — `Agent` + `subagent_type` (Claude Code, v2.1.63 `Task`→`Agent` rename) and `spawn_agent` + `agent_type` (Codex, `multi_agent` stable) replace the old MCP `tools/call` fallback; contracts verified against current vendor docs
- **OpenCode V1→V2 config migration** — `scripts/lib/opencode-v2.js` normalizes legacy `opencode.json` (behavior-preserving, oracle-tested), with a downgrade-guarded CLI updater (`scripts/ensure-opencode-latest.sh`) targeting `@opencode/cli`
- Free-model pool rotation for OpenCode — weekly refresh/apply with probe validation and systemd/cron schedule (`scripts/update-free-models.sh`)
- Studio dashboard (`studio/`), harness-observability log, heartbeat/stall handling, quality-gate evidence runner (`evidence-runner.js`)

### Changed
- OpenCode spawn contract: conductor and hooks emit **`subagent`** (V2 native) instead of the V1 `task` tool; all 160 agents keep V1 `permission:` frontmatter as the reliable form (RC1–RC5 permission rework, verified at v2.0.29 and re-checked on 2.1.4)
- Hooks config version corrected to Cursor-required `version: 1`; session continuity keys on `conversation_id`
- Security scanner and CI share one scope + one allowlist: `scan-secrets.js` and the in-loop `evidenceSecurity` gate can no longer disagree; allowlist entries require reasons and label constraints
- Docs re-based to measurement: 40 Node suites (38 in CI), flat `lib/` 44 modules, five-host cross-platform matrix, version stamps aligned to 3.7.0

### Fixed
- Open-source hygiene: personal identity, server hostnames/SSH aliases, and per-machine paths removed from the working tree; all links genericized to `$HOME`/`~/…` form
- OpenCode permission allowlist regenerated namespaced (bare-name globs matched 0/42 specialists; namespaced globs achieve full coverage)

## [0.x – 3.6.x] - 2026-07-10 → 2026-10 (pre-changelog)

- Initial release (`1b9597c`, 2026-07-10): Cursor orchestra with Six-File Context integration
- Enterprise agent registry growth to 160 agents across 10 SDLC categories with `bundle/agent-registry.json` (v2) as generated SSOT
- Ambient Cursor hooks chain (plan → implement → verify → review), OpenCode conductor + ambient plugin, memory (short/long-term, hybrid recall via `node:sqlite` FTS5), token budgets, greenfield scaffolding, project bridges, Windows installer (`install.ps1`)

[Unreleased]: https://github.com/P-Core-System/pcore-orchestra/commits/main
[3.10.2]: https://github.com/P-Core-System/pcore-orchestra/releases/tag/v3.10.2
[3.10.1]: https://github.com/P-Core-System/pcore-orchestra/releases/tag/v3.10.1
[3.10.0]: https://github.com/P-Core-System/pcore-orchestra/releases/tag/v3.10.0
[3.9.0]: https://github.com/P-Core-System/pcore-orchestra/releases/tag/v3.9.0
[3.8.0]: https://github.com/P-Core-System/pcore-orchestra/releases/tag/v3.8.0
[3.7.0]: https://github.com/P-Core-System/pcore-orchestra/commits/main
