"use strict";

/**
 * Repository Interface: SessionClaimRepository
 *
 * Defines the contract for persisting and loading SessionClaim aggregates.
 * Implementations live in the infrastructure layer.
 */
class SessionClaimRepository {
  save(claim) { throw new Error("save() not implemented"); }
  findByClaimKey(claimKey) { throw new Error("findByClaimKey() not implemented"); }
  findByMember(memberKey) { throw new Error("findByMember() not implemented"); }
  findByTeam(teamKey) { throw new Error("findByTeam() not implemented"); }
  findAllLive() { throw new Error("findAllLive() not implemented"); }
  findStale(now) { throw new Error("findStale() not implemented"); }
  delete(claimKey) { throw new Error("delete() not implemented"); }
}

module.exports = { SessionClaimRepository };
