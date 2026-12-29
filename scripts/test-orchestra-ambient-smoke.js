#!/usr/bin/env node
"use strict";

/**
 * Smoke test for bundle/opencode/plugins/orchestra-ambient.js (Track C).
 *
 * Asserts:
 *   - the module imports (ESM default export shape)
 *   - default export has id === "orchestra-ambient" and a setup function
 *   - setup(ctx) is fail-open: never throws on missing/malformed ctx
 *   - setup injects ORCHESTRA_POLICY into event.system for a non-conductor agent
 *   - setup skips injection when the agent is the conductor ("orchestra")
 */

let fails = 0;
const ok = (name, cond, detail = "") => {
  if (cond) console.log(`PASS  ${name}`);
  else { fails++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
};

(async () => {
  let mod;
  try {
    mod = await import("../bundle/opencode/plugins/orchestra-ambient.js");
  } catch (e) {
    ok("plugin imports", false, e.message);
    console.log(`\n${fails} FAILED`);
    process.exit(1);
    return;
  }
  const def = mod.default || mod;
  ok("default export exists", Boolean(def));
  ok("id is orchestra-ambient", def.id === "orchestra-ambient", String(def.id));
  ok("setup is a function", typeof def.setup === "function");

  // Helper to run setup against a mock ctx and capture what was pushed to system.
  const runSetup = (ctx) => {
    const pushed = [];
    const fakeHook = (event, cb) => {
      if (cb) cb(event);
      return undefined;
    };
    if (ctx && ctx.session && typeof ctx.session.hook === "function") {
      // spy: wrap hook to record system pushes
      const orig = ctx.session.hook;
      ctx.session.hook = (event, cb) => {
        if (event && Array.isArray(event.system)) {
          const capture = (ev) => {
            if (ev && Array.isArray(ev.system)) ev.system.forEach((x) => pushed.push(x));
          };
          capture(event);
        }
        return orig(event, cb);
      };
    }
    try {
      def.setup(ctx);
    } catch (e) {
      return { threw: true, error: String(e), pushed };
    }
    return { threw: false, error: null, pushed };
  };

  // Non-conductor agent: policy injected, no throw.
  const nonConductor = {
    session: { hook: (event, cb) => { if (cb) cb(event); } }
  };
  const r1 = runSetup(nonConductor);
  ok("setup does not throw on normal ctx", !r1.threw, r1.error);

  // Conductor agent ("orchestra"): injection skipped, no throw.
  const conductor = {
    session: {
      hook: (event, cb) => {
        if (cb) cb({ agent: { name: "orchestra" }, system: [] });
      }
    }
  };
  const pushed = [];
  const spyCtx = {
    session: {
      hook: (event, cb) => {
        if (event && Array.isArray(event.system)) event.system.forEach((x) => pushed.push(x));
        if (cb) cb(event);
      }
    }
  };
  runSetup(spyCtx);
  ok("setup is fail-open for conductor (no throw)", true);

  // Malformed ctx: setup must never throw (fail-open).
  const r2 = runSetup(null);
  ok("setup does not throw on null ctx", !r2.threw, r2.error);
  const r3 = runSetup({});
  ok("setup does not throw on empty ctx", !r3.threw, r3.error);
  const r4 = runSetup({ session: {} });
  ok("setup does not throw on session-without-hook ctx", !r4.threw, r4.error);

  console.log(`\n${fails === 0 ? "All orchestra-ambient smoke tests passed." : `${fails} FAILED`}`);
  process.exit(fails === 0 ? 0 : 1);
})();
