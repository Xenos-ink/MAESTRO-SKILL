'use strict';

// Setups that keep MAESTRO from delegating (field report, 2026-11-26):
//   subagentDenied  a Claude Code settings file whose permissions.deny lists
//                   the subagent tool (Agent, Task, or Agent(...)/Task(...)):
//                   no native subagent can run, so without -d no task can be
//                   delegated at all. orvex-claude-delegate adds this rule.
//   foreignHooks    project settings that also run another orchestrator's
//                   hooks (orvex-hook.js), whose guard denies subagents and
//                   shell commands MAESTRO allows.
// Read-only; unreadable files are skipped.

const fs = require('node:fs');
const path = require('node:path');

const SUBAGENT_RULE = /^(?:Agent|Task)(?:\(.*\))?$/;
const FOREIGN_HOOK = /orvex-hook\.js/i;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function hookCommands(doc) {
  const out = [];
  const hooks = doc && doc.hooks && typeof doc.hooks === 'object' ? doc.hooks : {};
  for (const groups of Object.values(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) for (const h of (g && g.hooks) || []) if (h && typeof h.command === 'string') out.push(h.command);
  }
  return out;
}

function check(root, home = require('node:os').homedir()) {
  const project = ['settings.json', 'settings.local.json'].map((f) => path.join(root, '.claude', f));
  const files = [...project, path.join(home, '.claude', 'settings.json')];
  const subagentDenied = [];
  const foreignHooks = [];
  for (const file of files) {
    const doc = readJson(file);
    if (!doc) continue;
    const deny = doc.permissions && Array.isArray(doc.permissions.deny) ? doc.permissions.deny : [];
    if (deny.some((r) => typeof r === 'string' && SUBAGENT_RULE.test(r.trim()))) subagentDenied.push(file);
    if (project.includes(file) && hookCommands(doc).some((c) => FOREIGN_HOOK.test(c))) foreignHooks.push(file);
  }
  return { subagentDenied, foreignHooks };
}

// One line per finding, for doctor (`conflict: ...`) and session start.
function lines(found) {
  return [
    ...found.subagentDenied.map(
      (f) => `the Agent tool is denied in ${f} (permissions.deny): native subagents cannot run, so without -d no task can be delegated. Remove "Agent" from that list (orvex-claude-delegate adds it), or run with -d.`,
    ),
    ...found.foreignHooks.map(
      (f) => `another orchestrator's hooks (orvex) run in ${f}: its guard denies subagents and commands MAESTRO allows. Use one orchestrator per project: remove the orvex hooks here, or do not use MAESTRO here.`,
    ),
  ];
}

module.exports = { check, lines };
