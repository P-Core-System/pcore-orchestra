#!/usr/bin/env node
"use strict";
/**
 * Self-check for agent-contract.js module.
 */
const ac = require("../bundle/hooks/lib/agent-contract.js");

let fails = 0;
const ok = (name, cond, detail = "") => {
  if (cond) console.log(`PASS  ${name}`);
  else {
    fails++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

// ---- Permission constants ----
ok("PERM_READ = READ", ac.PERM_READ === "READ");
ok("PERM_WRITE = WRITE", ac.PERM_WRITE === "WRITE");
ok("PERM_EXECUTE = EXECUTE", ac.PERM_EXECUTE === "EXECUTE");
ok("PERM_DEPLOY = DEPLOY", ac.PERM_DEPLOY === "DEPLOY");
ok("PERM_ADMIN = ADMIN", ac.PERM_ADMIN === "ADMIN");

// ---- Known agents ----
ok("orchestra-planner has contract", typeof ac.getContract("orchestra-planner") === "object");
ok("orchestra-implementer has contract", typeof ac.getContract("orchestra-implementer") === "object");
ok("orchestra-verifier has contract", typeof ac.getContract("orchestra-verifier") === "object");
ok("orchestra-reviewer has contract", typeof ac.getContract("orchestra-reviewer") === "object");
ok("coding-agent has contract", typeof ac.getContract("coding-agent") === "object");
ok("qa-agent has contract", typeof ac.getContract("qa-agent") === "object");
ok("release-agent has contract", typeof ac.getContract("release-agent") === "object");
ok("on-call-engineer has contract", typeof ac.getContract("on-call-engineer") === "object");
ok("agent-selector has contract", typeof ac.getContract("agent-selector") === "object");

// ---- Unknown agent returns default ----
const def = ac.getContract("nonexistent-agent");
ok("unknown agent returns default contract", def.name === "unknown");
ok("unknown agent is readonly", def.readonly === true);
ok("unknown agent cannot deploy", def.canDeploy === false);
ok("unknown agent cannot admin", def.canAdmin === false);

// ---- Readonly checks ----
ok("planner is readonly", ac.isReadonly("orchestra-planner") === true);
ok("verifier is readonly", ac.isReadonly("orchestra-verifier") === true);
ok("reviewer is readonly", ac.isReadonly("orchestra-reviewer") === true);
ok("implementer is NOT readonly", ac.isReadonly("orchestra-implementer") === false);
ok("coding-agent is NOT readonly", ac.isReadonly("coding-agent") === false);
ok("on-call-engineer is NOT readonly", ac.isReadonly("on-call-engineer") === false);

// ---- Deploy permission ----
ok("release-agent can deploy", ac.canDeploy("release-agent") === true);
ok("planner cannot deploy", ac.canDeploy("orchestra-planner") === false);
ok("on-call-engineer cannot deploy", ac.canDeploy("on-call-engineer") === false);

// ---- Tool permission ----
ok("implementer can use write", ac.canUseTool("orchestra-implementer", "write") === true);
ok("planner cannot use write", ac.canUseTool("orchestra-planner", "write") === false);
ok("verifier can use bash", ac.canUseTool("orchestra-verifier", "bash") === true);

// ---- Permission boundary ----
ok("implementer has WRITE", ac.hasPermission("orchestra-implementer", ac.PERM_WRITE) === true);
ok("planner has READ", ac.hasPermission("orchestra-planner", ac.PERM_READ) === true);
ok("planner does NOT have WRITE", ac.hasPermission("orchestra-planner", ac.PERM_WRITE) === false);

// ---- End tokens ----
const plannerTokens = ac.getEndTokens("orchestra-planner");
ok("planner end tokens include PLAN_READY", plannerTokens.includes("PLAN_READY"));
const verifierTokens = ac.getEndTokens("orchestra-verifier");
ok("verifier end tokens include VERIFY_PASS", verifierTokens.includes("VERIFY_PASS"));
ok("verifier end tokens include VERIFY_FAIL", verifierTokens.includes("VERIFY_FAIL"));
const reviewerTokens = ac.getEndTokens("orchestra-reviewer");
ok("reviewer end tokens include ORCHESTRA_COMPLETE", reviewerTokens.includes("ORCHESTRA_COMPLETE"));
ok("reviewer end tokens include FIX_REQUIRED", reviewerTokens.includes("FIX_REQUIRED"));

// ---- Output validation ----
const validOut = ac.validateOutput("orchestra-planner", "Some plan text PLAN_READY");
ok("valid output with token passes", validOut.valid === true);
ok("valid output has no missing tokens", validOut.missingTokens.length === 0);

const invalidOut = ac.validateOutput("orchestra-planner", "Some plan text without token");
ok("output without end token fails", invalidOut.valid === false);
ok("output without token lists missing", invalidOut.missingTokens.includes("PLAN_READY"));

const emptyOut = ac.validateOutput("orchestra-planner", "");
ok("empty output fails", emptyOut.valid === false);

// ---- List contracts ----
const contracts = ac.listContracts();
ok("listContracts returns array", Array.isArray(contracts));
ok("listContracts includes core agents", contracts.includes("orchestra-planner"));
ok("listContracts includes corporate agents", contracts.includes("agent-selector"));

// ---- Execution limits ----
const implLimits = ac.getContract("orchestra-implementer").executionLimits;
ok("implementer maxSteps 200", implLimits.maxSteps === 200);
ok("implementer maxTokens 30000", implLimits.maxTokens === 30000);

const plannerLimits = ac.getContract("orchestra-planner").executionLimits;
ok("planner maxTokens 10000", plannerLimits.maxTokens === 10000);

// ---- Failure handling ----
const implFH = ac.getContract("orchestra-implementer").failureHandling;
ok("implementer failure onFailure retry", implFH.onFailure === "retry");
ok("implementer maxRetries 2", implFH.maxRetries === 2);

// ---- Default contract is restrictive ----
ok("default contract readonly", ac.getContract("unknown").readonly === true);
ok("default contract no deploy", ac.getContract("unknown").canDeploy === false);
ok("default contract empty tools", Array.isArray(ac.getContract("unknown").allowedTools) && ac.getContract("unknown").allowedTools.length === 0);

console.log(fails === 0 ? "\nALL agent-contract tests passed" : `\n${fails} test(s) FAILED`);
process.exit(fails === 0 ? 0 : 1);
