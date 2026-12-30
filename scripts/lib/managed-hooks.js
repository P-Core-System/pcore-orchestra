"use strict";

function commandIdentity(command) {
  if (typeof command !== "string") return null;
  const match = command.match(/(?:^|[/\\])([^/\\\s"']+\.js)(?:["']|$)/);
  return match ? match[1] : null;
}

function sourceIdentities(incoming, nested) {
  const identities = new Set();
  for (const item of incoming || []) {
    const hooks = nested ? item?.hooks || [] : [item];
    for (const hook of hooks) {
      const identity = commandIdentity(hook?.command);
      if (identity) identities.add(identity);
    }
  }
  return identities;
}

function mergeFlatEntries(existing, incoming) {
  const owned = sourceIdentities(incoming, false);
  const foreign = (existing || []).filter((entry) => !owned.has(commandIdentity(entry?.command)));
  return [...foreign, ...(incoming || [])];
}

function classifyGroup(group, owned) {
  const hooks = Array.isArray(group?.hooks) ? group.hooks : [];
  const managed = hooks.filter((hook) => owned.has(commandIdentity(hook?.command))).length;
  if (managed === 0) return "foreign";
  return managed === hooks.length ? "managed" : "ambiguous";
}

function mergeNestedGroups(existing, incoming, onAmbiguous = () => {}) {
  const owned = sourceIdentities(incoming, true);
  const preserved = [];
  for (const group of existing || []) {
    const kind = classifyGroup(group, owned);
    if (kind === "managed") continue;
    if (kind === "ambiguous") onAmbiguous(group);
    preserved.push(group);
  }
  return [...preserved, ...(incoming || [])];
}

function managedNestedGroups(groups, expected) {
  const owned = sourceIdentities(expected, true);
  return (groups || []).filter((group) => classifyGroup(group, owned) === "managed");
}

module.exports = {
  commandIdentity,
  sourceIdentities,
  mergeFlatEntries,
  classifyGroup,
  mergeNestedGroups,
  managedNestedGroups,
};
