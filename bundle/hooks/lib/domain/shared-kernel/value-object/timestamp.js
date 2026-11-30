"use strict";

/**
 * Value Object: Timestamp
 *
 * Immutable value object representing a point in time as an ISO-8601 string.
 * Equality is value-based; comparison is chronological.
 *
 * Ubiquitous language: "Timestamp" is the universal time representation
 * across all domain events, entities, and aggregates.
 */
class Timestamp {
  constructor(value) {
    if (typeof value !== "string" || value.length === 0) {
      throw new Error("Timestamp must be a non-empty string");
    }
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) {
      throw new Error("Timestamp must be a valid ISO-8601 string");
    }
    this.value = value;
    this._ms = parsed;
    Object.freeze(this);
  }

  static now() {
    return new Timestamp(new Date().toISOString());
  }

  static from(value) {
    try {
      return new Timestamp(value);
    } catch {
      return null;
    }
  }

  equals(other) {
    return other instanceof Timestamp && this.value === other.value;
  }

  isBefore(other) {
    return other instanceof Timestamp && this._ms < other._ms;
  }

  isAfter(other) {
    return other instanceof Timestamp && this._ms > other._ms;
  }

  toString() {
    return this.value;
  }

  toJSON() {
    return this.value;
  }
}

module.exports = { Timestamp };
