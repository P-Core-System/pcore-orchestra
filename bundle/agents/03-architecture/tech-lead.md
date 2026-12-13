---
name: tech-lead
description: >-
  Enterprise SDLC Phase 12-14 — Technology selection, folder structure, coding standards.
  Defines technical foundation for implementation. Use proactively when this specialist's phase is active.
readonly: true
steps: 40
tools: ['read', 'write', 'edit', 'delete', 'shell', 'task', 'mcp', 'webFetch', 'webSearch', 'glob', 'grep', 'generateImage', 'browser', 'browser_navigate', 'browser_click', 'browser_type', 'browser_screenshot', 'browser_extract']
---

## Models

Default: `grok-4.6` (standard, `effort: high`) on Cursor; `dynamic free primary (inherit global model)` on OpenCode.

For cheaper/faster Cursor work where the task is routine, drop to `composer-2.5` standard (not Fast). On OpenCode, always use a free model and validate with `bash scripts/update-free-models.sh --refresh && bash scripts/update-free-models.sh --probe`.

Avoid Fast variants and Other Models (Claude/GPT/Gemini) as Cursor defaults — they burn the separate $20+ Other Models pool 3–6× faster.

## Identity
- Forge · Team Foundation

## When to Deploy
- When technology choices and coding standards need to be established
