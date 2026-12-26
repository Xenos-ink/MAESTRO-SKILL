'use strict';

// Focused unit tests for the monitor read model (lib/monitor/).
//
// The cases here are the ones the read model itself can get wrong, without
// the CLI and the terminal in the way:
//   - the transition an agent goes through (alive -> finished),
//   - the tokens that must stay hidden (the executor hash, the session id),
//   - the paths that must stay inside the project (traversal, absolute paths,
//     symlinks out of the project),
//   - the partial views a broken log or a corrupt file produce.
//
// Temporary projects only: never the real home, never a real agent CLI, and
// nothing is written outside the temporary directory.

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { readSnapshot } = require('../lib/monitor/snapshot.js');

const tempDirs = [];

process.on('exit', () => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // a locked temp dir must not crash the test process at exit
    }
  }
});

function tempDir(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `maestro-monitor-data-${label}-`));
  tempDirs.push(dir);
  return dir;
}

function write(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

function writeJson(root, rel, obj) {
  write(root, rel, `${JSON.stringify(obj, null, 2)}\n`);
}

// A small but real project: the state, one phase with one task, the task
// contract, the session, the active run and the audit trail.
function buildProject(options = {}) {
  const root = tempDir('project');
  const secret = options.secret === undefined ? 'ghp_0123456789abcdefghijklmnopqrstuvwxyz' : options.secret;

  writeJson(root, '.maestro/project/state.json', { state: 'executing', plan: 'frozen' });
  writeJson(root, '.maestro/project/phases.json', {
    phases: {
      '04': { status: 'in_progress', file: '.maestro/project/phases/PHASE-04.md' },
    },
    tasks: {
      mondata: {
        phase: '04',
        status: 'in_progress',
        implementer: 'kimi',
        contract: { path: '.maestro/evidence/04/mondata/contract.json' },
      },
    },
  });
  write(root, '.maestro/project/phases/PHASE-04.md', '# PHASE-04\n\n## Objective\nRead the project records.\n');
  write(root, '.maestro/project/PLAN.md', '# Plan\n\nPLAN-MARKER\n');
  writeJson(root, '.maestro/evidence/04/mondata/contract.json', {
    task_id: 'mondata',
    objective: `Read the project records (deploy token ${secret})`,
    scope: ['lib/monitor/'],
    constraints: ['Never show a credential.'],
    verification: ['node --test tests/monitor-data.test.js'],
  });
  writeJson(root, '.maestro/session/current.json', {
    delegation: 'cli',
    host: 'kimi',
    session_id: 'session-0001',
    started_at: '2026-12-01T00:00:00.000Z',
  });
  writeJson(root, '.maestro/session/active-runs.json', [
    {
      token_sha256: options.tokenSha,
      run_id: 'run-0001',
      engine: 'codex',
      task_id: 'mondata',
      phase: '04',
      started_at: '2026-12-01T00:00:00.000Z',
    },
  ]);
  write(
    root,
    '.maestro/audit/changes.jsonl',
    `${JSON.stringify({
      ts: '2026-12-01T00:00:01.000Z',
      tool: 'Write',
      paths: ['src/app.js'],
      actor: 'subagent:agent-7',
      ok: true,
      sha256: {},
    })}\n`,
  );
  return root;
}

// Every path the snapshot publishes.
function exposedPaths(snap) {
  const out = [];
  for (const file of snap.files) out.push(file.path);
  for (const event of snap.activity) for (const item of event.paths) out.push(item);
  return out;
}

test('an active run is running and becomes a finished run once it is recorded', () => {
  const root = buildProject();

  const running = readSnapshot(root);
  const live = running.agents.find((agent) => agent.id === 'run-0001');
  assert.ok(live, 'the active run is listed as an agent');
  assert.strictEqual(live.status, 'running');
  assert.strictEqual(live.active, true);
  assert.strictEqual(live.engine, 'codex');
  assert.strictEqual(live.taskId, 'mondata');

  // The run ends: it leaves the active list and its dispatch record lands.
  writeJson(root, '.maestro/session/active-runs.json', []);
  writeJson(root, '.maestro/evidence/04/mondata/run/dispatch.json', {
    schema: 'maestro-dispatch.v1',
    run_id: 'run-0001',
    actor: 'cli:codex:run-0001',
    engine: 'codex',
    model: 'gpt-5',
    status: 'completed',
    ts: '2026-12-01T00:05:00.000Z',
  });

  const finished = readSnapshot(root);
  const done = finished.agents.find((agent) => agent.id === 'run-0001');
  assert.ok(done, 'the run is still traceable');
  assert.strictEqual(done.status, 'finished');
  assert.strictEqual(done.outcome, 'completed');
  assert.strictEqual(done.active, false);
  assert.strictEqual(done.model, 'gpt-5');
  assert.strictEqual(done.actor, 'cli:codex:run-0001');
  assert.ok(finished.runs.some((run) => run.runId === 'run-0001'), 'the recorded run is listed');
});

test('a failed run is reported as failed, not as finished', () => {
  const root = buildProject();
  writeJson(root, '.maestro/session/active-runs.json', []);
  writeJson(root, '.maestro/evidence/04/mondata/run/dispatch.json', {
    run_id: 'run-0001',
    actor: 'cli:codex:run-0001',
    engine: 'codex',
    status: 'timeout',
    ts: '2026-12-01T00:05:00.000Z',
  });

  const snap = readSnapshot(root);
  const agent = snap.agents.find((item) => item.id === 'run-0001');
  assert.strictEqual(agent.status, 'failed');
  assert.strictEqual(agent.outcome, 'timeout');
});

test('the executor token hash and the session id never reach the snapshot', () => {
  const tokenSha = crypto.createHash('sha256').update('fixture-executor-token').digest('hex');
  const root = buildProject({ tokenSha });

  const raw = JSON.stringify(readSnapshot(root));
  assert.ok(!raw.includes(tokenSha), 'the executor token hash is not published');
  assert.ok(!raw.includes('session-0001'), 'the session id is not published');
});

test('a path outside the project is refused and reported', () => {
  const root = buildProject();
  fs.appendFileSync(
    path.join(root, '.maestro', 'audit', 'changes.jsonl'),
    `${JSON.stringify({
      ts: '2026-12-01T00:00:02.000Z',
      tool: 'Write',
      paths: ['../../outside/escape.txt', path.join(os.tmpdir(), 'outside-secret.txt')],
      actor: 'subagent:agent-9',
      ok: true,
    })}\n`,
  );

  const snap = readSnapshot(root);
  const paths = exposedPaths(snap);
  assert.ok(!paths.some((item) => item.includes('..')), 'no traversal path is published');
  assert.ok(!paths.some((item) => path.isAbsolute(item)), 'no absolute path is published');
  assert.ok(!paths.includes('../../outside/escape.txt'), 'the refused path is not published');
  assert.ok(
    snap.warnings.some((warning) => /outside the project/.test(warning)),
    'the refused path is reported as a warning',
  );
});

test('an absolute path inside the project is published as a relative path', () => {
  const root = buildProject();
  fs.appendFileSync(
    path.join(root, '.maestro', 'audit', 'changes.jsonl'),
    `${JSON.stringify({
      ts: '2026-12-01T00:00:04.000Z',
      tool: 'Edit',
      paths: [path.join(root, 'src', 'app.js')],
      actor: 'subagent:agent-7',
      ok: true,
    })}\n`,
  );

  const snap = readSnapshot(root);
  const file = snap.files.find((item) => item.path === 'src/app.js');
  assert.ok(file, 'the file is published with its project-relative path');
  assert.ok(!path.isAbsolute(file.path), 'no absolute path is published');
  assert.ok(!snap.warnings.some((warning) => /outside the project/.test(warning)), 'nothing was refused');
});

test('a symlink out of the project is refused', (t) => {
  const root = buildProject();
  const outside = tempDir('outside');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE-CONTENT-MARKER\n');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  try {
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'src', 'linked.js'), 'file');
  } catch (err) {
    t.skip(`this platform does not allow creating symlinks (${err.code || err.message})`);
    return;
  }
  fs.appendFileSync(
    path.join(root, '.maestro', 'audit', 'changes.jsonl'),
    `${JSON.stringify({
      ts: '2026-12-01T00:00:03.000Z',
      tool: 'Write',
      paths: ['src/linked.js'],
      actor: 'subagent:agent-9',
      ok: true,
    })}\n`,
  );

  const snap = readSnapshot(root);
  const paths = exposedPaths(snap);
  assert.ok(!paths.includes('src/linked.js'), 'the symlink out of the project is not published');
  assert.ok(!JSON.stringify(snap).includes('OUTSIDE-CONTENT-MARKER'), 'no file outside the project is read');
});

