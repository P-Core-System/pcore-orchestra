"use strict";

/**
 * Repository Interface: EventStoreRepository
 *
 * Defines the contract for appending and loading domain events.
 * Implementations live in the infrastructure layer.
 */
class EventStoreRepository {
  append(event) { throw new Error("append() not implemented"); }
  loadByAggregate(aggregateId) { throw new Error("loadByAggregate() not implemented"); }
  loadAll() { throw new Error("loadAll() not implemented"); }
  loadSince(timestamp) { throw new Error("loadSince() not implemented"); }
  ringCap(cap) { throw new Error("ringCap() not implemented"); }
}

module.exports = { EventStoreRepository };
