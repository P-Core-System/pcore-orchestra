"use strict";

/**
 * Value Object: TicketStatus
 *
 * Enumerated ticket lifecycle state within the Orchestration bounded context.
 * Closed set: DRAFT -> READY -> PLANNED -> IN_PROGRESS -> VERIFYING ->
 *   REVIEW_PENDING -> COMPLETED; with FAILED, BLOCKED, CANCELLED as
 *   alternative branches. COMPLETED is terminal except via reopen().
 *
 * Ubiquitous language: "TicketStatus" names where a ticket is in its
 * lifecycle; transitions are governed by ALLOWED_TRANSITIONS.
 */
const TICKET_STATUSES = Object.freeze([
  "DRAFT", "READY", "PLANNED", "IN_PROGRESS", "VERIFYING",
  "REVIEW_PENDING", "COMPLETED", "FAILED", "BLOCKED", "CANCELLED",
]);

const TERMINAL_STATUSES = Object.freeze(["COMPLETED", "CANCELLED"]);

class TicketStatus {
  constructor(value) {
    const v = String(value).toUpperCase();
    if (!TICKET_STATUSES.includes(v)) {
      throw new Error("Invalid ticket status: " + value);
    }
    this.value = v;
    Object.freeze(this);
  }

  static from(value) {
    try {
      return new TicketStatus(value);
    } catch {
      return null;
    }
  }

  equals(other) {
    return other instanceof TicketStatus && this.value === other.value;
  }

  isTerminal() {
    return TERMINAL_STATUSES.includes(this.value);
  }

  toString() {
    return this.value;
  }

  toJSON() {
    return this.value;
  }
}

module.exports = { TicketStatus, TICKET_STATUSES, TERMINAL_STATUSES };
