---
name: repo-triage
description: Triage a P-Core repo: read status, recent commits, TODO/FIXME and failing tests, then list 3 prioritized actions. Use at the start of work on any pcore-* repo.
---

# repo-triage

1. `cd /home/ubuntu/pcore/<repo> && git pull --rebase` (skip if dirty; report instead).
2. `git log --oneline -15`, `rg -n 'TODO|FIXME' --glob '!node_modules'`, read README and package.json scripts.
3. Run the repo's test/typecheck script if it is quick (<5 min) and needs no secrets. Do not run pcore-trader.
4. Output: health (green/yellow/red), top 3 actions with file paths, risks. Save to /home/ubuntu/pcore/<repo>/.triage-YYYY-MM-DD.md only if asked.

Safety: follow the agent's hard rules; never print secrets; ask before destructive, costly or public actions.