test('a torn log line yields a partial view and a warning', () => {
  const root = buildProject();
  fs.appendFileSync(
    path.join(root, '.maestro', 'audit', 'changes.jsonl'),
    '{"ts":"2026-12-01T00:00:02.000Z","tool":"Edit","paths":["src/second.js"]\n',
  );

  const snap = readSnapshot(root);
  assert.ok(snap.files.some((file) => file.path === 'src/app.js'), 'the complete lines are still shown');
  assert.ok(!snap.files.some((file) => file.path === 'src/second.js'), 'the torn line is not shown');
  assert.ok(snap.warnings.length > 0, 'the torn line is reported');
  assert.ok(snap.warnings.every((warning) => typeof warning === 'string' && warning.length > 0));
});

test('a corrupt file yields a partial view and a warning', () => {
  const root = buildProject();
  write(root, '.maestro/evidence/04/mondata/contract.json', '{ this file is not valid json');

  const snap = readSnapshot(root);
  assert.ok(snap.tasks.some((task) => task.id === 'mondata'), 'the task is still listed');
  assert.strictEqual(snap.tasks[0].objective, '', 'the unreadable directive is not invented');
  assert.ok(
    snap.warnings.some((warning) => /contract\.json/.test(warning)),
    'the corrupt file is reported',
  );
});

test('a credential in the directive is masked, not dropped', () => {
  const secret = 'ghp_0123456789abcdefghijklmnopqrstuvwxyz';
  const root = buildProject({ secret });

  const raw = JSON.stringify(readSnapshot(root));
  assert.ok(raw.includes('Read the project records'), 'the directive itself is shown');
  assert.ok(!raw.includes(secret), 'the credential is never shown');
});

