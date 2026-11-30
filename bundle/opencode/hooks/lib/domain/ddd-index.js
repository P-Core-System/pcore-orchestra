"use strict";

/**
 * DDD Domain Index — barrel export for the Domain-Driven Design layer.
 *
 * This file re-exports all DDD building blocks:
 *   - Shared Kernel: EntityId, Timestamp, Severity, DomainEvent
 *   - Orchestration Bounded Context: Ticket, TicketStatus, TicketTransitionService, TicketRepository
 *   - Team Sessions Bounded Context: SessionClaim, ClaimKey, ClaimManagementService, SessionClaimRepository
 *   - Domain Events Bounded Context: StoredEvent, EventType, EventStoreRepository
 *   - Infrastructure: JsonTicketRepository
 *
 * The existing domain/ modules (constants, entities, state-machine,
 * completion, store, evidence, review-queue) remain as the tactical
 * implementation layer; this DDD layer sits on top as the strategic
 * design layer with bounded contexts, aggregates, value objects,
 * domain services, and repositories.
 */

// Shared Kernel — Value Objects
const vk = require("./shared-kernel/value-object/entity-id.js");
const ts = require("./shared-kernel/value-object/timestamp.js");
const sev = require("./shared-kernel/value-object/severity.js");

// Shared Kernel — Events
const ev = require("./shared-kernel/event/domain-event.js");

// Orchestration Bounded Context
const ticketStatus = require("./contexts/orchestration/value-object/ticket-status.js");
const ticketAgg = require("./contexts/orchestration/aggregate/ticket.js");
const ticketSvc = require("./contexts/orchestration/service/ticket-transition-service.js");
const ticketRepo = require("./contexts/orchestration/repository/ticket-repository.js");

// Team Sessions Bounded Context
const claimKey = require("./contexts/team-sessions/value-object/claim-key.js");
const sessionClaim = require("./contexts/team-sessions/aggregate/session-claim.js");
const claimSvc = require("./contexts/team-sessions/service/claim-management-service.js");
const claimRepo = require("./contexts/team-sessions/repository/session-claim-repository.js");

// Domain Events Bounded Context
const eventType = require("./contexts/domain-events/value-object/event-type.js");
const storedEvent = require("./contexts/domain-events/aggregate/stored-event.js");
const eventStoreRepo = require("./contexts/domain-events/repository/event-store-repository.js");

// Infrastructure
const jsonTicketRepo = require("./infrastructure/repositories/json-ticket-repository.js");

module.exports = {
  // Shared Kernel — Value Objects
  EntityId: vk.EntityId,
  Timestamp: ts.Timestamp,
  Severity: sev.Severity,
  SEVERITY_LEVELS: sev.SEVERITY_LEVELS,

  // Shared Kernel — Events
  DomainEvent: ev.DomainEvent,

  // Orchestration Bounded Context
  TicketStatus: ticketStatus.TicketStatus,
  TICKET_STATUSES: ticketStatus.TICKET_STATUSES,
  TERMINAL_STATUSES: ticketStatus.TERMINAL_STATUSES,
  Ticket: ticketAgg.Ticket,
  TicketTransitionService: ticketSvc.TicketTransitionService,
  TicketRepository: ticketRepo.TicketRepository,

  // Team Sessions Bounded Context
  ClaimKey: claimKey.ClaimKey,
  SessionClaim: sessionClaim.SessionClaim,
  ClaimManagementService: claimSvc.ClaimManagementService,
  SessionClaimRepository: claimRepo.SessionClaimRepository,

  // Domain Events Bounded Context
  EventType: eventType.EventType,
  EVENT_TYPES: eventType.EVENT_TYPES,
  StoredEvent: storedEvent.StoredEvent,
  EventStoreRepository: eventStoreRepo.EventStoreRepository,

  // Infrastructure
  JsonTicketRepository: jsonTicketRepo.JsonTicketRepository,
};
