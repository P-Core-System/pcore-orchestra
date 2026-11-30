"use strict";

/**
 * Base class for all domain events.
 *
 * Domain events are immutable facts about something that happened in the
 * domain. They carry an aggregate id, an event type, an optional payload,
 * and a timestamp. Events are stored in the event store and projected
 * into read models.
 *
 * Ubiquitous language: "DomainEvent" records a fact; "aggregateId" names
 * the entity it belongs to; "payload" holds the details.
 */
class DomainEvent {
  constructor({ aggregateId, type, payload = {}, timestamp = null } = {}) {
    if (!aggregateId || typeof aggregateId !== "string") {
      throw new Error("DomainEvent requires a non-empty aggregateId string");
    }
    if (!type || typeof type !== "string") {
      throw new Error("DomainEvent requires a non-empty type string");
    }
    this.aggregateId = aggregateId;
    this.type = type;
    this.payload = payload;
    this.timestamp = timestamp || new Date().toISOString();
    Object.freeze(this);
  }

  toJSON() {
    return {
      aggregateId: this.aggregateId,
      type: this.type,
      payload: this.payload,
      timestamp: this.timestamp,
    };
  }
}

module.exports = { DomainEvent };
