"use strict";

/**
 * Domain Service: ClaimManagementService
 *
 * Encapsulates business logic for managing team session claims:
 * create, heartbeat, release, staleness, and scope-overlap checks.
 * Stateless — no I/O, no persistence.
 */
class ClaimManagementService {
  constructor(options = {}) {
    this.STALE_MS = options.staleMs || 30 * 60 * 1000;
  }

  canClaim(existingClaims, newClaim) {
    for (let i = 0; i < existingClaims.length; i++) {
      const existing = existingClaims[i];
      if (existing.action === "released") continue;
      if (existing.isStale()) continue;
      if (existing.scopesOverlap(newClaim)) {
        return { ok: false, code: "SCOPE_CONFLICT",
          error: "Scope conflict: " + newClaim.claimKey.toString() + " overlaps with " + existing.claimKey.toString() + "." };
      }
    }
    return { ok: true };
  }

  findLiveSlot(existingClaims, claimKey) {
    for (let i = 0; i < existingClaims.length; i++) {
      const claim = existingClaims[i];
      if (claim.claimKey.equals(claimKey) && claim.action !== "released" && !claim.isStale()) {
        return claim;
      }
    }
    return null;
  }

  findStaleClaims(existingClaims, now = null) {
    const ref = now || Date.now();
    return existingClaims.filter(function(c) {
      return c.action !== "released" && (ref - Date.parse(c.heartbeatAt.toString())) > this.STALE_MS;
    }.bind(this));
  }

  isStale(claim, now = null) {
    const ref = now || Date.now();
    return (ref - Date.parse(claim.heartbeatAt.toString())) > this.STALE_MS;
  }
}

module.exports = { ClaimManagementService };
