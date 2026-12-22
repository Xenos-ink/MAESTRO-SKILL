'use strict';

// Focused tests for the native tool telemetry of the project monitor
// (hooks/core/events/monitor_activity.js and the hooks that feed it).
//
// The cases here are the ones the producer can get wrong without the terminal
// in the way:
//   - the whole path a native call takes: hook -> .maestro/session/
//     monitor-events.jsonl -> lib/monitor/snapshot.js,
//   - the lifecycle of a call: a delivered start, an ended finish, a failed
//     finish,
//   - a denied call: never shown as running, and the verdict untouched,
//   - the CLI implementer: the run record stays its only truth,
//   - the boundaries: outside a project, outside the project paths, a fresh
//     mission nobody touched, an unwritable log, a log that grew too big.
//
// Temporary projects only: never the real home, never a real agent CLI, and
// nothing is written outside the temporary directory. The hooks are called in
// process (no hook entry point, no installed hook, no host).

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const preToolUse = require('../hooks/core/events/pre_tool_use.js');
const postToolUse = require('../hooks/core/events/post_tool_use.js');
const sessionStart = require('../hooks/core/events/session_start.js');
const monitor = require('../hooks/core/events/monitor_activity.js');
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `maestro-monitor-hooks-${label}-`));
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

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// A project whose state, history chain and phases.json agree: the guard
// verifies them before it lets a subagent write a product file.
function buildProject(options = {}) {
  const root = tempDir('project');
  const current = options.state || 'executing';
  const phasesText = `${JSON.stringify(
    {
      phases: { '04': { status: 'in_progress', file: '.maestro/project/phases/PHASE-04.md' } },
      tasks: {},
    },
    null,
    2,
  )}\n`;
  write(root, '.maestro/project/phases.json', phasesText);
  const phasesSha = sha256(phasesText);

  const first = {
    seq: 1,
    ts: '2026-12-01T00:00:00.000Z',
    from: null,
    to: current,
    actor: 'cli',
    reason: 'test fixture',
    prev_sha: null,
  };
  const second = {
    seq: 2,
    ts: '2026-12-01T00:00:00.000Z',
    type: 'PHASES_SAVED',
    data: { phases_sha256: phasesSha },
    actor: 'cli',
    prev_sha: sha256(JSON.stringify(first)),
  };
  write(
    root,
    '.maestro/project/history.jsonl',
    `${JSON.stringify({ ...first, sha: sha256(JSON.stringify(first)) })}\n${JSON.stringify({
      ...second,
      sha: sha256(JSON.stringify(second)),
    })}\n`,
  );
  writeJson(root, '.maestro/project/state.json', {
    state: current,
    plan: 'frozen',
    phases_sha256: phasesSha,
    history_head: sha256(JSON.stringify(second)),
    history_seq: 2,
  });
  writeJson(root, '.maestro/session/current.json', {
    delegation: 'native',
    host: options.host || 'kimi-code',
    session_id: 'session-0001',
    started_at: '2026-12-01T00:00:00.000Z',
  });
  return root;
}

// A mission nobody touched: the initial state and the init layout only.
function buildPristineProject() {
  const root = tempDir('pristine');
  writeJson(root, '.maestro/project/state.json', { state: 'initialized', plan: 'draft' });
  write(root, '.maestro/project/history.jsonl', `${JSON.stringify({ ts: '2026-12-01T00:00:00.000Z', to: 'initialized' })}\n`);
  writeJson(root, '.maestro/session/current.json', { delegation: 'native', started_at: '2026-12-01T00:00:00.000Z' });
  return root;
}

function ctx(root, payload, { host = 'kimi-code', event = 'pre_tool_use', env = {} } = {}) {
  return { host, event, payload, env, grant: true, root: () => root };
}

function eventsPath(root) {
  return path.join(root, '.maestro', 'session', 'monitor-events.jsonl');
}