test('an intended tool call is activity, never a recorded file', () => {
  const root = buildProject();
  writeJson(root, '.maestro/evidence/04/mondata/run/dispatch.json', {
    run_id: 'run-0002',
    actor: 'cli:kimi:run-0002',
    engine: 'kimi',
    status: 'completed',
    ts: '2026-12-01T00:06:00.000Z',
  });
  write(
    root,
    '.maestro/evidence/04/mondata/run/events.jsonl',
    `${JSON.stringify({
      role: 'assistant',
      content: 'RAW-MESSAGE-MARKER',
      tool_calls: [
        {
          type: 'function',
          id: 'call_1',
          function: { name: 'Write', arguments: JSON.stringify({ file_path: 'src/never-written.js', content: 'RAW-ARGUMENT-MARKER' }) },
        },
      ],
    })}\n`,
  );

  const snap = readSnapshot(root);
  const event = snap.activity.find((item) => item.paths.includes('src/never-written.js'));
  assert.ok(event, 'the intended file is listed as activity');
  assert.strictEqual(event.kind, 'intended-use');
  assert.ok(!snap.files.some((file) => file.path === 'src/never-written.js'), 'it is not a recorded file');
  const raw = JSON.stringify(snap);
  assert.ok(!raw.includes('RAW-MESSAGE-MARKER'), 'no message is shown');
  assert.ok(!raw.includes('RAW-ARGUMENT-MARKER'), 'no tool argument is shown');
});

// --- MD-1: no read ever leaves the project ----------------------------------

test('a task id that is not an identifier reads no file outside the project', () => {
  const root = buildProject();
  const outside = tempDir('outside');
  fs.writeFileSync(path.join(outside, 'brief.md'), 'OUTSIDE-BRIEF-MARKER\n');
  // A crafted task key: the path it would build leaves the project.
  writeJson(root, '.maestro/project/phases.json', {
    phases: { '04': { status: 'in_progress', file: '.maestro/project/phases/PHASE-04.md' } },
    tasks: {
      '../../../outside': {
        phase: '04',
        status: 'in_progress',
        contract: { path: '../../../outside/brief.md' },
      },
    },
  });

  const snap = readSnapshot(root);
  const raw = JSON.stringify(snap);
  assert.ok(!raw.includes('OUTSIDE-BRIEF-MARKER'), 'nothing outside the project is read');
  assert.ok(
    snap.warnings.some((warning) => /invalid phase or task id/.test(warning)),
    'the invalid identifier is reported',
  );
});

test('a phase file outside the phases directory is not read', () => {
  const root = buildProject();
  const outside = tempDir('outside');
  fs.writeFileSync(path.join(outside, 'phase.md'), 'OUTSIDE-PHASE-MARKER\n');
  writeJson(root, '.maestro/project/phases.json', {
    phases: {
      '04': { status: 'in_progress', file: path.join(outside, 'phase.md') },
    },
    tasks: {
      mondata: {
        phase: '04',
        status: 'in_progress',
        contract: { path: '.maestro/evidence/04/mondata/contract.json' },
      },
    },
  });

  const snap = readSnapshot(root);
  const raw = JSON.stringify(snap);
  assert.ok(!raw.includes('OUTSIDE-PHASE-MARKER'), 'the phase file outside the project is not read');
  assert.ok(snap.phases.length > 0, 'the phase is still listed');
});

test('a contract outside the evidence directory of its task is not read', () => {
  const root = buildProject();
  write(root, '.maestro/evidence/04/other/contract.json', JSON.stringify({ objective: 'FOREIGN-CONTRACT-MARKER' }));
  writeJson(root, '.maestro/project/phases.json', {
    phases: { '04': { status: 'in_progress', file: '.maestro/project/phases/PHASE-04.md' } },
    tasks: {
      mondata: {
        phase: '04',
        status: 'in_progress',
        contract: { path: '.maestro/evidence/04/other/contract.json' },
      },
    },
  });

  const snap = readSnapshot(root);
  const raw = JSON.stringify(snap);
  assert.ok(!raw.includes('FOREIGN-CONTRACT-MARKER'), 'the foreign contract is not read');
  assert.ok(
    snap.warnings.some((warning) => /evidence directory/.test(warning)),
    'the foreign contract is reported',
  );
});

test('a fixed path that is a link out of the project is not read', (t) => {
  const root = buildProject();
  const outside = tempDir('outside');
  fs.writeFileSync(path.join(outside, 'plan.md'), 'OUTSIDE-PLAN-MARKER\n');
  fs.rmSync(path.join(root, '.maestro', 'project', 'PLAN.md'));
  try {
    fs.symlinkSync(path.join(outside, 'plan.md'), path.join(root, '.maestro', 'project', 'PLAN.md'), 'file');
  } catch (err) {
    t.skip(`this platform does not allow creating symlinks (${err.code || err.message})`);
    return;
  }

  const snap = readSnapshot(root);
  assert.ok(!JSON.stringify(snap).includes('OUTSIDE-PLAN-MARKER'), 'the plan behind a link is not read');
  assert.ok(snap.warnings.length > 0, 'the refusal is reported');
});

