"use strict";

const { EntityId } = require("../../../shared-kernel/value-object/entity-id.js");
const { Timestamp } = require("../../../shared-kernel/value-object/timestamp.js");
const { TicketStatus } = require("../value-object/ticket-status.js");

/**
 * Aggregate Root: Ticket
 *
 * The Ticket aggregate is the unit of work the orchestra drives through
 * its lifecycle. It encapsulates state transitions and guarantees that
 * only legal transitions occur (via ALLOWED_TRANSITIONS).
 *
 * Ubiquitous language: "Ticket" is claimed, verified, reviewed, and
 * completed; an agent's claim (claimed_done) is never proof of
 * completion — only verified evidence can complete a ticket.
 */
class Ticket {
  constructor({ id, status = "DRAFT", title = null, goal = null,
                agentStatus = "pending", verificationStatus = "not_passed",
                reviewStatus = "not_required", humanReview = null,
                createdAt = null, updatedAt = null, version = 0 } = {}) {
    this.id = id || EntityId.generate();
    this.status = status instanceof TicketStatus ? status : TicketStatus.from(status) || new TicketStatus("DRAFT");
    this.title = title;
    this.goal = goal;
    this.agentStatus = agentStatus;
    this.verificationStatus = verificationStatus;
    this.reviewStatus = reviewStatus;
    this.humanReview = humanReview || { required: false };
    this.createdAt = createdAt || Timestamp.now();
    this.updatedAt = updatedAt || Timestamp.now();
    this.version = version;
    Object.freeze(this);
  }

  /** Return a new Ticket with updated fields (immutable). */
  with(overrides) {
    return new Ticket(Object.assign({}, this, overrides, {
      updatedAt: Timestamp.now(),
      version: this.version + 1,
    }));
  }

  canTransitionTo(targetStatus) {
    const ALLOWED = {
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
    const edges = ALLOWED[this.status.value];
    return Array.isArray(edges) && edges.includes(targetStatus.value);
  }

  isCompleted() {
    return this.status.value === "COMPLETED";
  }

  isBlocked() {
    return this.status.value === "BLOCKED";
  }

  toJSON() {
    return {
      id: this.id.toString(),
      status: this.status.toString(),
      title: this.title,
      goal: this.goal,
      agentStatus: this.agentStatus,
      verificationStatus: this.verificationStatus,
      reviewStatus: this.reviewStatus,
      humanReview: this.humanReview,
      createdAt: this.createdAt.toString(),
      updatedAt: this.updatedAt.toString(),
      version: this.version,
    };
  }
}

module.exports = { Ticket };
