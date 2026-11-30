"use strict";

const { EntityId } = require("../../../shared-kernel/value-object/entity-id.js");
const { Timestamp } = require("../../../shared-kernel/value-object/timestamp.js");
const { ClaimKey } = require("../value-object/claim-key.js");

const STALE_MS = 30 * 60 * 1000;

/**
 * Aggregate Root: SessionClaim
 *
 * A member's named slot on a team. The claim encapsulates claimKey,
 * member/team identity, heartbeat staleness, and scope-overlap rules.
 */
class SessionClaim {
  constructor({ id, claimKey, member, memberDisplay, team, teamId, teamDisplay,
                role = "member", sessionId, workspaceSlug, action = "claimed",
                heartbeatAt = null, createdAt = null, updatedAt = null,
                version = 0 } = {}) {
    this.id = id || EntityId.generate();
    this.claimKey = claimKey instanceof ClaimKey ? claimKey : ClaimKey.from(claimKey);
    this.member = member || null;
    this.memberDisplay = memberDisplay || null;
    this.team = team || null;
    this.teamId = teamId || null;
    this.teamDisplay = teamDisplay || null;
    this.role = role;
    this.sessionId = sessionId || null;
    this.workspaceSlug = workspaceSlug || null;
    this.action = action;
    this.heartbeatAt = heartbeatAt || Timestamp.now();
    this.createdAt = createdAt || Timestamp.now();
    this.updatedAt = updatedAt || Timestamp.now();
    this.version = version;
    Object.freeze(this);
  }

  with(overrides) {
    return new SessionClaim(Object.assign({}, this, overrides, {
      updatedAt: Timestamp.now(),
      version: this.version + 1,
    }));
  }

  heartbeat() {
    return this.with({ heartbeatAt: Timestamp.now(), action: "heartbeat" });
  }

  release() {
    return this.with({ action: "released" });
  }

  isStale(now = null) {
    const ref = now || Date.now();
    return (ref - Date.parse(this.heartbeatAt.toString())) > STALE_MS;
  }

  scopesOverlap(other) {
    if (!(other instanceof SessionClaim)) return false;
    return this.team === other.team &&
           this.member === other.member &&
           this.claimKey.slug === other.claimKey.slug;
  }

  toJSON() {
    return {
      id: this.id.toString(),
      claimKey: this.claimKey.toString(),
      team: this.claimKey.team,
      member: this.claimKey.member,
      slug: this.claimKey.slug,
      sessionId: this.claimKey.sessionId,
      memberDisplay: this.memberDisplay,
      teamDisplay: this.teamDisplay,
      role: this.role,
      workspaceSlug: this.workspaceSlug,
      action: this.action,
      heartbeatAt: this.heartbeatAt.toString(),
      createdAt: this.createdAt.toString(),
      updatedAt: this.updatedAt.toString(),
      version: this.version,
    };
  }
}

SessionClaim.STATE_MS = STALE_MS;

module.exports = { SessionClaim };
