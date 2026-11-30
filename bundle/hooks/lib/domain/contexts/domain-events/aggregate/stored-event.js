"use strict";

const { EntityId } = require("../../../shared-kernel/value-object/entity-id.js");
const { Timestamp } = require("../../../shared-kernel/value-object/timestamp.js");
const { EventType } = require("../value-object/event-type.js");

/**
 * Aggregate Root: StoredEvent
 *
 * A persisted domain event in the event store. Immutable once stored.
 * Carries aggregate id, event type, payload, and timestamp.
 */
class StoredEvent {
  constructor({ id, aggregateId, type, payload = {}, timestamp = null } = {}) {
    this.id = id || EntityId.generate();
    this.aggregateId = aggregateId || null;
    this.type = type instanceof EventType ? type : EventType.from(type);
    this.payload = payload || {};
    this.timestamp = timestamp || Timestamp.now();
    Object.freeze(this);
  }

  toJSON() {
    return {
      id: this.id.toString(),
      aggregateId: this.aggregateId,
      type: this.type.toString(),
      payload: this.payload,
      timestamp: this.timestamp.toString(),
    };
  }
}

module.exports = { StoredEvent };
