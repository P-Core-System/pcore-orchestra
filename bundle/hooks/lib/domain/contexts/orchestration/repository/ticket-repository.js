"use strict";

/**
 * Repository Interface: TicketRepository
 *
 * Defines the contract for persisting and loading Ticket aggregates.
 * Implementations live in the infrastructure layer.
 *
 * Ubiquitous language: "save" persists a ticket; "findById" loads one;
 * "findByStatus" lists tickets in a given status.
 */
class TicketRepository {
  /** @param {Ticket} ticket */
  save(ticket) {
    throw new Error("save() not implemented");
  }

  /** @param {EntityId} id @returns {Ticket|null} */
  findById(id) {
    throw new Error("findById() not implemented");
  }

  /** @param {TicketStatus} status @returns {Ticket[]} */
  findByStatus(status) {
    throw new Error("findByStatus() not implemented");
  }

  /** @returns {Ticket[]} */
  findAll() {
    throw new Error("findAll() not implemented");
  }

  /** @param {EntityId} id @returns {boolean} */
  exists(id) {
    throw new Error("exists() not implemented");
  }

  /** @param {EntityId} id */
  delete(id) {
    throw new Error("delete() not implemented");
  }
}

module.exports = { TicketRepository };
