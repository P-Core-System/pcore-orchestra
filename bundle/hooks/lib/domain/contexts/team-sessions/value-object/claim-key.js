"use strict";

/**
 * Value Object: ClaimKey
 *
 * Immutable identifier for a named team session slot. Format:
 *   team/member/slug/sessionId
 *
 * Ubiquitous language: "ClaimKey" names a member's slot on a team;
 * overlapping live scopes block with SCOPE_CONFLICT.
 */
class ClaimKey {
  constructor(value) {
    if (typeof value !== "string" || value.length === 0) {
      throw new Error("ClaimKey must be a non-empty string");
    }
    const parts = value.split("/");
    if (parts.length < 4) {
      throw new Error("ClaimKey must have format team/member/slug/sessionId");
    }
    this.value = value;
    this.team = parts[0];
    this.member = parts[1];
    this.slug = parts[2];
    this.sessionId = parts[3];
    Object.freeze(this);
  }

  static from(value) {
    try {
      return new ClaimKey(value);
    } catch {
      return null;
    }
  }

  equals(other) {
    return other instanceof ClaimKey && this.value === other.value;
  }

  toString() {
    return this.value;
  }

  toJSON() {
    return this.value;
  }
}

module.exports = { ClaimKey };