function readEvents(root) {
  if (!fs.existsSync(eventsPath(root))) return [];
  return fs
    .readFileSync(eventsPath(root), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

// A native write tool call of a subagent.
function writePayload(file, agentId = 'agent-7') {
  const payload = {
    hook_event_name: 'PreToolUse',
    session_id: 'session-0001',
    tool_name: 'Write',
    tool_input: { file_path: file },
  };
  if (agentId !== null) payload.agent_id = agentId;
  return payload;
}

// A native read of a subagent: the guard does not classify it.
function readPayload(file, agentId = 'agent-9') {
  const payload = {
    hook_event_name: 'PreToolUse',
    session_id: 'session-0001',
    tool_name: 'Read',
    tool_input: { file_path: file },
  };
  if (agentId !== null) payload.agent_id = agentId;
  return payload;
}

// A native subagent launch: the guard allows it when the brief exists.
function launchPayload() {
  return {
    hook_event_name: 'PreToolUse',
    session_id: 'session-0001',
    tool_name: 'Task',
    tool_input: {
      description: 'a light task',
      prompt: 'Follow the brief at .maestro/session/briefs/light.md',
      subagent_type: 'general-purpose',
    },
  };
}

// One line of the log, as it is written.
const FILLER = `${JSON.stringify({
  ts: '2026-12-01T00:00:00.000Z',
  host: 'kimi-code',
  actor: 'main',
  stage: 'finish',
  tool: 'Write',
  paths: ['src/app.js'],
  ok: true,
})}\n`;

// --- the path a native call takes ---------------------------------------------

test('a native write is recorded and reaches the snapshot', () => {
  const root = buildProject();
  const payload = writePayload('src/app.js');

  const verdict = preToolUse.run(ctx(root, payload));
  assert.strictEqual(verdict.decision, 'allow', `the write is allowed: ${JSON.stringify(verdict)}`);

  const events = readEvents(root);
  assert.strictEqual(events.length, 1, 'one event is recorded');
  assert.strictEqual(events[0].actor, 'subagent:agent-7', 'the guard actor label is the identity');
  assert.strictEqual(events[0].stage, 'start', 'the delivered call is a start');
  assert.strictEqual(events[0].tool, 'Write', 'the tool name is recorded');
  assert.deepStrictEqual(events[0].paths, ['src/app.js'], 'the target is project relative');
  assert.strictEqual(events[0].ok, true, 'the delivered call is ok');
  assert.strictEqual(events[0].host, 'kimi-code', 'the host is recorded');
  assert.match(events[0].ts, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/, 'the timestamp is an ISO time');

  const snap = readSnapshot(root);
  const agent = snap.agents.find((item) => item.actor === 'subagent:agent-7');
  assert.ok(agent, 'the native actor is listed by the snapshot');
  assert.strictEqual(agent.status, 'running', 'a fresh start is a live actor');
  assert.strictEqual(agent.host, 'kimi-code', 'the host of the event is shown');
  assert.ok(
    snap.activity.some((item) => item.actor === 'subagent:agent-7' && item.paths.includes('src/app.js')),
    'the call is shown as activity',
  );
});

test('the ended call is a finish and the failed one keeps its failure', () => {
  const root = buildProject();
  const payload = writePayload('src/app.js');

  preToolUse.run(ctx(root, payload));
  const ok = postToolUse.run(ctx(root, payload, { event: 'post_tool_use' }));
  assert.strictEqual(ok.decision, 'allow', 'the hook still allows');

  const failure = writePayload('src/other.js', 'agent-8');
  preToolUse.run(ctx(root, failure));
  postToolUse.run(ctx(root, { ...failure, error: 'boom' }, { event: 'post_tool_use_failure' }));

  const events = readEvents(root);
  assert.strictEqual(events.length, 4, 'every stage is recorded');
  assert.strictEqual(events[1].stage, 'finish', 'the ended call is a finish');
  assert.strictEqual(events[1].ok, true, 'the ended call succeeded');
  assert.strictEqual(events[3].stage, 'finish', 'the failed call is a finish');
  assert.strictEqual(events[3].ok, false, 'the failed call keeps its failure');

  const snap = readSnapshot(root);
  const agent = snap.agents.find((item) => item.actor === 'subagent:agent-7');
  assert.strictEqual(agent.status, 'idle', 'a finished tool is not a running agent');
  assert.strictEqual(agent.active, false, 'a finished tool does not make the actor live');
});

// --- the boundaries -------------------------------------------------------------

test('a denied call is never shown as running and the verdict is untouched', () => {
  const root = buildProject();
  // The main agent may not write product files: the guard denies it.
  const payload = writePayload('src/app.js', null);

  const verdict = preToolUse.run(ctx(root, payload));
  assert.strictEqual(verdict.decision, 'deny', 'the main product write is denied');
  assert.strictEqual(verdict.code, 'MAIN_AGENT_PRODUCT_WRITE', 'the code word is unchanged');

  const events = readEvents(root);
  assert.strictEqual(events.length, 1, 'the attempt is recorded');
  assert.strictEqual(events[0].stage, 'finish', 'a denied call is never a start');
  assert.strictEqual(events[0].ok, false, 'the denied call is not ok');
  assert.strictEqual(events[0].actor, 'main', 'the main agent is the actor');

  const snap = readSnapshot(root);
  const agent = snap.agents.find((item) => item.actor === 'main');
  assert.ok(agent, 'the main agent is listed');
  assert.notStrictEqual(agent.status, 'running', 'a denied call is not a running actor');
});

test('outside a project nothing is written and the call is still allowed', () => {
  const root = tempDir('outside');
  const payload = writePayload('.maestro/notes.md', null);

  const verdict = preToolUse.run(ctx(root, payload));
  assert.strictEqual(verdict.decision, 'allow', 'the verdict is unchanged');
  assert.strictEqual(fs.existsSync(eventsPath(root)), false, 'no log is created outside a project');
  assert.strictEqual(fs.existsSync(path.join(root, '.maestro')), false, 'no .maestro is created');
});

test('a path outside the project is never recorded', () => {
  const root = buildProject();
  const outside = path.join(tempDir('elsewhere'), 'secret.txt');
  const payload = writePayload(outside, null);

  preToolUse.run(ctx(root, payload));
  const events = readEvents(root);
  assert.strictEqual(events.length, 1, 'the call is recorded');
  assert.deepStrictEqual(events[0].paths, [], 'the path outside the project is not published');
  assert.ok(!JSON.stringify(events).includes('secret.txt'), 'the name of the file is not published');
});

test('a fresh mission nobody touched stays untouched', () => {
  const root = buildPristineProject();
  const payload = writePayload('.maestro/notes.md', null);

  const verdict = preToolUse.run(ctx(root, payload));
  assert.strictEqual(verdict.decision, 'allow', 'the verdict is unchanged');
  assert.strictEqual(
    fs.existsSync(eventsPath(root)),
    false,
    'the monitor log must not be the first thing that touches a fresh mission',
  );
  const entries = fs.readdirSync(path.join(root, '.maestro', 'session'));
  assert.deepStrictEqual(entries, ['current.json'], 'the session folder holds only the session record');
});

test('a CLI implementer is not recorded again: the run record stays its truth', () => {
  const root = buildProject();
  const token = crypto.randomBytes(16).toString('hex');
  writeJson(root, '.maestro/session/active-runs.json', [
    {
      token_sha256: sha256(token),
      run_id: 'run-0001',
      engine: 'codex',
      task_id: 't1',
      phase: '04',
      started_at: '2026-12-01T00:00:00.000Z',
    },
  ]);
  const payload = writePayload('src/app.js', null);

  const verdict = preToolUse.run(ctx(root, payload, { env: { MAESTRO_EXECUTOR_TOKEN: token } }));
  assert.strictEqual(verdict.decision, 'allow', 'the verdict is unchanged');
  assert.strictEqual(verdict.actor.label, 'cli:codex:run-0001', 'the guard attributes the call to the run');

  assert.strictEqual(fs.existsSync(eventsPath(root)), false, 'no native event duplicates the live run');
  const snap = readSnapshot(root);
  const agent = snap.agents.find((item) => item.id === 'run-0001');
  assert.ok(agent, 'the live run is listed');
  assert.strictEqual(agent.status, 'running', 'the live run keeps its own status');
});

test('an unwritable log never changes the verdict', () => {
  const root = buildProject();
  // The session folder is a link out of the project: the recorder refuses it.
  const elsewhere = tempDir('link');
  fs.rmSync(path.join(root, '.maestro', 'session'), { recursive: true, force: true });
  fs.symlinkSync(elsewhere, path.join(root, '.maestro', 'session'), 'junction');

  const payload = writePayload('src/app.js');
  const verdict = preToolUse.run(ctx(root, payload));
  assert.strictEqual(verdict.decision, 'allow', 'the verdict is unchanged');
  assert.deepStrictEqual(fs.readdirSync(elsewhere), [], 'nothing is written through the link');
});

test('the log stays bounded: a log above the bound is rotated', () => {
  const root = buildProject();
  const filler = `${JSON.stringify({
    ts: '2026-12-01T00:00:00.000Z',
    host: 'kimi-code',
    actor: 'main',
    stage: 'finish',
    tool: 'Write',
    paths: ['src/app.js'],
    ok: true,
  })}\n`;
  fs.writeFileSync(eventsPath(root), filler.repeat(Math.ceil((monitor.MAX_BYTES + 4096) / filler.length)));

  const payload = writePayload('src/app.js');
  preToolUse.run(ctx(root, payload));

  const size = fs.statSync(eventsPath(root)).size;
  assert.ok(size <= monitor.MAX_BYTES + 4096, `the log stays bounded (${size} bytes)`);
  const events = readEvents(root);
  assert.ok(events.length <= monitor.KEEP_LINES + 1, `the oldest lines are dropped (${events.length} lines)`);
  assert.strictEqual(events[events.length - 1].actor, 'subagent:agent-7', 'the newest event is kept');
});

// --- the bound of the log --------------------------------------------------------

test('the whole new record counts in the bound, the separator included', () => {
  const root = buildProject();
  // A log just below the bound: the new record does not fit any more.
  const count = Math.floor((monitor.MAX_BYTES - 1) / FILLER.length);
  fs.writeFileSync(eventsPath(root), FILLER.repeat(count));
  const before = fs.statSync(eventsPath(root)).size;
  assert.ok(before <= monitor.MAX_BYTES, `the log starts below the bound (${before} bytes)`);

  preToolUse.run(ctx(root, writePayload('src/app.js')));

  const size = fs.statSync(eventsPath(root)).size;
  assert.ok(size <= monitor.MAX_BYTES, `the log stays inside its bound (${size} bytes)`);
  const events = readEvents(root);
  assert.strictEqual(events[events.length - 1].actor, 'subagent:agent-7', 'the newest event is kept');
});

test('a rotation that fails leaves the log untouched: the append is refused', () => {
  const root = buildProject();
  fs.writeFileSync(eventsPath(root), FILLER.repeat(Math.ceil((monitor.MAX_BYTES + 4096) / FILLER.length)));
  const before = fs.statSync(eventsPath(root)).size;

  // The tail of the log cannot be read: it cannot be reduced safely either.
  // (A permission is not portable: the same file is readable on Windows.)
  const original = fs.readSync;
  fs.readSync = () => {
    throw new Error('EIO: the read failed');
  };
  try {
    assert.strictEqual(
      monitor.record(root, { actor: 'main', stage: 'start', tool: 'Write' }),
      false,
      'the append is refused',
    );
  } finally {
    fs.readSync = original;
  }
  assert.strictEqual(fs.statSync(eventsPath(root)).size, before, 'the log is unchanged');
});

test('a log that cannot be read is never appended to', () => {
  const root = buildProject();
  fs.writeFileSync(eventsPath(root), FILLER);
  const before = fs.statSync(eventsPath(root)).size;

  const original = fs.readSync;
  fs.readSync = () => {
    throw new Error('EIO: the read failed');
  };
  try {
    assert.strictEqual(
      monitor.record(root, { actor: 'main', stage: 'start', tool: 'Write' }),
      false,
      'the append is refused',
    );
  } finally {
    fs.readSync = original;
  }
  assert.strictEqual(fs.statSync(eventsPath(root)).size, before, 'the log is unchanged');
});

test('a torn last line gets its newline: every line stays readable', () => {
  const root = buildProject();
  fs.writeFileSync(eventsPath(root), FILLER.trimEnd()); // no newline at the end

  preToolUse.run(ctx(root, writePayload('src/app.js')));

  const events = readEvents(root);
  assert.strictEqual(events.length, 2, 'the torn line and the new one are two lines');
  assert.strictEqual(events[0].tool, 'Write', 'the old line is intact');
  assert.strictEqual(events[1].actor, 'subagent:agent-7', 'the new line is the new event');
});

test('a log path that is not a plain file is never written or rewritten', () => {
  const root = buildProject();
  // A directory where the log belongs: it is never appended to, never
  // rewritten and never removed.
  fs.mkdirSync(eventsPath(root), { recursive: true });

  const verdict = preToolUse.run(ctx(root, writePayload('src/app.js')));
  assert.strictEqual(verdict.decision, 'allow', 'the verdict is unchanged');
  assert.ok(fs.statSync(eventsPath(root)).isDirectory(), 'the directory is untouched');
});

// --- the lifecycle of a launch and of a read -------------------------------------

test('a native launch ends: the start has a matching finish and no audit line', () => {
  const root = buildProject();
  // The guard allows a launch only with a brief.
  write(root, '.maestro/session/briefs/light.md', '# Brief — task light (tier light, mode write)\n');

  const payload = launchPayload();
  const verdict = preToolUse.run(ctx(root, payload));
  assert.strictEqual(verdict.decision, 'allow', `the launch is allowed: ${JSON.stringify(verdict)}`);

  let events = readEvents(root);
  assert.strictEqual(events.length, 1, 'the delivered launch is a start');
  assert.strictEqual(events[0].actor, 'main', 'the launching agent is the actor');
  assert.strictEqual(events[0].stage, 'start', 'the delivered launch is a start');
  assert.strictEqual(events[0].tool, 'Task', 'the tool name is recorded');

  const post = postToolUse.run(ctx(root, payload, { event: 'post_tool_use' }));
  assert.strictEqual(post.decision, 'allow', 'the hook still allows');

  events = readEvents(root);
  assert.strictEqual(events.length, 2, 'the ended launch is recorded');
  assert.strictEqual(events[1].actor, 'main', 'the launch ends under the same actor');
  assert.strictEqual(events[1].stage, 'finish', 'the ended launch is a finish');
  assert.strictEqual(events[1].ok, true, 'the launch succeeded');

  assert.strictEqual(
    fs.existsSync(path.join(root, '.maestro', 'audit', 'changes.jsonl')),
    false,
    'a launch changes no file: the audit keeps no line for it',
  );

  const snap = readSnapshot(root);
  const agent = snap.agents.find((item) => item.actor === 'main');
  assert.ok(agent, 'the launching agent is listed');
  assert.notStrictEqual(agent.status, 'running', 'the launch does not leave the agent running');
});

test('a native read is recorded with safe metadata and the main read is not', () => {
  const root = buildProject();
  const payload = readPayload('src/app.js');

  preToolUse.run(ctx(root, payload));
  let events = readEvents(root);
  assert.strictEqual(events.length, 1, 'the delivered read is recorded');
  assert.strictEqual(events[0].actor, 'subagent:agent-9', 'the native subagent is the actor');
  assert.strictEqual(events[0].stage, 'start', 'the delivered read is a start');
  assert.strictEqual(events[0].tool, 'Read', 'the tool name is recorded');
  assert.deepStrictEqual(events[0].paths, ['src/app.js'], 'the target is project relative');
  assert.deepStrictEqual(
    Object.keys(events[0]).sort(),
    ['actor', 'host', 'ok', 'paths', 'stage', 'tool', 'ts'],
    'only allowlisted metadata is recorded',
  );

  postToolUse.run(ctx(root, payload, { event: 'post_tool_use' }));
  events = readEvents(root);
  assert.strictEqual(events.length, 2, 'the ended read is recorded');
  assert.strictEqual(events[1].stage, 'finish', 'the ended read is a finish');

  // The snapshot sees the recent native work.
  const snap = readSnapshot(root);
  const agent = snap.agents.find((item) => item.actor === 'subagent:agent-9');
  assert.ok(agent, 'the native actor is listed by the snapshot');
  assert.strictEqual(agent.status, 'idle', 'the ended read leaves no actor running');
  assert.ok(agent.lastActionAt, 'the actor has a recent action');
  assert.ok(
    snap.activity.some((item) => item.actor === 'subagent:agent-9' && item.tool === 'Read'),
    'the read is shown as activity',
  );
});

test('a main read is not recorded and a CLI run keeps its own truth', () => {
  const root = buildProject();

  preToolUse.run(ctx(root, readPayload('src/app.js', null)));
  assert.strictEqual(fs.existsSync(eventsPath(root)), false, 'a main read leaves no event');

  const token = crypto.randomBytes(16).toString('hex');
  writeJson(root, '.maestro/session/active-runs.json', [
    {
      token_sha256: sha256(token),
      run_id: 'run-0003',
      engine: 'codex',
      task_id: 't1',
      phase: '04',
      started_at: '2026-12-01T00:00:00.000Z',
    },
  ]);
  preToolUse.run(ctx(root, readPayload('src/app.js', null)), { env: { MAESTRO_EXECUTOR_TOKEN: token } });
  assert.strictEqual(fs.existsSync(eventsPath(root)), false, 'a CLI run is never recorded again');
});

// --- the host of the session ----------------------------------------------------

test('a live run shows the model and the host the delegation carried', () => {
  const root = buildProject();
  // The record lib/delegation/dispatch.js writes for a live run: the model and
  // the host of the delegation, each only when it is truly known.
  writeJson(root, '.maestro/session/active-runs.json', [
    {
      token_sha256: sha256('token-of-the-run'),
      run_id: 'run-0002',
      engine: 'codex',
      task_id: 't1',
      phase: '04',
      model: 'openai/gpt-5-codex',
      host: 'kimi-code',
      started_at: '2026-12-01T00:00:00.000Z',
    },
  ]);

  const snap = readSnapshot(root);
  const agent = snap.agents.find((item) => item.id === 'run-0002');
  assert.ok(agent, 'the live run is listed');
  assert.strictEqual(agent.model, 'openai/gpt-5-codex', 'the model of the run is shown');
  assert.strictEqual(agent.host, 'kimi-code', 'the host of the run is shown');
});

test('the session records the host and the snapshot shows it', () => {
  const root = buildProject();
  const result = sessionStart.run(ctx(root, { source: 'startup', session_id: 'session-0001' }, { host: 'kimi-code' }));
  assert.strictEqual(result.decision, 'context', 'the session still injects its context');

  const record = JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'session', 'current.json'), 'utf8'));
  assert.strictEqual(record.host, 'kimi-code', 'the host is recorded in the session record');

  const snap = readSnapshot(root);
  assert.strictEqual(snap.host, 'kimi-code', 'the snapshot names the host');
  assert.strictEqual(snap.hostSource, '.maestro/session/current.json', 'the source of the host is named');
});

