# Track E Design Spec — Docs/Context Six-File Sync (zolai-ai bootstrap)

**Task ID:** corporate-guardrails-harness-hardening  
**Session:** ses_d3f3b3c1bffdEzmITsXULDhqGW  
**Platform:** PCORE_PLATFORM=opencode  
**Repo:** /home/ubuntu/pcore/pcore-orchestra  
**Target project:** zolai-ai  
**Phase:** DESIGN (technical-writer role) → exit token DESIGN_OK → gate to BUILD

---

## 1. Source inventory confirmed (pcore-orchestra)

The pcore-orchestra repo already contains the complete six-file context scaffold plus AGENTS.md and templates:

| Artifact | Path | Status |
|---|---|---|
| AGENTS.md (root entry point) | `AGENTS.md` | ✅ present (single-repo declared) |
| context/project-overview.md | `context/project-overview.md` | ✅ present |
| context/architecture.md | `context/architecture.md` | ✅ present |
| context/code-standards.md | `context/code-standards.md` | ✅ present |
| context/ai-workflow-rules.md | `context/ai-workflow-rules.md` | ✅ present |
| context/ui-context.md | `context/ui-context.md` | ✅ present |
| context/progress-tracker.md | `context/progress-tracker.md` | ✅ present |
| context/project-setup.md | `context/project-setup.md` | ✅ present |
| context/context-index.json | `context/context-index.json` | ✅ present |
| context/harness-scaffold-loop.md | `context/harness-scaffold-loop.md` | ✅ present |
| context/specs/ | `context/specs/` | ✅ present |
| templates/context/ (blank templates) | `templates/context/` | ✅ present (8 files incl. specs/) |
| templates/AGENTS.md | `templates/AGENTS.md` | ✅ present |
| scripts/init-context.sh | `scripts/init-context.sh` | ✅ present (executable) |

Note: the actual `init-context.sh` copies **seven** context files plus `specs/` (project-overview, architecture, code-standards, ai-workflow-rules, ui-context, progress-tracker, project-setup). The methodology is colloquially "six-file"; the implementation copies what `templates/context/` contains. Track E uses the script as-is.

## 2. Design — zolai-ai bootstrap (Track E)

### Bootstrap target
`/path/to/zolai-ai` (single repo pending confirmation — see open questions).

### Command
```bash
bash /home/ubuntu/pcore/pcore-orchestra/scripts/init-context.sh /path/to/zolai-ai
```

### What this produces in zolai-ai
- `zolai-ai/context/` — created via `mkdir -p`, populated from `templates/context/`:
  - project-overview.md, architecture.md, code-standards.md, ai-workflow-rules.md, ui-context.md, progress-tracker.md, project-setup.md
  - `specs/README.md`, `specs/_unit-spec.template.md`
- `zolai-ai/AGENTS.md` — copied from `templates/AGENTS.md`

### Optional (not part of Track E core, flagged for later)
- `--bridge` flag installs `project-bridge/` hooks into `zolai-ai/.cursor/hooks/`. Deferred: Track E is docs/context sync only; bridge install is a separate concern.

### AGENTS.md repo-type selection in zolai-ai
The template `AGENTS.md` contains an unchecked "[ ] Single repo" / "[ ] Monorepo" choice. The technical-writer (BUILD) must check exactly one based on confirmed zolai-ai repo type. Pending product-owner confirmation, default assumption: **single repo** (matches the PLAN context note "assume single repo pending confirmation").

## 3. Idempotency confirmation

`init-context.sh` implements idempotency via `copy_if_missing()`:

```bash
copy_if_missing() {
  local src="$1" dest="$2"
  if [[ -f "$dest" && "$FORCE" != true ]]; then
    echo "    skip (exists): $dest"
    return
  fi
  cp "$src" "$dest"
  echo "    wrote: $dest"
}
```

- **Skip-if-exists (default):** re-running `init-context.sh /path/to/zolai-ai` with no flags prints `skip (exists)` for every file and writes nothing. Safe to run repeatedly.
- **--force opt-in:** `bash scripts/init-context.sh /path/to/zolai-ai --force` overwrites every file from the template (blank templates over any filled content). This is the only destructive path.
- **Rollback risk:** none beyond template overwrite with `--force`. No state files, no DB writes, no git operations inside the script. A `--force` re-run replaces filled `context/*.md` with blank templates — recoverable only from git/backups, not from the script. Therefore `--force` must be opt-in and documented; BUILD must not run `--force` against a zolai-ai repo that already has filled context files without product-owner sign-off.

## 4. Open questions (flagged, not resolved in DESIGN)

| # | Open question | Owner | Decision gate | Impact on Track E |
|---|---|---|---|---|
| O1 | zolai-ai AGENTS.md content owner unknown | Product Owner | Must sign off **before BUILD** | Determines who authors `context/*.md` content in zolai-ai; template provides blanks only |
| O2 | zolai-ai repo type: single vs monorepo | Product Owner / zolai-ai team | Pending confirmation; assume **single repo** | Determines which `[ ]` box is checked in `zolai-ai/AGENTS.md` and scoping rules applied |

Both are **clarification items**, not blockers for DESIGN_OK. They must be resolved (product-owner sign-off on O1; repo-type confirmation on O2) before the BUILD phase executes `init-context.sh` against zolai-ai.

## 5. Phase map & gate

PLAN_READY → **DESIGN (this spec, DESIGN_OK)** → BUILD (documentation-writer runs init-context against zolai-ai) → TEST → REVIEW → DEPLOY → OPERATE.

DESIGN gate criteria:
- [x] pcore-orchestra context/ + AGENTS.md + templates/ confirmed present
- [x] Bootstrap command designed (init-context.sh target zolai-ai)
- [x] Idempotency confirmed (skip-if-exists default, --force opt-in, no rollback beyond template overwrite)
- [x] Open questions flagged (O1 content owner, O2 repo type) with product-owner sign-off required before BUILD

## 6. Exit token

**DESIGN_OK** — design spec complete. Ready for documentation-writer BUILD phase. Open questions O1/O2 remain flagged for product-owner sign-off before BUILD.