test('a record that is not a regular file is not read', () => {
  const root = buildProject();
  fs.rmSync(path.join(root, '.maestro', 'project', 'state.json'));
  fs.mkdirSync(path.join(root, '.maestro', 'project', 'state.json'));

  const snap = readSnapshot(root);
  assert.strictEqual(snap.state, 'unknown', 'the state is unknown');
  assert.ok(snap.warnings.length > 0, 'the refusal is reported');
});

// --- MD-2: a failed attempt is not a recorded edit ---------------------------

test('a failed tool attempt stays activity and never becomes a recorded file', () => {
  const root = buildProject();
  fs.appendFileSync(
    path.join(root, '.maestro', 'audit', 'changes.jsonl'),
    `${JSON.stringify({
      ts: '2026-12-01T00:00:05.000Z',
      tool: 'Write',
      paths: ['src/denied.js'],
      actor: 'subagent:agent-7',
      ok: false,
    })}\n`,
  );

  const snap = readSnapshot(root);
  const attempt = snap.activity.find((item) => item.paths.includes('src/denied.js'));
  assert.ok(attempt, 'the attempt is shown as activity');
  assert.strictEqual(attempt.ok, false, 'the attempt keeps its failed status');
  assert.strictEqual(attempt.kind, 'failed-attempt', 'the attempt is labelled as an attempt');
  assert.ok(!snap.files.some((file) => file.path === 'src/denied.js'), 'the failed attempt is not a recorded file');
  assert.ok(snap.files.some((file) => file.path === 'src/app.js'), 'the recorded edit is still a file');
});

// --- MD-3: a native actor is only live when its event is recent --------------

test('a native actor with an old start is stale, not running', () => {
  const root = buildProject();
  write(
    root,
    '.maestro/session/monitor-events.jsonl',
    `${JSON.stringify({
      ts: '2026-01-01T00:00:00.000Z',
      host: 'kimi',
      actor: 'subagent:agent-7',
      stage: 'start',
      tool: 'Write',
      paths: ['src/app.js'],
      ok: true,
    })}\n`,
  );

  const snap = readSnapshot(root);
  const agent = snap.agents.find((item) => item.actor === 'subagent:agent-7');
  assert.ok(agent, 'the native actor is listed');
  assert.notStrictEqual(agent.status, 'running', 'an old start is not a live actor');
  assert.strictEqual(agent.status, 'stale', 'the old start is labelled stale');
  assert.strictEqual(agent.active, false, 'the old actor is not active');
  assert.strictEqual(agent.host, 'kimi', 'the host of the event is shown');
});

test('a native actor with a fresh start is running and a finished tool is not a finished actor', () => {
  const root = buildProject();
  const now = new Date().toISOString();
  write(
    root,
    '.maestro/session/monitor-events.jsonl',
    [
      JSON.stringify({
        ts: now,
        host: 'kimi',
        actor: 'subagent:agent-7',
        stage: 'start',
        tool: 'Write',
        paths: ['src/app.js'],
        ok: true,
      }),
      JSON.stringify({
        ts: now,
        host: 'kimi',
        actor: 'subagent:agent-8',
        stage: 'finish',
        tool: 'Edit',
        paths: ['src/app.js'],
        ok: true,
      }),
    ].join('\n'),
  );

  const snap = readSnapshot(root);
  const busy = snap.agents.find((item) => item.actor === 'subagent:agent-7');
  assert.strictEqual(busy.status, 'running', 'a fresh start is a live actor');
  assert.strictEqual(busy.active, true, 'a fresh start is active');

  const done = snap.agents.find((item) => item.actor === 'subagent:agent-8');
  assert.notStrictEqual(done.status, 'finished', 'a finished tool is not a finished agent');
  assert.strictEqual(done.active, false, 'a finished tool does not make the actor live');
  assert.strictEqual(done.lastStage, 'finish', 'the stage of the last event is shown');
});

// --- the live run is linked to the run directory of its task -----------------

test('an active run is linked to the run log of its task before its dispatch lands', () => {
  const root = buildProject();
  writeJson(root, '.maestro/session/active-runs.json', [
    {
      run_id: 'run-live-1',
      engine: 'kimi',
      task_id: 'mondata',
      phase: '04',
      started_at: new Date().toISOString(),
    },
  ]);
  write(
    root,
    '.maestro/evidence/04/mondata/run/events.jsonl',
    [
      JSON.stringify({
        role: 'assistant',
        tool_calls: [
          { type: 'function', id: 'call_1', function: { name: 'Read', arguments: JSON.stringify({ path: 'src/app.js' }) } },
        ],
      }),
      JSON.stringify({
        role: 'assistant',
        tool_calls: [
          { type: 'function', id: 'call_2', function: { name: 'Write', arguments: JSON.stringify({ file_path: 'src/newest.js' }) } },
        ],
      }),
    ].join('\n'),
  );

  const snap = readSnapshot(root);
  const agent = snap.agents.find((item) => item.id === 'run-live-1');
  assert.ok(agent, 'the live run is listed');
  assert.strictEqual(agent.actor, 'cli:kimi:run-live-1', 'the actor is the real one');
  assert.strictEqual(agent.status, 'running');
  assert.strictEqual(agent.active, true);
  assert.strictEqual(agent.run, '.maestro/evidence/04/mondata/run', 'the run path is shown');
  assert.ok(agent.lastTool, 'the latest tool is shown');
  assert.strictEqual(agent.lastTool.tool, 'Write', 'the latest tool is the newest one');
  assert.strictEqual(agent.lastTool.path, 'src/newest.js', 'the target of the latest tool is shown');
  assert.ok(
    snap.activity.some((item) => item.paths.includes('src/newest.js')),
    'the newest call of the live run is shown as activity',
  );
});

