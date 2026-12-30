#!/usr/bin/env node
"use strict";

const records = require("../../bundle/hooks/lib/execution-records.js");

const operation = process.argv[2];
const worker = process.argv[3] || "worker";
const count = Number(process.argv[4]) || 1;
const agentId = `concurrent-agent-${worker}`;

if (operation === "start") {
  for (let index = 0; index < count; index += 1) {
    const result = records.startRun({
      taskId: `concurrent-task-${worker}-${index}`,
      agentId,
      model: "concurrency-model",
      provider: "test",
    });
    if (!result.ok) process.exit(1);
  }
} else if (operation === "update") {
  const runs = records.queryRuns({ agentId, limit: count }).records;
  if (runs.length !== count) process.exit(1);
  for (const run of runs) {
    const result = records.updateRun(run.runId, {
      status: records.STATUS_COMPLETED,
      tokens: { total: 1 },
      metadata: { updatedBy: worker },
    });
    if (!result.ok) process.exit(1);
  }
} else {
  process.exit(2);
}
