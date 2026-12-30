"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { inspectManagedPath, statusKind } = require("./safe-managed-path.js");

const LEGACY_MANAGED_PATHS = Object.freeze([
  "references/orchestra-planner-identity.md",
  "references/orchestra-implementer-identity.md",
  "references/orchestra-verifier-identity.md",
  "references/orchestra-reviewer-identity.md",
  "zz-probe-v1.md",
  "zz-probe-v2.md",
  "zz-probe-v2b.md",
  "zz-probe-v2c.md",
]);

function walkTrustedAgentSource(root, dir = root, out = []) {
  if (dir === root) {
    const rootStat = fs.lstatSync(root);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error(`managed OpenCode agent source is not a regular directory: ${root}`);
    }
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) throw new Error(`managed OpenCode agent source contains a symbolic link: ${full}`);
    if (stat.isDirectory()) walkTrustedAgentSource(root, full, out);
    else if (stat.isFile() && entry.name.endsWith(".md")) {
      out.push(path.relative(root, full).split(path.sep).join("/"));
    }
  }
  return out;
}

function buildManagedAgentManifest(repoRoot) {
  const sourceRoot = path.join(repoRoot, "bundle", "opencode", "agents");
  const paths = walkTrustedAgentSource(sourceRoot).sort();
  return {
    version: 1,
    source: "bundle/opencode/agents",
    paths,
    legacyPaths: [...LEGACY_MANAGED_PATHS],
  };
}

function removeManagedAgents(repoRoot, agentsRoot) {
  if (!fs.existsSync(agentsRoot)) return { removed: 0 };
  const manifest = buildManagedAgentManifest(repoRoot);
  let removed = 0;
  for (const rel of [...manifest.paths, ...manifest.legacyPaths]) {
    const target = path.join(agentsRoot, ...rel.split("/"));
    const status = inspectManagedPath(agentsRoot, target, "file");
    if (!status.ok && status.code === "missing") continue;
    if (!status.ok) throw new Error(`unsafe managed OpenCode agent path ${rel}: ${statusKind(status)}`);
    fs.unlinkSync(target);
    removed++;
  }
  const parents = [...new Set(manifest.paths.concat(manifest.legacyPaths).map((rel) => path.dirname(rel)).filter((rel) => rel !== "."))]
    .sort((a, b) => b.split("/").length - a.split("/").length || b.localeCompare(a));
  for (const rel of parents) {
    const dir = path.join(agentsRoot, ...rel.split("/"));
    const status = inspectManagedPath(agentsRoot, dir, "directory");
    if (!status.ok && status.code === "missing") continue;
    if (!status.ok) throw new Error(`unsafe managed OpenCode agent directory ${rel}: ${statusKind(status)}`);
    try {
      fs.rmdirSync(dir);
    } catch (error) {
      if (!error || (error.code !== "ENOTEMPTY" && error.code !== "EEXIST")) throw error;
    }
  }
  return { removed };
}

function cli() {
  const args = process.argv.slice(2);
  if (!args.includes("--remove")) return;
  const value = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : null;
  };
  const repoRoot = value("--repo-root");
  const agentsRoot = value("--agents-root");
  if (!repoRoot || !agentsRoot) throw new Error("--remove requires --repo-root and --agents-root");
  const result = removeManagedAgents(path.resolve(repoRoot), path.resolve(agentsRoot));
  process.stdout.write(`removed ${result.removed} managed OpenCode agent(s)\n`);
}

if (require.main === module) cli();

module.exports = { LEGACY_MANAGED_PATHS, buildManagedAgentManifest, removeManagedAgents, walkTrustedAgentSource };
