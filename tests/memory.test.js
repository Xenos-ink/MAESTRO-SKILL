'use strict';

// P3 — Memory: scopes, promotion, decision log (master mission §6.4, phase P3
// "Tests first"). Written before the implementation; every test must fail
// until `maestro memory` exists.
//
// CLI contract under test (exit 0 ok · 1 runtime failure · 2 usage · 3 gate
// refusal with the gate code word on stderr):
//
//   maestro memory set <key> <value> --scope global|project|session
//       Stores {key, value} for the scope. Global entries are written under
//       MAESTRO_HOME only — never into <root>/.maestro/. Project entries land
//       in .maestro/project/memory.json (§6.4 layout). Session entries land
//       somewhere under .maestro/session/ (§6.4 pins the directory, not the
//       file name). Session scope needs no session setup beyond `maestro init`
//       (assumption: the design defines no session-start command).
//   maestro memory get <key> [--scope s]
//       Prints the stored value on stdout. Tests always pass --scope
//       explicitly; the default scope is an implementation choice.
//   maestro memory promote <key> --from session --to project|global
//       Moves the entry: the target scope stores it, the source scope no
//       longer does, and a DECISION line is appended to
//       .maestro/project/decisions.jsonl in the §6.4 format
//       {id, question_id?, decision, rationale, ts}; the line names the key
//       and the source and target scopes (exact wording unpinned).
//
// Assumption (design silent): the file under MAESTRO_HOME that holds global
// memory is an implementation choice (the §6.4 layout lists config.json and
// preferences.json), so the tests locate the entry by searching MAESTRO_HOME
// recursively for the JSON-encoded key, not by file name.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Verify the P3 memory scopes.',
  '## Intent', '- Literal ask: verify memory scopes.',
  '## End result', 'The memory scopes work.',
  '## Problem', 'Memory scopes are unverified.',
  '## What exists now', 'A repository with memory commands.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');

function projectDir(root) {
  return path.join(root, '.maestro', 'project');
}

function sessionDir(root) {
  return path.join(root, '.maestro', 'session');
}

function memoryJsonPath(root) {
  return path.join(projectDir(root), 'memory.json');
}

function decisionsPath(root) {
  return path.join(projectDir(root), 'decisions.jsonl');
}

// First file under dir whose text contains needle, or null. dir may not exist.
function findFileContaining(dir, needle) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findFileContaining(full, needle);
      if (hit) return hit;
    } else if (entry.isFile() && fs.readFileSync(full, 'utf8').includes(needle)) {
      return full;
    }
  }
  return null;
}

function readJsonl(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

function runOk(root, env, args, what) {
  const r = runCli(args, { cwd: root, env });
  assert.strictEqual(r.status, 0, `${what} must exit 0 — stderr: ${r.stderr.trim() || '(empty)'}`);
  return r;
}

// P2 commands: `maestro init`, then the goal_defined gate reads
// .maestro/project/GOAL.md, so the walk writes it before transitioning.
function initProject(root, env) {
  runOk(root, env, ['init'], 'maestro init (P2)');
  const goal = path.join(projectDir(root), 'GOAL.md');
  fs.mkdirSync(path.dirname(goal), { recursive: true });
  fs.writeFileSync(goal, GOAL_TEXT);
}

test('global writes go under MAESTRO_HOME only', () => {
  const root = mkProject();
  withHome((home, env) => {
    initProject(root, env);

    runOk(root, env, ['memory', 'set', 'theme', 'dark', '--scope', 'global'], 'memory set --scope global');

    const homeHit = findFileContaining(home, '"theme"');
    assert.ok(homeHit, `a file under MAESTRO_HOME must store the global entry (searched ${home})`);
    assert.ok(fs.readFileSync(homeHit, 'utf8').includes('"dark"'), `the stored value is dark — ${homeHit}`);

    const leaked = findFileContaining(path.join(root, '.maestro'), '"dark"');
    assert.strictEqual(leaked, null, `global memory must not land in the project (${leaked})`);
  });
});

test('memory get prints the stored value for --scope global and project', () => {
  const root = mkProject();
  withHome((home, env) => {
    initProject(root, env);

    runOk(root, env, ['memory', 'set', 'theme', 'dark', '--scope', 'global'], 'memory set --scope global');
    const globalGet = runOk(root, env, ['memory', 'get', 'theme', '--scope', 'global'], 'memory get --scope global');
    assert.ok(globalGet.stdout.includes('dark'), `get prints the value — stdout: ${globalGet.stdout.trim()}`);

    runOk(root, env, ['memory', 'set', 'favorite', 'chai', '--scope', 'project'], 'memory set --scope project');
    const projectGet = runOk(root, env, ['memory', 'get', 'favorite', '--scope', 'project'], 'memory get --scope project');
    assert.ok(projectGet.stdout.includes('chai'), `get prints the value — stdout: ${projectGet.stdout.trim()}`);
  });
});

test('promote session→project moves the key and logs DECISION', () => {
  const root = mkProject();
  withHome((home, env) => {
    initProject(root, env);

    runOk(root, env, ['memory', 'set', 'deploy', 'v1', '--scope', 'session'], 'memory set --scope session');
    const sessionHit = findFileContaining(sessionDir(root), '"deploy"');
    assert.ok(sessionHit, `the session entry must live under .maestro/session/ (searched ${sessionDir(root)})`);
    assert.ok(fs.readFileSync(sessionHit, 'utf8').includes('"v1"'), 'the session value is stored with the key');

    runOk(root, env, ['memory', 'promote', 'deploy', '--from', 'session', '--to', 'project'], 'memory promote --from session --to project');

    assert.ok(fs.existsSync(memoryJsonPath(root)), 'project scope stores entries in .maestro/project/memory.json (§6.4)');
    const memText = fs.readFileSync(memoryJsonPath(root), 'utf8');
    assert.ok(memText.includes('"deploy"'), 'the key moved into project memory');
    assert.ok(memText.includes('"v1"'), 'the value moved with the key');
    assert.strictEqual(
      findFileContaining(sessionDir(root), '"deploy"'),
      null,
      'the key no longer lives under .maestro/session/',
    );

    assert.ok(fs.existsSync(decisionsPath(root)), 'promote appends a DECISION line to .maestro/project/decisions.jsonl');
    const line = readJsonl(decisionsPath(root)).find((entry) => {
      const text = JSON.stringify(entry);
      return text.includes('deploy') && text.includes('session') && text.includes('project');
    });
    assert.ok(line, 'the DECISION line names the key and both scopes');
    assert.ok(typeof line.decision === 'string' && line.decision.length > 0, 'the line carries a decision');
    assert.ok(line.ts !== undefined && line.ts !== null && line.ts !== '', 'the line carries a timestamp');
  });
});
