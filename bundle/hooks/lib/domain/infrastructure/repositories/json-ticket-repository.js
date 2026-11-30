"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { withLock, readJsonSafe, writeJson, resolveStateDir } = require("../../../safe-write.js");
const { Ticket } = require("../../contexts/orchestration/aggregate/ticket.js");
const { TicketRepository } = require("../../contexts/orchestration/repository/ticket-repository.js");

class JsonTicketRepository extends TicketRepository {
  constructor(options = {}) {
    super();
    const stateDir = options.stateDir || path.join(os.homedir(), ".config", "opencode", "hooks", "state");
    this.dir = resolveStateDir(stateDir);
    this.file = path.join(this.dir, "tickets.json");
    fs.mkdirSync(this.dir, { recursive: true });
    if (!fs.existsSync(this.file)) {
      writeJson(this.file, {});
    }
  }

  _loadAll() {
    return readJsonSafe(this.file, {});
  }

  save(ticket) {
    const self = this;
    const data = self._loadAll();
    data[ticket.id.toString()] = ticket.toJSON();
    withLock(self.file, function() { writeJson(self.file, data); }, {});
    return ticket;
  }

  findById(id) {
    const key = id && id.toString ? id.toString() : String(id);
    const data = this._loadAll();
    const raw = data[key];
    if (!raw) return null;
    return this._hydrate(raw);
  }

  findByStatus(status) {
    const self = this;
    const data = self._loadAll();
    const target = status && status.toString ? status.toString() : String(status);
    var result = [];
    Object.keys(data).forEach(function(k) {
      var raw = data[k];
      if (raw.status === target) {
        result.push(self._hydrate(raw));
      }
    });
    return result;
  }

  findAll() {
    const self = this;
    const data = self._loadAll();
    var result = [];
    Object.keys(data).forEach(function(k) {
      result.push(self._hydrate(data[k]));
    });
    return result;
  }

  exists(id) {
    const key = id && id.toString ? id.toString() : String(id);
    const data = this._loadAll();
    return !!data[key];
  }

  delete(id) {
    const self = this;
    const key = id && id.toString ? id.toString() : String(id);
    const data = self._loadAll();
    delete data[key];
    withLock(self.file, function() { writeJson(self.file, data); }, {});
  }

  _hydrate(raw) {
    return new Ticket({
      id: raw.id,
      status: raw.status,
      title: raw.title,
      goal: raw.goal,
      agentStatus: raw.agentStatus,
      verificationStatus: raw.verificationStatus,
      reviewStatus: raw.reviewStatus,
      humanReview: raw.humanReview,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      version: raw.version,
    });
  }
}

var EntityId = require("../../shared-kernel/value-object/entity-id.js").EntityId;

module.exports = { JsonTicketRepository };
