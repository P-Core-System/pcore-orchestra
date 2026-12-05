---
name: deploy-checklist-local
description: Prepare a deploy checklist for a tested PR without deploying to pcore-server or sg-ec2. Use when Peter says a PR is ready to go live.
---

# deploy-checklist-local

1. Collect: PR SHA, changed services, env vars needed (names only), migrations, rollback command.
2. Verify tests passed locally and CI state (if CI is billing-blocked, note it; never bypass it).
3. Write the checklist as steps Peter runs himself: pull SHA, build, restart service, smoke test URL, rollback.
4. Do NOT SSH to or deploy on pcore-server/sg-ec2. Hand the checklist to Peter.

Safety: follow the agent's hard rules; never print secrets; ask before destructive, costly or public actions.
