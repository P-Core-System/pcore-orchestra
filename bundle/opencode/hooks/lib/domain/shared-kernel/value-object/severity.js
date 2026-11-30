"use strict";

/**
 * Value Object: Severity
 *
 * Enumerated severity level for tickets, evidence, and quality gates.
 * Closed set: LOW < MEDIUM < HIGH < CRITICAL.
 *
 * Ubiquitous language: "Severity" classifies the importance of domain
 * findings across all bounded contexts.
 */
const SEVERITY_LEVELS = Object.freeze({
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
});

class Severity {
  constructor(value) {
    const v = String(value).toUpperCase();
    if (!(v in SEVERITY_LEVELS)) {
      throw new Error("Invalid severity: " + value);
    }
    this.value = v;
    this._level = SEVERITY_LEVELS[v];
    Object.freeze(this);
  }

  static from(value) {
    try {
      return new Severity(value);
    } catch {
      return null;
    }
  }

  equals(other) {
    return other instanceof Severity && this.value === other.value;
  }

  isAtLeast(other) {
    return other instanceof Severity && this._level >= other._level;
  }

  toString() {
    return this.value;
  }

  toJSON() {
    return this.value;
  }
}

module.exports = { Severity, SEVERITY_LEVELS };
