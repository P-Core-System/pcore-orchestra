"use strict";

const fs = require("node:fs");
const path = require("node:path");

const TYPE_LABELS = {
  directory: "not a directory",
  file: "not a regular file",
};

class ManagedPathError extends Error {
  constructor(status) {
    super(`${status.code}: ${quoteReportValue(status.path)}`);
    this.name = "ManagedPathError";
    this.status = status;
  }
}

/**
 * Inspect an anchored path without resolving links. Every existing component
 * at or below the anchor is checked with lstat before callers read or traverse
 * it. Missing paths are returned to the caller because they can be valid drift.
 */
function inspectManagedPath(anchor, target, expectedType) {
  const root = path.resolve(anchor);
  const full = path.resolve(target);
  const relative = path.relative(root, full);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return { ok: false, code: "outside managed root", path: full };
  }

  const components = relative ? relative.split(path.sep).filter(Boolean) : [];
  let current = root;
  for (let index = -1; index < components.length; index++) {
    if (index >= 0) current = path.join(current, components[index]);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
        return { ok: false, code: "missing", path: current };
      }
      return { ok: false, code: "unreadable path", path: current };
    }
    if (stat.isSymbolicLink()) return { ok: false, code: "symbolic link", path: current };
    const last = index === components.length - 1;
    if (!last && !stat.isDirectory()) {
      return { ok: false, code: "not a directory", path: current };
    }
    if (last && expectedType && !stat[`is${expectedType[0].toUpperCase()}${expectedType.slice(1)}`]()) {
      return { ok: false, code: TYPE_LABELS[expectedType] || "unexpected file type", path: current };
    }
  }
  return { ok: true, code: "ok", path: full };
}

function requireManagedPath(anchor, target, expectedType) {
  const status = inspectManagedPath(anchor, target, expectedType);
  if (!status.ok) throw new ManagedPathError(status);
  return status.path;
}

/** Render untrusted labels as one deterministic, terminal-safe quoted value. */
function quoteReportValue(value) {
  let escaped = "";
  for (const character of String(value)) {
    const code = character.codePointAt(0);
    if (character === "\\") escaped += "\\\\";
    else if (character === '"') escaped += '\\"';
    else if (character === "\n") escaped += "\\n";
    else if (character === "\r") escaped += "\\r";
    else if (character === "\t") escaped += "\\t";
    else if (code >= 0x20 && code <= 0x7e) escaped += character;
    else if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      escaped += `\\x${code.toString(16).padStart(2, "0")}`;
    } else escaped += `\\u{${code.toString(16)}}`;
  }
  return `"${escaped}"`;
}

function statusKind(status) {
  return status && status.code ? status.code : "unsafe managed path";
}

module.exports = {
  ManagedPathError,
  inspectManagedPath,
  quoteReportValue,
  requireManagedPath,
  statusKind,
};