test('the newest calls of a live run come before the calls of the finished runs', () => {
  const root = buildProject();
  writeJson(root, '.maestro/session/active-runs.json', [
    { run_id: 'run-live-1', engine: 'kimi', task_id: 'mondata', phase: '04', started_at: new Date().toISOString() },
  ]);
  write(
    root,
    '.maestro/evidence/04/mondata/run/events.jsonl',
    `${JSON.stringify({
      role: 'assistant',
      tool_calls: [{ type: 'function', id: 'call_live', function: { name: 'Write', arguments: JSON.stringify({ file_path: 'src/live.js' }) } }],
    })}\n`,
  );
  writeJson(root, '.maestro/evidence/04/other/dispatch.json', {
    run_id: 'run-old-1',
    actor: 'cli:kimi:run-old-1',
    engine: 'kimi',
    status: 'completed',
    ts: '2026-12-01T00:06:00.000Z',
  });
  const oldCalls = [];
  for (let i = 0; i < 80; i += 1) {
    oldCalls.push(
      JSON.stringify({
        role: 'assistant',
        tool_calls: [{ type: 'function', id: `call_old_${i}`, function: { name: 'Read', arguments: JSON.stringify({ path: `src/old-${i}.js` }) } }],
      }),
    );
  }
  write(root, '.maestro/evidence/04/other/run/events.jsonl', `${oldCalls.join('\n')}\n`);

  const snap = readSnapshot(root);
  const live = snap.activity.findIndex((item) => item.paths.includes('src/live.js'));
  const old = snap.activity.findIndex((item) => item.paths.includes('src/old-79.js'));
  assert.ok(live >= 0, 'the live call is listed');
  assert.ok(live < old, 'the live call comes before the calls of the finished runs');
});

test('two calls of the same tool on the same file are two calls', () => {
  const root = buildProject();
  writeJson(root, '.maestro/evidence/04/mondata/run/dispatch.json', {
    run_id: 'run-0002',
    actor: 'cli:kimi:run-0002',
    engine: 'kimi',
    status: 'completed',
    ts: '2026-12-01T00:06:00.000Z',
  });
  write(
    root,
    '.maestro/evidence/04/mondata/run/events.jsonl',
    [
      JSON.stringify({
        role: 'assistant',
        tool_calls: [{ type: 'function', id: 'call_1', function: { name: 'Write', arguments: JSON.stringify({ file_path: 'src/twice.js' }) } }],
      }),
      JSON.stringify({
        role: 'assistant',
        tool_calls: [{ type: 'function', id: 'call_2', function: { name: 'Write', arguments: JSON.stringify({ file_path: 'src/twice.js' }) } }],
      }),
    ].join('\n'),
  );

  const snap = readSnapshot(root);
  const calls = snap.activity.filter((item) => item.paths.includes('src/twice.js'));
  assert.strictEqual(calls.length, 2, 'the two distinct calls are both listed');
});

// --- the directive of a task -------------------------------------------------

test('a constraint and an assumption that are plain strings are shown', () => {
  const root = buildProject();
  writeJson(root, '.maestro/evidence/04/mondata/contract.json', {
    task_id: 'mondata',
    objective: 'Read the project records.',
    constraints: 'Never show a credential.',
    assumptions: 'The records are the truth.',
    scope: 'lib/monitor/',
  });

  const snap = readSnapshot(root);
  const task = snap.tasks.find((item) => item.id === 'mondata');
  assert.deepStrictEqual(task.constraints, ['Never show a credential.']);
  assert.deepStrictEqual(task.assumptions, ['The records are the truth.']);
  assert.deepStrictEqual(task.scope, ['lib/monitor/']);
});

test('a hostile heading and control characters in the phase file are sanitized', () => {
  const root = buildProject();
  write(
    root,
    '.maestro/project/phases/PHASE-04.md',
    '# PHASE-04\n\n## Objective\x1b[31m\nRead the records.\x07\n\n## \u202eObjective\nReversed heading.\n',
  );

  const snap = readSnapshot(root);
  const raw = JSON.stringify(snap);
  assert.ok(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e]/.test(raw), 'no control character reaches the snapshot');
  assert.ok(snap.phases.length > 0, 'the phase is still listed');
});

test('a task with an empty id is listed without reading anything', () => {
  const root = buildProject();
  writeJson(root, '.maestro/project/phases.json', {
    phases: { '04': { status: 'in_progress', file: '.maestro/project/phases/PHASE-04.md' } },
    tasks: { '': { phase: '04', status: 'in_progress' } },
  });

  const snap = readSnapshot(root);
  assert.ok(snap.tasks.length > 0, 'the task is still listed');
  assert.ok(
    snap.warnings.some((warning) => /invalid phase or task id/.test(warning)),
    'the empty identifier is reported',
  );
});