test('an unknown host never overwrites the host of the session', () => {
  const root = buildProject();
  sessionStart.run(ctx(root, { source: 'startup', session_id: 'session-0001' }, { host: 'not a host!' }));
  const record = JSON.parse(fs.readFileSync(path.join(root, '.maestro', 'session', 'current.json'), 'utf8'));
  assert.strictEqual(record.host, 'kimi-code', 'the recorded host survives');
});

// --- the recorder itself --------------------------------------------------------

test('the recorder refuses an unknown actor and a path that leaves the project', () => {
  const root = buildProject();
  assert.strictEqual(monitor.record(root, { actor: null, stage: 'start', tool: 'Write' }), false, 'no actor, no event');
  assert.strictEqual(
    monitor.record(root, { actor: 'cli:codex:run-1', stage: 'start', tool: 'Write' }),
    false,
    'a CLI run, no event',
  );
  assert.strictEqual(monitor.record(root, { actor: 'main', stage: 'start', tool: 'Write' }), true, 'a native actor is recorded');
  assert.strictEqual(fs.existsSync(eventsPath(root)), true, 'the log exists');
  assert.deepStrictEqual(monitor.projectPaths(root, ['../outside.txt', 'src/app.js']), ['src/app.js'], 'only the project path');
});

// --- the serialization of the appends ---------------------------------------------

