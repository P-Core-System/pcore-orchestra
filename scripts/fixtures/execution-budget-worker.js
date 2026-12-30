#!/usr/bin/env node
"use strict";

const budget = require("../../bundle/hooks/lib/execution-budget.js");

const worker = process.argv[2] || "worker";
const count = Number(process.argv[3]) || 1;
const state = {
  tokens: { run_id: `run-${worker}` },
  project: { slug: "concurrency-project" },
  last_subagent: `agent-${worker}`,
  model: "concurrency-model",
};

for (let index = 0; index < count; index += 1) {
  budget.consume(state, { toolCalls: 1 }, { maxToolCalls: 100000 });
}
