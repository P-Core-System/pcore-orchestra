"use strict";

/**
 * Value Object: EntityId
 *
 * Immutable value object representing the identity of any domain entity.
 * Wraps a string identifier; equality is value-based, not reference-based.
 *
 * Ubiquitous language: "EntityId" is the universal identifier for every
 * aggregate root and entity across all bounded contexts.
 */
class EntityId {
  constructor(value) {
    if (typeof value !== "string" || value.length === 0) {
      throw new Error("EntityId must be a non-empty string");
    }
    this.value = value;
    Object.freeze(this);
  }

  static generate() {
    const rand = Math.random().toString(36).slice(2, 14);
    const time = Date.now().toString(36);
    return new EntityId(time + rand);
  }

  static from(value) {
    try {
      return new EntityId(value);
    } catch {
      return null;
    }
  }

  equals(other) {
    return other instanceof EntityId && this.value === other.value;
  }

  toString() {
    return this.value;
  }

  toJSON() {
    return this.value;
  }
}

module.exports = { EntityId };
