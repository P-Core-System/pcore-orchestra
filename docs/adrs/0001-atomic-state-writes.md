# ADR-0001: Atomic State Writes with Advisory Locking

**Status:** Accepted  
**Date:** 2026-12-15  
**Authors:** Autonomous Agent  

## Context

The orchestra hook system uses shared JSON state files (`orchestra.json`, `orchestra-memory.json`, etc.) that are read-modify-written by multiple hook processes (sessionStart, beforeSubmitPrompt, subagentStop, stop, heartbeat). The audit (S-04, S-05, S-06) identified:

- **S-04**: Corrupt/unparsable state JSON silently replaced by defaults → silent data loss
- **S-05**: Non-atomic `fs.writeFileSync` on shared state → torn/corrupt reads on crash mid-write
- **S-06**: Read-modify-write races with no lock → lost updates under concurrent sessions

## Decision

All state writes must go through `bundle/hooks/lib/safe-write.js` which provides:

1. **Atomic writes** — tmp + fsync + rename, so a crash mid-write never truncates state
2. **Quarantine, never silent reset** — corrupt files renamed to `.corrupt-<ts>` (bytes preserved)
3. **Mutual exclusion** — advisory `.lock` file serializes load → mutate → save with stale-holder takeover

The `updateState()` function in `state-manager.js` wraps the entire load/mutate/save cycle in `withLock()`, preventing concurrent hook processes from interleaving.

## Files Changed

- `bundle/hooks/lib/safe-write.js` — already existed (atomic write + locking primitives)
- `bundle/hooks/lib/state-manager.js` — `updateState()` uses `withLock()`; `loadRootState()` warns on corruption instead of silently returning empty
- `bundle/hooks/lib/context-detector.js` — fingerprint write uses `writeJson()` (atomic)
- `bundle/hooks/lib/project-identity.js` — `mkdirSync` before write (atomic directory creation)
- `scripts/session-claims.sh` — Python `json.dump` replaced with atomic `atomic_write_json()` (tmp+rename)
- `bundle/hooks/lib/structured-logger.js` — new structured logging for corruption events

## Consequences

### Positive
- No silent data loss from corrupt state files
- No torn writes from crashes mid-write
- No lost updates from concurrent hook processes
- Corruption events are logged and visible

### Negative
- Slight performance overhead from file locking (acceptable for hook scripts that run infrequently)
- Stale lock takeover (5s) means a crashed holder can block writes for up to 5 seconds

## Alternatives Considered

- **Database (SQLite)**: Rejected — orchestra is designed to be dependency-free and work on any Node.js installation without native modules
- **File per session**: Rejected — would complicate state aggregation and cross-session queries
- **In-memory with periodic flush**: Rejected — would lose state on process crash

## Related

- ADR-0002: Structured Logging
- ADR-0003: Model Router
