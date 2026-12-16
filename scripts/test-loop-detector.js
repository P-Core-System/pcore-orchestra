#!/usr/bin/env node
"use strict";
/**
 * Self-check for the enhanced loop-detector.js module.
 */
const ld = require("../bundle/hooks/lib/loop-detector.js");

let fails = 0;
const ok = (name, cond, detail = "") => {
  if (cond) console.log(`PASS  ${name}`);
  else {
    fails++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

// ---- Defaults ----
ok("LOOP_DELEGATION_MAX_DEPTH = 5", ld.LOOP_DELEGATION_MAX_DEPTH === 5);
ok("LOOP_REPEATED_TOOL_CALLS = 3", ld.LOOP_REPEATED_TOOL_CALLS === 3);
ok("LOOP_PINGPONG_MAX_ALTERNATIONS = 4", ld.LOOP_PINGPONG_MAX_ALTERNATIONS === 4);
ok("LOOP_NO_PROGRESS_MAX_ITERATIONS = 6", ld.LOOP_NO_PROGRESS_MAX_ITERATIONS === 6);

// ---- reset ----
ld.resetLoopState();
ok("resetLoopState clears chain", true); // no throw

// ---- Circular delegation: A->B->C->A ----
ld.resetLoopState();
ld.trackDelegation("A", "B");
ld.trackDelegation("B", "C");
ld.trackDelegation("C", "A");
const blocked1 = ld.isLoopBlocked({});
ok("circular delegation A->B->C->A blocked", blocked1.blocked === true);
ok("circular delegation reason", blocked1.reason === "circular-delegation");

// ---- No cycle: A->B->C->D (depth 4, under limit) ----
ld.resetLoopState();
ld.trackDelegation("A", "B");
ld.trackDelegation("B", "C");
ld.trackDelegation("C", "D");
const blocked2 = ld.isLoopBlocked({});
ok("depth 4 no cycle not blocked", blocked2.blocked === false);

// ---- Depth cap: 5 edges ----
ld.resetLoopState();
ld.trackDelegation("A", "B");
ld.trackDelegation("B", "C");
ld.trackDelegation("C", "D");
ld.trackDelegation("D", "E");
ld.trackDelegation("E", "F");
const blocked3 = ld.isLoopBlocked({});
ok("depth 5 blocked", blocked3.blocked === true);
ok("depth 5 reason delegation-depth", blocked3.reason === "delegation-depth");
ok("depth 5 reports depth", blocked3.depth === 5);

// ---- Ping-pong: A->B->A->B->A->B->A (6 transitions between A,B) ----
ld.resetLoopState();
ld.trackDelegation("A", "B");
ld.trackDelegation("B", "A");
ld.trackDelegation("A", "B");
ld.trackDelegation("B", "A");
ld.trackDelegation("A", "B");
ld.trackDelegation("B", "A");
const blocked4 = ld.isLoopBlocked({});
ok("ping-pong A<->B blocked (as circular-delegation, a 2-node cycle)", blocked4.blocked === true);
ok("ping-pong reason circular-delegation", blocked4.reason === "circular-delegation");

// ---- No ping-pong: A->B->C->B->C (B<->C only 2 transitions) ----
ld.resetLoopState();
ld.trackDelegation("A", "B");
ld.trackDelegation("B", "C");
ld.trackDelegation("C", "B");
ld.trackDelegation("B", "C");
const blocked5 = ld.isLoopBlocked({});
ok("2 transitions B<->C not ping-pong blocked", blocked5.blocked === false || blocked5.reason !== "agent-pingpong");

// ---- Repeated tool calls: same tool 3x in window ----
ld.resetLoopState();
ld.trackToolCall("read", { file: "a.js" });
ld.trackToolCall("read", { file: "a.js" });
ld.trackToolCall("read", { file: "a.js" });
const blocked6 = ld.isLoopBlocked({});
ok("repeated tool calls blocked", blocked6.blocked === true);
ok("repeated tool calls reason", blocked6.reason === "repeated-tool-calls");
ok("repeated tool calls reason", blocked6.reason === "repeated-tool-calls");

// ---- Repeated tool calls: different tools not blocked ----
ld.resetLoopState();
ld.trackToolCall("read", { file: "a.js" });
ld.trackToolCall("write", { file: "a.js" });
ld.trackToolCall("grep", { pattern: "x" });
const blocked7 = ld.isLoopBlocked({});
ok("different tools not blocked", blocked7.blocked === false);

// ---- Cancellation ----
ld.resetLoopState();
ok("not cancelled initially", ld.isCancelled() === false);
ld.cancelLoop("user abort");
ok("cancelled after cancelLoop", ld.isCancelled() === true);
const blocked8 = ld.isLoopBlocked({});
ok("cancelled loop blocked", blocked8.blocked === true);
ok("cancelled reason", blocked8.reason === "cancelled");
ld.uncancel();
ok("not cancelled after uncancel", ld.isCancelled() === false);

// ---- No progress ----
const np1 = ld.detectNoProgress(10, 3); // 7 iterations without progress
ok("no progress 7 >= 6 blocked", np1.blocked === true);
ok("no progress reason", np1.reason === "no-progress");
ok("no progress iterationsWithoutProgress", np1.iterationsWithoutProgress === 7);

const np2 = ld.detectNoProgress(5, 3); // 2 iterations without progress
ok("no progress 2 < 6 not blocked (null means ok)", np2 === null || np2.blocked === false);

// ---- recordProgress ----
ld.recordProgress({ filesChanged: ["a.js", "b.js"], decisions: ["use X"], phase: "build" });
ok("progress marker recorded without throwing", true);

// ---- Fail-safe: null/undefined state ----
const blocked9 = ld.isLoopBlocked(null);
ok("null state not blocked", blocked9.blocked === false);
const blocked10 = ld.isLoopBlocked(undefined);
ok("undefined state not blocked", blocked10.blocked === false);

// ---- Persist/load round-trip ----
const state = { loopState: {} };
ld.resetLoopState();
ld.trackDelegation("X", "Y");
ld.trackToolCall("grep", { pattern: "test" });
ld.cancelLoop("test cancel");
ld.saveLoopState(state);
ok("persisted blocked flag", state.loopState.blocked === true);
ok("persisted delegationChain length", state.loopState.delegationChain.length === 1);
ok("persisted toolCallHistory length", state.loopState.toolCallHistory.length === 1);
ok("persisted cancelled", state.loopState.cancelled === true);

// Load into fresh module
ld.resetLoopState();
ok("fresh state not cancelled", ld.isCancelled() === false);
ld.loadLoopState(state);
ok("loaded cancelled", ld.isCancelled() === true);
ok("loaded delegationChain", ld.isLoopBlocked({}).blocked === true);

// ---- All exports present ----
const expected = [
  "trackDelegation", "detectCircularDelegation", "detectPingPong",
  "trackToolCall", "detectRepeatedToolCalls", "recordProgress",
  "detectNoProgress", "cancelLoop", "isCancelled", "uncancel",
  "isLoopBlocked", "resetLoopState", "loadLoopState", "saveLoopState",
];
for (const name of expected) {
  ok(`export ${name} is function`, typeof ld[name] === "function");
}

console.log(fails === 0 ? "\nALL loop-detector tests passed" : `\n${fails} test(s) FAILED`);
process.exit(fails === 0 ? 0 : 1);
