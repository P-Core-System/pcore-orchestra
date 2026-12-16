# P-Core Orchestra — Security Model

**Version:** 3.10.1+
**Status:** P0 implemented (safe-write, security gate in core loop, scanner scope); S-01/S-14/S-16/S-21 still open (low/medium, non-core)
**Owner:** Platform Engineering

This document describes the security model for P-Core Orchestra: permission
boundaries, tool governance, secret handling, prompt injection protection, and
classified security findings with remediation status.

---

## 1. Permission Levels

| Level | Meaning | Allowed operations |
|-------|---------|-------------------|
| READ | Read-only access | Read files, grep, glob, web fetch (read-only) |
| WRITE | File modification | Create, edit, delete files |
| EXECUTE | Command execution | Run bash, spawn processes, run tests |
| DEPLOY | Production deployment | Deploy to staging/production, rollout |
| ADMIN | Administrative | System config, secret rotation, infra destruction |

### Permission enforcement

- `canUseTool(agent, tool)` — checked against agent contract's `allowedTools`
- `hasPermission(agent, permission)` — checked against `permissionBoundaries`
- `canDeploy(agent)` — explicit `canDeploy: true` in contract (only `release-agent`)
- `canAdmin(agent)` — explicit `canAdmin: true` (no agents by default)
- `isReadonly(agent)` — true for all planning/analysis/review agents

### High-impact operations requiring explicit approval

| Operation | Required permission | Approver |
|-----------|--------------------|----------|
| Production deployment | DEPLOY | release-manager |
| Database deletion/migration | WRITE + EXECUTE | human |
| Infrastructure destruction | ADMIN | human |
| Secret rotation | ADMIN | human |
| External financial transactions | ADMIN | human |
| Irreversible repository changes | WRITE | human (reviewer gate) |

---

## 2. Tool Governance

Every tool should have (P6 — partially implemented):

- A defined purpose — agent contracts document allowed tools per agent
- An input schema — agent contracts specify expected input fields
- An output schema — agent contracts specify expected output fields + end tokens
- Permission requirements — `permissionBoundaries` in contract
- Timeout limits — host-dependent (spawn-adapter uses host defaults)
- Audit records — `harness-observability.js` logs spawn attempts/results + permission denials
- Failure behavior — fail-open, errors logged, never silently swallow

### Agent tool access

Tool access is expressed via agent contract `allowedTools` (subset of host
capabilities: read, write, edit, bash, grep, glob, webFetch, webSearch).
Unknown agents get an empty tool list (READ only).

---

## 3. Secret Handling

| Policy | Implementation |
|--------|---------------|
| No secrets committed | `.gitignore` excludes state files; no `.env` committed |
| Credentials via env vars only | All credential references use `process.env.*` |
| Secret scanning | `security-scanner.js` detects ghp_, AKIA, sk-/pk-, xox*-, AIza, PEM keys, dotenv secrets |
| Redaction before persistence | `redact()` masks secrets in findings before storage |
| No secrets in memory | `memory-governance.js` rejects candidates containing secrets |
| Secret scan in CI | `.github/workflows/ci.yml` runs `scan-secrets.js --fail-on=high` |
| CI and loop agreement | Same scanner + allowlist used in loop and CI (invariant 24) |

---

## 4. Prompt Injection Protection

- External content (repo files, web pages, tool outputs, user-provided content) is treated as **untrusted input**
- Agent frontmatter and system-level policies are never overridden by external content
- No automatic execution of external instructions
- The MCP knowledge server is **read-only** — remote clients cannot edit docs, context, or hook state
- Share knowledge flows through a `pending` → `approved` → `applied` review queue (human or phase reviews)

---

## 5. State Integrity

| Guarantee | Implementation |
|-----------|---------------|
| Atomic writes | `safe-write.js`: tmp+rename, no torn writes |
| Quarantine on corruption | Corrupt JSON renamed to `.corrupt-<ts>`, never silently reset |
| Advisory locking | `withLock()` serializes read-modify-write cycles |
| Fail-open | Corrupt/unreadable state returns defaults, never blocks work |
| No silent reset | Original corrupt bytes preserved for forensics |

Modules using safe-write: conductor-state, domain store, evidence store, execution budget, memory governance, agent contracts, quality gate, token tracker, history recorder, memory manager, observability.

---

## 6. Classified Security Findings (S-01 → S-21)

From `docs/audit/security-observability-audit.md`. Status as of this document:

| ID | Sev | Finding | Status | Remediation |
|----|-----|---------|--------|-------------|
| S-01 | M | Bridge path traversal via unvalidated scriptName | Open | project-bridge only, not core runtime |
| S-02 | L | Unbounded stdin buffer | Open | Low impact, local only |
| S-03 | L | Malformed JSON → {} fail-open | Open | No log surface |
| S-04 | H | Corrupt state silently replaced | **Closed** | safe-write quarantine adopted |
| S-05 | M | Non-atomic fs.writeFileSync | **Closed** | All state writers use safe-write |
| S-06 | M | Read-modify-write races | **Closed** | withLock in updateState |
| S-07 | M | Python session-claims non-atomic | Open | Low impact, optional feature |
| S-08 | M | Security gate enterprise-only | **Closed** | security in CORE_REQUIRED_GATES |
| S-09 | M | Scanner scope limited | **Closed** | Scans workspace root, not just bundle/hooks/lib |
| S-10 | M | Extensionless files not scanned | **Closed** | SCAN_EXTENSIONLESS=true, .env/.sh scanned |
| S-11 | L | checkOwaspTop10 dead code | **Closed** | Now called, advisory only |
| S-12 | M | Quoted-value secret regex misses dotenv | **Closed** | UNQUOTED_SECRET_PATTERNS added |
| S-13 | L | Secret material in findings | **Closed** | redact() before persistence |
| S-14 | M | Remote script piped to shell, no checksum | Open | Installer supply-chain |
| S-15 | L | Model list fetch, no signature | Open | HTTPS only, atomic writes |
| S-16 | M | Env-controlled script execution | Open | PCore_ORCHESTRA_REPO env |
| S-17 | L | Bridge spawn no timeout | Open | Low impact |
| S-18 | L | Errors swallowed in empty catch | Open | Low impact |
| S-19 | M | Integrity gates fail open | **Closed** | commit gate FAIL git-error |
| S-20 | M | CI no secret-scan/SAST | **Closed** | scan-secrets.js --fail-on=high in CI |
| S-21 | M | Turnstile secret echoed | Open | Doc contract, skill-specific |

**Closed:** S-04, S-05, S-06, S-08, S-09, S-10, S-11, S-12, S-13, S-19, S-20
**Open (low/medium):** S-01, S-02, S-03, S-07, S-14, S-15, S-16, S-17, S-18, S-21

---

## 7. Positive Security Findings

| ID | Positive | Evidence |
|----|----------|----------|
| P-01 | No live credentials committed | Repo scan matches only scanner pattern definitions |
| P-02 | No `.env` committed; state gitignored | `.gitignore` covers orchestra.json, tokens, memory, .pcore/ |
| P-03 | Credentials via env vars only | 78 matches, all `process.env.*` |
| P-04 | Secret fetch fails loudly when absent | `fetch-secret.sh:34` `: "${VAR:?...}"` |
| P-05 | Hook runtime makes zero network calls | grep over bundle/hooks/ returns no http/https/fetch/net.connect |
| P-06 | CI uses short-lived tokens, least privilege | `.github/workflows/*.yaml` permissions blocks |
| P-07 | Installer is `set -euo pipefail` | `install.sh:11` |
| P-08 | Config rewrites atomic, preserve file mode | `update-free-models.sh:743-752` |
| P-09 | Scanner self-excludes its own patterns | `evidence-runner.js:155-158` |

---

## 8. Files

| File | Role |
|------|------|
| `bundle/hooks/lib/security-scanner.js` | Secret/vulnerability/weak-crypto scanning with redaction |
| `bundle/hooks/lib/evidence-runner.js` | Security gate execution (core + enterprise modes) |
| `bundle/hooks/lib/agent-contract.js` | Permission boundaries (READ/WRITE/EXECUTE/DEPLOY/ADMIN) |
| `bundle/hooks/lib/safe-write.js` | Atomic writes + quarantine + locking |
| `bundle/hooks/lib/harness-observability.js` | Spawn/permission audit logging |
| `scripts/scan-secrets.js` | CLI secret scan (CI + loop share same scanner) |
| `.github/workflows/ci.yml` | CI secret scan + shellcheck |
| `.secret-scan-allow` | Allowlist for documented false positives |
| `bundle/opencode/hooks/lib/` | Byte-identical OpenCode mirrors |

---

## 9. Backward Compatibility

All security changes are backward-compatible: safe-write replaces non-atomic
writes with the same JSON shape; the security gate is added to CORE_REQUIRED_GATES
without removing existing gates; agent contracts are additive (default contract
for unknown agents). No existing agent behavior is changed.