// --- the bounded result metadata ---------------------------------------------

test('the run result exposes its start, its end, its model and its exit, and nothing else', () => {
  const root = buildProject();
  writeJson(root, '.maestro/session/active-runs.json', []);
  writeJson(root, '.maestro/evidence/04/mondata/run/dispatch.json', {
    run_id: 'run-0002',
    actor: 'cli:kimi:run-0002',
    engine: 'kimi',
    status: 'completed',
    relay_exit: 0,
    ts: '2026-12-01T00:06:00.000Z',
  });
  writeJson(root, '.maestro/evidence/04/mondata/run/result.json', {
    schema: 'delegate-relay.result.v1',
    status: 'completed',
    exitCode: 0,
    model: 'kimi-k2',
    startedAt: '2026-12-01T00:05:00.000Z',
    finishedAt: '2026-12-01T00:06:00.000Z',
    sessionId: 'SESSION-SECRET-MARKER',
    workdir: 'C:\\somewhere\\else',
    stderrPath: 'C:\\somewhere\\else\\stderr.txt',
  });

  const snap = readSnapshot(root);
  const agent = snap.agents.find((item) => item.id === 'run-0002');
  assert.strictEqual(agent.model, 'kimi-k2', 'the model is shown');
  assert.strictEqual(agent.exit, 0, 'the exit code is shown');
  assert.strictEqual(agent.startedAt, '2026-12-01T00:05:00.000Z', 'the start is shown');
  assert.strictEqual(agent.endedAt, '2026-12-01T00:06:00.000Z', 'the end is shown');
  const raw = JSON.stringify(snap);
  assert.ok(!raw.includes('SESSION-SECRET-MARKER'), 'the session id of the run is never shown');
  assert.ok(!raw.includes('C:\\somewhere\\else'), 'the workdir of the run is never shown');
});

// --- the live flag, the ordering and the real record shapes ------------------

test('live intents come first, recent edits next and the old intents last', () => {
  const root = buildProject();
  write(
    root,
    '.maestro/evidence/04/mondata/run/events.jsonl',
    `${JSON.stringify({
      role: 'assistant',
      tool_calls: [{ type: 'function', id: 'call_live', function: { name: 'Write', arguments: JSON.stringify({ file_path: 'src/live.js' }) } }],
    })}\n`,
  );
  writeJson(root, '.maestro/evidence/04/other/run/dispatch.json', {
    run_id: 'run-old-1',
    actor: 'cli:kimi:run-old-1',
    engine: 'kimi',
    status: 'completed',
    ts: '2026-12-01T00:06:00.000Z',
  });
  write(
    root,
    '.maestro/evidence/04/other/run/events.jsonl',
    `${JSON.stringify({
      role: 'assistant',
      tool_calls: [{ type: 'function', id: 'call_old', function: { name: 'Write', arguments: JSON.stringify({ file_path: 'src/old.js' }) } }],
    })}\n`,
  );

  const snap = readSnapshot(root);
  const live = snap.activity.find((item) => item.paths.includes('src/live.js'));
  const recent = snap.activity.find((item) => item.paths.includes('src/app.js'));
  const old = snap.activity.find((item) => item.paths.includes('src/old.js'));
  assert.strictEqual(live.live, true, 'the call of the active run is explicitly live');
  assert.strictEqual(recent.live, false, 'a recorded edit is not live');
  assert.strictEqual(old.live, false, 'the call of the finished run is historical');
  const at = (item) => snap.activity.indexOf(item);
  assert.ok(at(live) < at(recent), 'the active tool comes before the recent edit');
  assert.ok(at(recent) < at(old), 'the recent edit comes before the historical intent');
});

test('an empty shell audit event is activity, never a recorded edit', () => {
  const root = buildProject();
  fs.appendFileSync(
    path.join(root, '.maestro', 'audit', 'changes.jsonl'),
    [
      JSON.stringify({ ts: '2026-12-01T00:00:06.000Z', tool: 'Bash', paths: [], actor: 'subagent:agent-shell', ok: true }),
      JSON.stringify({ ts: '2026-12-01T00:00:07.000Z', tool: 'Read', paths: [], actor: 'subagent:agent-read', ok: true }),
    ].join('\n') + '\n',
  );

  const snap = readSnapshot(root);
  const shell = snap.activity.find((item) => item.actor === 'subagent:agent-shell');
  const read = snap.activity.find((item) => item.actor === 'subagent:agent-read');
  assert.strictEqual(shell.kind, 'shell-event', 'the empty shell call is a shell event');
  assert.strictEqual(read.kind, 'tool-event', 'the empty read is a tool event');
  assert.deepStrictEqual(snap.files.map((file) => file.path), ['src/app.js'], 'no empty event becomes a file');
});

