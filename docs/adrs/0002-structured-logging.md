# ADR-0002: Structured Logging for Orchestra Hooks

**Status:** Accepted  
**Date:** 2026-12-15  
**Authors:** Autonomous Agent  

## Context

The orchestra hook system used `console.log`/`process.stdout.write` only — no log levels, no timestamps, no JSON output, no log files. The audit (observability gap #1) found "No structured logging" as a key gap. Without structured logging, it's impossible to:

- Filter by severity (debug/info/warn/error/fatal)
- Correlate events across hook invocations
- Parse logs programmatically for observability backends
- Distinguish informational messages from errors

## Decision

Create `bundle/hooks/lib/structured-logger.js` — a lightweight structured logger that:

- Emits JSON lines with `{ level, ts, component, event, ...fields }`
- Supports 5 levels: debug, info, warn, error, fatal
- Configurable minimum level via `ORCHESTRA_LOG_LEVEL` env var
- Optional file output via `ORCHESTRA_LOG_FILE` env var
- Fail-open: logging failures never break the hook
- Write to both log file (JSON) and stdout (for host capture)

## Files Created

- `bundle/hooks/lib/structured-logger.js` — structured logger implementation
- `bundle/opencode/hooks/lib/structured-logger.js` — OpenCode mirror (invariant 18)

## Files Modified

- `bundle/hooks/lib/state-manager.js` — warns on state corruption via structured logger
- `bundle/hooks/orchestra-subagent-stop.js` — logs phase advance, fix required, max iterations
- `project-bridge/hooks/bridge.js` — logs spawn failures and hook kills

## Consequences

### Positive
- Observable hook execution with severity levels
- Machine-parseable JSON log format
- Corruption and failure events are surfaced
- Configurable verbosity for production vs debugging

### Negative
- Additional dependency on `structured-logger.js` module
- Log file rotation not implemented (operational concern)

## Alternatives Considered

- **Pino/Winston**: Rejected — adds npm dependency; orchestra prefers minimal dependencies
- **console.table/console.info**: Rejected — not machine-parseable, no levels
- **stdout-only JSON**: Rejected — would interfere with hook JSON protocol (emit())

## Related

- ADR-0001: Atomic State Writes
- ADR-0003: Model Router
