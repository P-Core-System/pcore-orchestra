"use strict";

/**
 * Value Object: EventType
 *
 * Enumerated domain event type. Closed set of types that the orchestra
 * emits: ticket.updated, session.claimed, phase.outcome, review.requested,
 * discussion.posted, wake.requested, done.reported, etc.
 */
const EVENT_TYPES = Object.freeze([
  "ticket.updated", "session.updated", "task.updated", "agent_run.updated",
  "evidence.recorded", "verification.recorded", "review.recorded",
  "checkpoint.saved", "phase.outcome", "review.requested", "review.resolved",
  "session.claimed", "session.heartbeat", "session.released", "session.learned",
  "discussion.posted", "discussion.resolved", "discussion.reaction",
  "wake.requested", "wake.delivered", "wake.denied", "wake.throttled",
  "done.reported",
]);

class EventType {
  constructor(value) {
    const v = String(value);
    if (!EVENT_TYPES.includes(v)) {
      throw new Error("Invalid event type: " + value);
    }
    this.value = v;
    Object.freeze(this);
  }

  static from(value) {
    try {
      return new EventType(value);
    } catch {
      return null;
    }
  }

  equals(other) {
    return other instanceof EventType && this.value === other.value;
  }

  toString() {
    return this.value;
  }

  toJSON() {
    return this.value;
  }
}

module.exports = { EventType, EVENT_TYPES };