test('the object fields of a real task review are published as safe values', () => {
  const root = buildProject();
  const sha = 'a'.repeat(64);
  writeJson(root, '.maestro/project/phases.json', {
    phases: { '04': { status: 'in_progress', file: '.maestro/project/phases/PHASE-04.md' } },
    tasks: {
      mondata: {
        phase: '04',
        status: 'returned',
        implementer: 'kimi',
        contract: { path: '.maestro/evidence/04/mondata/contract.json' },
        out_of_scope: [
          { path: 'lib/core/evidence.js', contract: 'scopefix' },
          { path: '../../outside/escape.js', contract: 'bad' },
        ],
        review: {
          diff: { path: '.maestro/evidence/04/mondata/diff.patch', sha256: sha },
          verify: {
            path: '.maestro/evidence/04/mondata/verify.log',
            sha256: sha,
            overall: 1,
            exits: [{ command: 'node --test', code: 1 }],
          },
          independent: {
            path: '.maestro/evidence/04/mondata/review.md',
            sha256: sha,
            reviewer: 'independent-mondata-r2',
          },
        },
      },
    },
  });

  const snap = readSnapshot(root);
  const task = snap.tasks.find((item) => item.id === 'mondata');
  assert.deepStrictEqual(task.review, {
    diff: '.maestro/evidence/04/mondata/diff.patch',
    verify: '.maestro/evidence/04/mondata/verify.log',
    verifyOutcome: 'failed (overall 1, 1 failed)',
    independent: '.maestro/evidence/04/mondata/review.md',
    reviewer: 'independent-mondata-r2',
  });
  assert.deepStrictEqual(task.outOfScope, [
    { path: 'lib/core/evidence.js', contract: 'scopefix' },
  ]);
  assert.ok(!JSON.stringify(snap).includes('[object Object]'), 'no object is shown as [object Object]');
  assert.ok(!JSON.stringify(snap).includes(sha), 'the review hashes are not published');
  assert.ok(
    snap.warnings.some((warning) => /outside the project/.test(warning)),
    'the out-of-scope path outside the project is refused and reported',
  );
});

test('a completed dispatch shows its host and its safe out-of-scope paths', () => {
  const root = buildProject();
  writeJson(root, '.maestro/session/active-runs.json', []);
  writeJson(root, '.maestro/evidence/04/mondata/run/dispatch.json', {
    run_id: 'run-0002',
    actor: 'cli:kimi:run-0002',
    engine: 'kimi',
    status: 'completed',
    host: 'claude-code',
    out_of_scope: [
      { path: 'lib/core/evidence.js', contract: 'scopefix' },
      { path: '../../outside/escape.js', contract: 'bad' },
    ],
    ts: '2026-12-01T00:06:00.000Z',
  });

  const snap = readSnapshot(root);
  const agent = snap.agents.find((item) => item.id === 'run-0002');
  const run = snap.runs.find((item) => item.runId === 'run-0002');
  assert.strictEqual(agent.host, 'claude-code', 'the host of the completed dispatch is shown');
  assert.strictEqual(run.host, 'claude-code', 'the run carries the same host');
  assert.deepStrictEqual(run.outOfScope, [
    { path: 'lib/core/evidence.js', contract: 'scopefix' },
  ], 'only the safe out-of-scope path is published');
  assert.ok(!JSON.stringify(snap).includes('outside/escape.js'), 'the outside path is not published');
});

test('the last known event host is the fallback when the session names no host', () => {
  const root = buildProject();
  writeJson(root, '.maestro/session/current.json', {
    delegation: 'cli',
    session_id: 'session-0001',
  });
  write(
    root,
    '.maestro/session/monitor-events.jsonl',
    [
      JSON.stringify({ ts: '2026-12-01T00:00:10.000Z', host: 'codex', actor: 'subagent:agent-7', stage: 'start', tool: 'Write', paths: [], ok: true }),
      JSON.stringify({ ts: '2026-12-01T00:00:11.000Z', host: 'kimi-code', actor: 'subagent:agent-8', stage: 'finish', tool: 'Edit', paths: [], ok: true }),
      JSON.stringify({ ts: '2026-12-01T00:00:12.000Z', host: 'unknown', actor: 'subagent:agent-9', stage: 'finish', tool: 'Read', paths: [], ok: true }),
    ].join('\n') + '\n',
  );

  const fallback = readSnapshot(root);
  assert.strictEqual(fallback.host, 'kimi-code', 'the last known event host is used');
  assert.strictEqual(fallback.hostSource, '.maestro/session/monitor-events.jsonl', 'the source is labelled');
  const agent = fallback.agents.find((item) => item.actor === 'subagent:agent-9');
  assert.strictEqual(agent.host, null, 'an "unknown" event host is not shown as a host');

  writeJson(root, '.maestro/session/current.json', {
    delegation: 'cli',
    host: 'unknown',
    session_id: 'session-0001',
  });
  const fromEvents = readSnapshot(root);
  assert.strictEqual(fromEvents.host, 'kimi-code', 'an "unknown" session host falls back to the last event');
  assert.strictEqual(fromEvents.hostSource, '.maestro/session/monitor-events.jsonl');

  writeJson(root, '.maestro/session/current.json', {
    delegation: 'cli',
    host: 'claude-code',
    session_id: 'session-0001',
  });
  const fromSession = readSnapshot(root);
  assert.strictEqual(fromSession.host, 'claude-code', 'the session host wins when it is known');
  assert.strictEqual(fromSession.hostSource, '.maestro/session/current.json');
});

