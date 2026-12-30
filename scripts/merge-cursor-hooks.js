#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { mergeFlatEntries } = require("./lib/managed-hooks.js");

function main() {
  const [home, sourceFile] = process.argv.slice(2);
  if (!home || !sourceFile) throw new Error("Usage: merge-cursor-hooks.js HOME SOURCE");
  const target = path.join(home, "hooks.json");
  const source = JSON.parse(fs.readFileSync(sourceFile, "utf8"));
  let document = { version: 1, hooks: {} };
  if (fs.existsSync(target)) {
    try { document = JSON.parse(fs.readFileSync(target, "utf8")); } catch {}
  }
  if (!document || typeof document !== "object") document = { version: 1, hooks: {} };
  document.hooks = document.hooks && typeof document.hooks === "object" ? document.hooks : {};
  for (const [event, entries] of Object.entries(source.hooks || {})) {
    document.hooks[event] = mergeFlatEntries(document.hooks[event], entries);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(document, null, 2)}\n`);
  console.log("  Merged hooks.json ->", target);
}

if (require.main === module) main();
