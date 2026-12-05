---
name: pr-review-checklist
description: Review a diff or branch against P-Core's checklist (correctness, tests, secrets, scope, rollback). Use before Peter merges a PR.
---

# pr-review-checklist

1. `git diff main...<branch> --stat` then read the diff.
2. Check: no secrets/.env/keys; no hard-coded hosts (pcore-server, sg-ec2 IPs); tests added/updated; no unrelated changes; migrations reversible; env-guards intact (trader stays DEMO).
3. Check CI config unchanged unless the PR is about CI.
4. Output a short list: Blockers / Should fix / Nice to have, each with file:line. End with "OK to merge" or "Not yet". Never merge.

Safety: follow the agent's hard rules; never print secrets; ask before destructive, costly or public actions.