// The lock file of the log: it sits next to the log, inside the project.
const lockPath = (root) => path.join(root, '.maestro', 'session', 'monitor-events.jsonl.lock');

// A child process that appends to the log of the project the way the hook of
// another agent does it: its own process, its own lock, its own rotation.
// The children start at the same moment, so the appends really do overlap.
const APPENDER = [
  "const monitor = require(process.env.MONITOR_MODULE);",
  "const root = process.env.MONITOR_ROOT;",
  "const startAt = Number(process.env.MONITOR_START_AT || '0');",
  'const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);',
  'while (Date.now() < startAt) wait(5);',
  "monitor.record(root, { host: 'kimi-code', actor: 'main', stage: 'start', tool: 'Write', paths: ['src/app.js'], ok: true });",
].join('\n');

const APPENDERS = 4;

function spawnAppender(root, startAt) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', APPENDER], {
      env: {
        ...process.env,
        MONITOR_MODULE: require.resolve('../hooks/core/events/monitor_activity.js'),
        MONITOR_ROOT: root,
        MONITOR_START_AT: String(startAt),
      },
      stdio: 'ignore',
    });
    child.on('error', reject);
    child.on('close', (code) => resolve(code));
  });
}

test('concurrent appends keep the log inside its bound and every line readable', async () => {
  const root = buildProject();
  // A log just below the bound: the appends have to rotate it, and the
  // rotation is the moment two writers would race.
  const count = Math.floor((monitor.MAX_BYTES - 1) / FILLER.length);
  fs.writeFileSync(eventsPath(root), FILLER.repeat(count));
  const before = fs.statSync(eventsPath(root)).size;
  assert.ok(before <= monitor.MAX_BYTES, `the log starts below the bound (${before} bytes)`);

  const startAt = Date.now() + 400;
  const codes = await Promise.all(
    Array.from({ length: APPENDERS }, () => spawnAppender(root, startAt)),
  );
  for (const code of codes) assert.strictEqual(code, 0, 'every appender ends well');

  const size = fs.statSync(eventsPath(root)).size;
  assert.ok(size <= monitor.MAX_BYTES, `the log stays inside its bound (${size} bytes)`);

  // Every line is still a whole record: no line was torn by a concurrent write.
  const lines = fs.readFileSync(eventsPath(root), 'utf8').split('\n').filter((line) => line.trim() !== '');
  const torn = lines.filter((line) => {
    try {
      JSON.parse(line);
      return false;
    } catch {
      return true;
    }
  });
  assert.deepStrictEqual(torn, [], 'no line was torn by a concurrent write');

  // Every appender is in the log: no record was lost to a rotation of
  // another process.
  const records = lines.map((line) => JSON.parse(line));
  const fresh = records.filter((event) => event.stage === 'start');
  assert.strictEqual(
    fresh.length,
    APPENDERS,
    `every concurrent appender recorded its event (${fresh.length} of ${APPENDERS})`,
  );
  assert.strictEqual(fs.existsSync(lockPath(root)), false, 'the lock is released');
});

