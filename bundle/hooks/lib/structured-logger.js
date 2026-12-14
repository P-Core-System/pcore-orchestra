"use strict";

/**
 * Structured logger for P-Core Orchestra hooks.
 *
 * Emits JSON lines to stdout (one event per line) so the host can capture,
 * parse, and forward to observability backends. Falls back to plain-text
 * emit() when JSON output is not appropriate (e.g. Kiro prompt context).
 *
 * Levels: debug, info, warn, error, fatal
 * Each record: { level, ts, component, event, ...fields }
 */

const fs = require("node:fs");
const path = require("node:path");

const LOG_LEVELS = { debug: 10, info: 20, warn: 30, error: 40, fatal: 50 };
const DEFAULT_LEVEL = process.env.ORCHESTRA_LOG_LEVEL || "info";
const LOG_FILE = process.env.ORCHESTRA_LOG_FILE
  ? path.resolve(process.env.ORCHESTRA_LOG_FILE)
  : null;

let minLevel = LOG_LEVELS[DEFAULT_LEVEL] || LOG_LEVELS.info;

/**
 * Set the minimum log level at runtime.
 */
function setLevel(level) {
  minLevel = LOG_LEVELS[level] || LOG_LEVELS.info;
}

/**
 * Check whether a given level is enabled.
 */
function isLevelEnabled(level) {
  return LOG_LEVELS[level] >= minLevel;
}

/**
 * Write a log record to the optional log file (append, line-buffered).
 * Never throws — a logging failure must never break the hook.
 */
function writeToFile(record) {
  if (!LOG_FILE) return;
  try {
    const dir = path.dirname(LOG_FILE);
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(LOG_FILE, JSON.stringify(record) + "\n", "utf8");
  } catch {
    /* best-effort logging; never break the hook */
  }
}

/**
 * Emit a structured log record.
 * @param {string} level — debug|info|warn|error|fatal
 * @param {string} component — emitting module name
 * @param {string} event — event type name
 * @param {object} fields — additional structured fields
 */
function log(level, component, event, fields = {}) {
  if (LOG_LEVELS[level] < minLevel) return;
  const record = {
    level,
    ts: new Date().toISOString(),
    component,
    event,
    ...fields,
  };
  writeToFile(record);
  // Also emit to stdout for hosts that capture stdout as telemetry.
  // Hooks that need pure JSON stdout (emit()) should call emit() separately;
  // this function only writes to the log file.
}

/** Convenience methods. */
function debug(component, event, fields) { log("debug", component, event, fields); }
function info(component, event, fields) { log("info", component, event, fields); }
function warn(component, event, fields) { log("warn", component, event, fields); }
function error(component, event, fields) { log("error", component, event, fields); }
function fatal(component, event, fields) { log("fatal", component, event, fields); }

module.exports = {
  LOG_LEVELS,
  setLevel,
  isLevelEnabled,
  log,
  debug,
  info,
  warn,
  error,
  fatal,
  writeToFile,
};