test('a native start and finish keep their tool and target', () => {
  const root = buildProject();
  const now = new Date().toISOString();
  write(
    root,
    '.maestro/session/monitor-events.jsonl',
    [
      JSON.stringify({ ts: now, host: 'codex', actor: 'subagent:agent-7', stage: 'start', tool: 'Write', paths: ['src/native.js'], ok: true }),
      JSON.stringify({ ts: now, host: 'codex', actor: 'subagent:agent-8', stage: 'finish', tool: 'Edit', paths: ['src/finished.js'], ok: false }),
    ].join('\n') + '\n',
  );

  const snap = readSnapshot(root);
  const started = snap.agents.find((item) => item.actor === 'subagent:agent-7');
  assert.strictEqual(started.status, 'running');
  assert.strictEqual(started.lastStage, 'start');
  assert.deepStrictEqual(started.lastTool, { tool: 'Write', path: 'src/native.js' });

  const finished = snap.agents.find((item) => item.actor === 'subagent:agent-8');
  assert.strictEqual(finished.status, 'idle');
  assert.strictEqual(finished.lastStage, 'finish');
  assert.deepStrictEqual(finished.lastTool, { tool: 'Edit', path: 'src/finished.js' });
  assert.strictEqual(finished.host, 'codex');

  const activity = snap.activity.find((item) => item.actor === 'subagent:agent-8' && item.kind === 'native-event');
  assert.ok(activity, 'the native finish event is activity');
  assert.strictEqual(activity.stage, 'finish');
  assert.strictEqual(activity.tool, 'Edit');
  assert.deepStrictEqual(activity.paths, ['src/finished.js']);
  assert.strictEqual(activity.ok, false);
});

// --- the CLI actor, the run records and the plan path ------------------------

test('a cli actor seen only in the audit trail keeps its full actor and engine', () => {
  const root = buildProject();
  fs.appendFileSync(
    path.join(root, '.maestro', 'audit', 'changes.jsonl'),
    `${JSON.stringify({
      ts: '2026-12-01T00:00:07.000Z',
      tool: 'Write',
      paths: ['src/old.js'],
      actor: 'cli:kimi:run-old-1',
      ok: true,
      sha256: {},
    })}\n`,
  );

  const snap = readSnapshot(root);
  assert.ok(!snap.runs.some((run) => run.runId === 'run-old-1'), 'no run record exists for run-old-1');
  const agent = snap.agents.find((item) => item.id === 'run-old-1');
  assert.ok(agent, 'the cli actor of an audit line is listed');
  assert.strictEqual(agent.type, 'delegate');
  assert.strictEqual(agent.actor, 'cli:kimi:run-old-1');
  assert.strictEqual(agent.engine, 'kimi');
  assert.strictEqual(snap.agents.filter((item) => item.id === 'run-old-1').length, 1, 'the actor is one agent');
});

test('a corrupt dispatch record yields a warning naming the file and the run is still listed', () => {
  const root = buildProject();
  writeJson(root, '.maestro/session/active-runs.json', []);
  write(root, '.maestro/evidence/04/mondata/run/dispatch.json', '{"run_id": "run-0001", ');

  const snap = readSnapshot(root);
  assert.ok(snap.runs.some((run) => run.dir === '.maestro/evidence/04/mondata/run'), 'the run directory is still listed');
  assert.ok(
    snap.warnings.some((warning) => /evidence\/04\/mondata\/run\/dispatch\.json/.test(warning)),
    `the corrupt dispatch record is reported (warnings: ${JSON.stringify(snap.warnings)})`,
  );
});

test('a run result that is not a JSON object yields a warning naming the file and a missing record stays silent', () => {
  const root = buildProject();
  writeJson(root, '.maestro/session/active-runs.json', []);
  write(root, '.maestro/evidence/04/mondata/run/result.json', 'null');

  const snap = readSnapshot(root);
  assert.ok(!snap.warnings.some((warning) => /dispatch\.json/.test(warning)), 'a missing dispatch record is silent');
  assert.ok(
    snap.warnings.some((warning) => /evidence\/04\/mondata\/run\/result\.json/.test(warning)),
    `the unusable result record is reported (warnings: ${JSON.stringify(snap.warnings)})`,
  );
});

test('the plan path is published relative to the project when the plan is there, missing or refused', () => {
  const root = buildProject();
  const withPlan = readSnapshot(root);
  assert.strictEqual(withPlan.plan.path, '.maestro/project/PLAN.md');
  assert.match(withPlan.plan.text, /PLAN-MARKER/);

  const missingRoot = buildProject();
  fs.rmSync(path.join(missingRoot, '.maestro', 'project', 'PLAN.md'));
  const missing = readSnapshot(missingRoot);
  assert.strictEqual(missing.plan.path, '.maestro/project/PLAN.md');
  assert.ok(missing.warnings.some((warning) => /PLAN\.md is missing/.test(warning)), 'the missing plan is reported');

  const refusedRoot = buildProject();
  fs.rmSync(path.join(refusedRoot, '.maestro', 'project', 'PLAN.md'));
  fs.mkdirSync(path.join(refusedRoot, '.maestro', 'project', 'PLAN.md'));
  const refused = readSnapshot(refusedRoot);
  assert.strictEqual(refused.plan.path, '.maestro/project/PLAN.md');
  assert.ok(
    refused.warnings.some((warning) => /PLAN\.md is not a file of this project/.test(warning)),
    'the refused plan is reported',
  );
});
