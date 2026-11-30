"use strict";

/**
 * Domain Service: TicketTransitionService
 *
 * Encapsulates business logic for transitioning tickets between states.
 * Stateless service — takes a ticket and a target status, returns a new
 * ticket or a failure reason. No I/O, no persistence.
 */
class TicketTransitionService {
  constructor() {
    this.ALLOWED = {
      DRAFT: ["READY", "CANCELLED"],
      READY: ["PLANNED", "DRAFT", "CANCELLED"],
      PLANNED: ["IN_PROGRESS", "CANCELLED"],
      IN_PROGRESS: ["VERIFYING", "FAILED", "BLOCKED", "CANCELLED"],
      VERIFYING: ["REVIEW_PENDING", "FAILED", "BLOCKED"],
      REVIEW_PENDING: ["COMPLETED", "IN_PROGRESS", "FAILED", "BLOCKED"],
      COMPLETED: [],
      FAILED: ["IN_PROGRESS", "CANCELLED"],
      BLOCKED: ["IN_PROGRESS", "CANCELLED"],
      CANCELLED: [],
    };
  }

  canTransition(ticket, targetStatus) {
    const edges = this.ALLOWED[ticket.status.value];
    return Array.isArray(edges) && edges.includes(targetStatus.value);
  }

  transition(ticket, targetStatus) {
    if (!this.canTransition(ticket, targetStatus)) {
      return { ok: false, code: "invalid_transition",
        error: "Illegal ticket transition " + ticket.status.value + " -> " + targetStatus.value + "." };
    }
    return { ok: true, ticket: ticket.with({ status: targetStatus.value }) };
  }

  reopen(ticket) {
    if (ticket.status.value !== "COMPLETED") {
      return { ok: false, code: "not_reopenable",
        error: "Only a COMPLETED ticket can be reopened (is " + ticket.status.value + ")." };
    }
    return { ok: true, ticket: ticket.with({ status: "IN_PROGRESS" }) };
  }

  isTerminal(ticket) {
    return ticket.status.value === "COMPLETED" || ticket.status.value === "CANCELLED";
  }
}

module.exports = { TicketTransitionService };
