'use strict';

// Acceptance tests for PHASE-02 — SessionStart with source=compact and a
// corrupt .maestro/session/default/notes.jsonl (SC-02).
// Written test-first in PHASE-01: expected to fail against pre-PHASE-02 code
// where SessionStart restore fails with RESTORE_FAILED and never records
// restored_from.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');

const VALID_NOTES = [
  JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', key: 'a', value: '1' }),
  JSON.stringify({ ts: '2026-01-01T00:00:02.000Z', key: 'b', value: '2' }),
  '',
].join('\n');

const VALID_AND_TORN_NOTES = [
  JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', key: 'a', value: '1' }),
  '{bad json',
  JSON.stringify({ ts: '2026-01-01T00:00:02.000Z', key: 'b', value: '2' }),
  '',
].join('\n');

const agentEnv = (env) => ({ ...env, CLAUDECODE: '1' });
const notesPath = (root) => path.join(root, '.maestro', 'session', 'default', 'notes.jsonl');
const currentPath = (root) => path.join(root, '.maestro', 'session', 'current.json');

function runOk(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(
    res.status,
    0,
    `maestro ${args.join(' ')} must exit 0 (got ${res.status}); stdout: ${res.stdout}; stderr: ${res.stderr}`,
  );
  return res;
}

function runSessionStart(root, env, payload) {
  const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', 'claude-code', '--event', 'session_start'], {
    cwd: root,
    env: agentEnv(env),
    input: JSON.stringify({ cwd: root, hook_event_name: 'SessionStart', ...payload }),
    encoding: 'utf8',
  });
  assert.strictEqual(res.status, 0, `SessionStart hook must exit 0 (got ${res.status}); stderr: ${res.stderr}`);
  return res;
}

function hookContextText(res) {
  const raw = res.stdout.trim();
  if (!raw) return '';
  const parsed = JSON.parse(raw);
  if (typeof parsed.context === 'string') return parsed.context;
  if (parsed.hookSpecificOutput && typeof parsed.hookSpecificOutput.additionalContext === 'string') {
    return parsed.hookSpecificOutput.additionalContext;
  }
  return raw;
}

function compactArchiveRel(root) {
  const dir = path.join(root, '.maestro', 'archive', 'compact');
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
  assert.ok(files.length >= 1, `expected compact archive under ${dir}`);
  return `.maestro/archive/compact/${files[files.length - 1]}`;
}

test('SessionStart source=compact with valid+torn notes.jsonl restores summary, records restored_from, keeps notes.jsonl unchanged, and injects one warning line', () => {
  const root = mkProject();
  withHome((_home, env) => {
    runOk(root, env, ['init']);
    runOk(root, env, ['config', 'wizard', '--answer', 'default-cli=none']);

    const file = notesPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, VALID_AND_TORN_NOTES, 'utf8');
    runOk(root, env, ['archive', '--reason', 'compact']);

    const archiveRel = compactArchiveRel(root);
    const before = fs.readFileSync(file);

    const hookRes = runSessionStart(root, env, {
      session_id: 'sess-p29-valid-torn',
      source: 'compact',
    });
    const context = hookContextText(hookRes);

    assert.doesNotMatch(context, /MAESTRO restore failed/, `SessionStart must not fail restore; context:\n${context}`);
    assert.match(context, /MAESTRO restored after compaction/, `SessionStart must inject restored summary; context:\n${context}`);

    assert.strictEqual(fs.existsSync(currentPath(root)), true, '.maestro/session/current.json must exist');
    const current = JSON.parse(fs.readFileSync(currentPath(root), 'utf8'));
    assert.strictEqual(
      current.restored_from && current.restored_from.path,
      archiveRel,
      `current.json restored_from.path must equal ${archiveRel}; got: ${JSON.stringify(current.restored_from)}`,
    );

    assert.strictEqual(
      Buffer.compare(fs.readFileSync(file), before),
      0,
      'notes.jsonl must remain byte-identical after SessionStart compact restore',
    );

    const warnLines = context
      .split(/\r?\n/)
      .filter((line) => /warning/i.test(line) && line.includes('notes.jsonl') && /line 2\b/.test(line));
    assert.strictEqual(
      warnLines.length,
      1,
      `injected SessionStart context must include one warning line mentioning notes.jsonl and line 2; context:\n${context}`,
    );
  });
});

test('SessionStart source=compact with torn-only notes.jsonl restores successfully, preserves torn bytes in notes.jsonl.corrupt-*, and warns', () => {
  const root = mkProject();
  withHome((_home, env) => {
    runOk(root, env, ['init']);
    runOk(root, env, ['config', 'wizard', '--answer', 'default-cli=none']);

    const file = notesPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, VALID_NOTES, 'utf8');
    runOk(root, env, ['archive', '--reason', 'compact']);

    const archiveRel = compactArchiveRel(root);
    const tornOnly = '{only bad json\nnot-json-either\n';
    const tornBytes = Buffer.from(tornOnly, 'utf8');
    fs.writeFileSync(file, tornBytes);

    const hookRes = runSessionStart(root, env, {
      session_id: 'sess-p29-torn-only',
      source: 'compact',
    });
    const context = hookContextText(hookRes);

    assert.doesNotMatch(context, /MAESTRO restore failed/, `SessionStart must not fail restore; context:\n${context}`);
    assert.match(context, /MAESTRO restored after compaction/, `SessionStart must inject restored summary; context:\n${context}`);

    const current = JSON.parse(fs.readFileSync(currentPath(root), 'utf8'));
    assert.strictEqual(
      current.restored_from && current.restored_from.path,
      archiveRel,
      `current.json restored_from.path must equal ${archiveRel}; got: ${JSON.stringify(current.restored_from)}`,
    );

    const dir = path.dirname(file);
    const corruptCopies = fs.readdirSync(dir).filter((name) => /^notes\.jsonl\.corrupt-/.test(name));
    assert.strictEqual(
      corruptCopies.length,
      1,
      `expected one notes.jsonl.corrupt-* file in ${dir}, found: ${corruptCopies.join(', ')}`,
    );
    assert.strictEqual(
      Buffer.compare(fs.readFileSync(path.join(dir, corruptCopies[0])), tornBytes),
      0,
      'kept notes.jsonl.corrupt-* file must preserve original torn bytes verbatim',
    );

    const restoredNotes = fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
    assert.deepStrictEqual(
      restoredNotes.map((entry) => ({ key: entry.key, value: entry.value })),
      [
        { key: 'a', value: '1' },
        { key: 'b', value: '2' },
      ],
      'notes.jsonl must hold the 2 archived notes after moving torn-only file aside',
    );

    const warnLines = context
      .split(/\r?\n/)
      .filter((line) => /warning/i.test(line) && line.includes(corruptCopies[0]));
    assert.strictEqual(
      warnLines.length,
      1,
      `injected SessionStart context must include one warning line naming ${corruptCopies[0]}; context:\n${context}`,
    );
  });
});