test('the lock of the log is released: nothing is left behind', () => {
  const root = buildProject();
  preToolUse.run(ctx(root, writePayload('src/app.js')));
  assert.strictEqual(fs.existsSync(lockPath(root)), false, 'the lock is released');
  assert.strictEqual(readEvents(root).length, 1, 'the event is recorded');
});

test('a process that holds the lock keeps another process off the log', async () => {
  const root = buildProject();
  const lock = lockPath(root);
  const token = monitor.acquireLock(lock);
  assert.ok(token, 'the lock is taken');

  try {
    // Another process tries to append while the lock is held: it waits, and
    // it gives up rather than writing beside the holder.
    const code = await spawnAppender(root, Date.now());
    assert.strictEqual(code, 0, 'the other process ends well');
    assert.strictEqual(
      fs.existsSync(eventsPath(root)),
      false,
      'the other process wrote nothing while the lock was held',
    );
  } finally {
    monitor.releaseLock(lock, token);
  }

  // The lock is free again: the log grows.
  preToolUse.run(ctx(root, writePayload('src/app.js')));
  assert.strictEqual(readEvents(root).length, 1, 'the log grows once the lock is free');
});

test('the lock of a dead holder is preserved and the append is refused', () => {
  const root = buildProject();
  // A lock of a process that is gone: it is never removed, not even stale.
  const residue = `2147483646 ${'a'.repeat(32)}`;
  fs.writeFileSync(lockPath(root), residue);

  const verdict = preToolUse.run(ctx(root, writePayload('src/app.js')));
  assert.strictEqual(verdict.decision, 'allow', 'the verdict is unchanged');
  assert.strictEqual(fs.readFileSync(lockPath(root), 'utf8'), residue, 'the stale lock is preserved');
  assert.strictEqual(fs.existsSync(eventsPath(root)), false, 'no event is recorded while the stale lock remains');
});

test('a foreign lock file is never written and never removed', () => {
  const root = buildProject();
  const foreign = 'not a lock of ours\n';
  fs.writeFileSync(lockPath(root), foreign);

  const verdict = preToolUse.run(ctx(root, writePayload('src/app.js')));
  assert.strictEqual(verdict.decision, 'allow', 'the verdict is unchanged');
  assert.strictEqual(fs.readFileSync(lockPath(root), 'utf8'), foreign, 'the foreign file is untouched');
  assert.strictEqual(fs.existsSync(eventsPath(root)), false, 'no event is recorded while the path is foreign');
});

test('a lock path that is a link is never written and never removed', () => {
  const root = buildProject();
  const elsewhere = tempDir('lock-link');
  fs.symlinkSync(elsewhere, lockPath(root), 'junction');

  const verdict = preToolUse.run(ctx(root, writePayload('src/app.js')));
  assert.strictEqual(verdict.decision, 'allow', 'the verdict is unchanged');
  assert.ok(fs.lstatSync(lockPath(root)).isSymbolicLink(), 'the link is untouched');
  assert.deepStrictEqual(fs.readdirSync(elsewhere), [], 'nothing is written through the link');
});
