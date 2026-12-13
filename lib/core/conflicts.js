'use strict';

// Setups that keep MAESTRO from delegating (field report, 2026-11-26):
//   subagentDenied  a Claude Code settings file whose permissions.deny lists
//                   the subagent tool (Agent, Task, or Agent(...)/Task(...)):
//                   no native subagent can run, so without -d no task can be
//                   delegated at all. Another orchestrator can add this rule.
//   foreignHooks    project settings that run a PreToolUse hook which is not
//                   MAESTRO's and whose matcher covers Agent or Task: its
//                   guard can deny subagents and shell commands MAESTRO allows.
// Read-only; unreadable files are skipped.

const fs = require('node:fs');
const path = require('node:path');

const SUBAGENT_RULE = /^(?:Agent|Task)(?:\(.*\))?$/;
const MAESTRO_HOOK = /maestro-hook\.js/i;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// Claude Code matches a hook group's matcher as an anchored regex; an absent,
// empty or "*" matcher covers every tool.
function coversSubagent(matcher) {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (typeof matcher !== 'string') return false;
  try {
    const re = new RegExp(`^(?:${matcher})$`);
    return re.test('Agent') || re.test('Task');
  } catch {
    return matcher === 'Agent' || matcher === 'Task';
  }
}

function foreignSubagentHook(doc) {
  const groups = doc && doc.hooks && Array.isArray(doc.hooks.PreToolUse) ? doc.hooks.PreToolUse : [];
  return groups.some(
    (g) =>
      g &&
      coversSubagent(g.matcher) &&
      (Array.isArray(g.hooks) ? g.hooks : []).some(
        (h) => h && typeof h.command === 'string' && !MAESTRO_HOOK.test(h.command),
      ),
  );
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
    if (project.includes(file) && foreignSubagentHook(doc)) foreignHooks.push(file);
  }
  return { subagentDenied, foreignHooks };
}

// One line per finding, for doctor (`conflict: ...`) and session start.
function lines(found) {
  return [
    ...found.subagentDenied.map(
      (f) => `the Agent tool is denied in ${f} (permissions.deny): native subagents cannot run, so without -d no task can be delegated. Remove "Agent" (or "Task") from that list, or run with -d.`,
    ),
    ...found.foreignHooks.map(
      (f) => `another orchestrator's hook may run on the Agent tool in ${f} (a PreToolUse hook that is not MAESTRO's): its guard can deny the subagents and commands MAESTRO relies on. Use one orchestrator per project: remove that hook here, or do not use MAESTRO here.`,
    ),
  ];
}

module.exports = { check, lines };
