# ADR-0003: Model Router for Task-Based Model Selection

**Status:** Accepted  
**Date:** 2026-12-15  
**Authors:** Autonomous Agent  

## Context

The audit identified that P-Core Orchestra had no AI gateway, model router, or provider adapter for inference. Model execution was fully delegated to the host harness (Cursor/OpenCode). This meant:

- No task-based model selection (complex tasks got the same model as simple ones)
- No cost-aware routing
- No fallback policies when a provider/model is unhealthy
- No provider health tracking
- No usage tracking for cost attribution

## Decision

Create `bundle/hooks/lib/model-router.js` — a provider abstraction layer that:

1. **Provider registry** — Register providers with models, cost info, health URLs, fallback providers
2. **Model capability profiles** — Score models (1-10) for reasoning, coding, writing, analysis, cost, speed
3. **Task-based selection** — Select the best model based on task type (exploration, coding, architecture, security, review, documentation, refactoring), complexity, cost sensitivity, and latency sensitivity
4. **Fallback chains** — Primary → fallback1 → fallback2 → default provider
5. **Health tracking** — Record provider health checks, track consecutive failures, mark unhealthy providers unusable after 3 failures
6. **Usage tracking** — Record model usage (requests, tokens, cost) for cost attribution

## Files Created

- `bundle/hooks/lib/model-router.js` — model router implementation
- `bundle/opencode/hooks/lib/model-router.js` — OpenCode mirror (invariant 18)
- `docs/adrs/0003-model-router.md` — this document

## Consequences

### Positive
- Task-appropriate model selection (complex architecture tasks get high-reasoning models)
- Cost-aware routing (cost-sensitive tasks prefer cheaper models)
- Automatic fallback when a provider/model is unhealthy
- Usage tracking enables cost attribution by model/provider
- No coupling to specific host harness — works with Cursor, OpenCode, or any host

### Negative
- Router is advisory only — the host harness still makes the actual model call
- Requires host integration to actually use the recommendations
- No real-time model pricing (uses static cost configuration)

## Alternatives Considered

- **Full model proxy**: Rejected — would require intercepting all model calls, adding latency and complexity
- **Host-native model selection**: Rejected — each host (Cursor/OpenCode) has different mechanisms, no unified approach
- **External litellm proxy**: Already available as optional (`setup-cursor-byok.sh --litellm`) but not integrated with orchestra's task routing

## Related

- ADR-0001: Atomic State Writes
- ADR-0002: Structured Logging
