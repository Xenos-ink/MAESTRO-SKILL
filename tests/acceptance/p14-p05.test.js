'use strict';

// PHASE-01 p01t3 — acceptance tests for findings F-009, F-010, F-011, F-012,
// F-013 and F-014 (PHASE-05):
//   F-009  an open event modal whose event ages out closes its overlay and
//          frees the keyboard shortcuts (the modal re-render stays covered);
//   F-010  a cli:<engine>:<runId> actor seen only in the audit trail is a
//          delegate with its full actor and engine (live and finished runs
//          stay covered);
//   F-011  table scrollLeft is restored by data-scroll key, not by document
//          ordinal, so a view switch starts the new table at 0;
//   F-012  the dead Files FAILED filter and the failed badge/note styling are
//          gone (D-004);
//   F-013  a malformed run dispatch.json or result.json yields a snapshot
//          warning naming that file while the run stays listed; a missing
//          record stays silent;
//   F-014  plan.path is the project-relative .maestro/project/PLAN.md when the
//          plan exists and when it is missing.
//
// Written before the fixes: F-009, F-010, F-011, F-012, F-013 and F-014 fail
// on the current tree; the F-009 modal re-render, F-010 live/finished runs,
// F-011 same-view preservation and F-013 missing-file tests pin behaviour that
// must stay covered. Every top-level test name starts with its finding id so
// a fix task can select its own tests with `node --test --test-name-pattern`.
//
// The DOM tests use the shared p14 harness; the snapshot tests build small
// temporary projects under os.tmpdir (modelled on tests/monitor-data.test.js)
// and never touch this repository.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { readSnapshot } = require('../../lib/monitor/snapshot.js');
const { css } = require('../../lib/monitor/web-ui.js');
const { baseSnapshot, cloneSnapshot, bootMonitor } = require('./p14-harness.js');

/* ==========================================================================
   TEMP PROJECT FIXTURES (F-010, F-013, F-014)
   ========================================================================== */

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `maestro-p14-p05-${label}-`));
  tempDirs.push(dir);
  return dir;
}

function write(root, rel, content) {
  const abs = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

function writeJson(root, rel, obj) {
  write(root, rel, `${JSON.stringify(obj, null, 2)}\n`);
}

// A small but real project, modelled on tests/monitor-data.test.js buildProject:
// the project state, one phase with one task and its contract, the plan, the
// session, the active run and the audit trail.
function buildProject() {
  const root = tempDir('project');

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
    objective: 'Read the project records',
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

/* ==========================================================================
   F-009 — a modal whose event ages out closes its overlay (web client)
   ========================================================================== */

test('F-009 an event modal whose event ages out closes its overlay and releases the keyboard shortcuts', async () => {
  const snap = cloneSnapshot(baseSnapshot());
  const harness = await bootMonitor(snap);
  const doc = harness.document;
  const overlay = doc.getElementById('overlay-root');

  const eventRow = doc.querySelector('[data-scroll="overview-events"] [data-row-type="event"]');
  assert.ok(eventRow, 'the Overview feed lists the activity events');
  assert.strictEqual(overlay.innerHTML, '', 'no overlay is open before the event is opened');

  harness.dblclick(eventRow);
  assert.ok(doc.querySelector('[data-testid="record-modal"]'), 'double-clicking the event row opens its record modal');
  assert.ok(overlay.innerHTML.length > 0, 'the overlay root holds the open record modal');

  // The selected event leaves the snapshot: the next poll no longer finds it.
  const next = cloneSnapshot(snap);
  next.activity = next.activity.slice(1);
  next.generatedAt = '2026-12-01T10:00:11.000Z';
  harness.setSnapshot(next);
  harness.advance(1000);
  await harness.flush();

  assert.strictEqual(overlay.innerHTML, '', 'the overlay is empty once the record is no longer in the snapshot');
  assert.ok(doc.querySelector('[data-testid="record-modal"]') === null, 'no record modal is rendered for the aged-out event');

  // The client state is private: state.modal === null is observed through
  // its consequences. A modal state left set would reopen the modal when the
  // same event is delivered again.
  const again = cloneSnapshot(snap);
  again.generatedAt = '2026-12-01T10:00:12.000Z';
  harness.setSnapshot(again);
  harness.advance(1000);
  await harness.flush();
  assert.strictEqual(overlay.innerHTML, '', 'the closed modal state does not reopen when the event is delivered again');
  assert.ok(doc.querySelector('[data-testid="record-modal"]') === null, 'no record modal is rendered after the event returns');

  // ... and the next global shortcut is not swallowed by a modal branch.
  harness.keydown('2', { target: doc.body });
  assert.ok(doc.querySelector('[data-view="agents"]'), "pressing '2' switches to the Agents view");
  assert.ok(doc.querySelector('[data-view="overview"]') === null, 'the Overview view was replaced by the Agents view');
});

test('F-009 a poll that changes the open record keeps the modal open and re-renders it', async () => {
  const snap = cloneSnapshot(baseSnapshot());
  const harness = await bootMonitor(snap);
  const doc = harness.document;

  const openBtn = doc.querySelector('[data-open-type="agent"]');
  assert.ok(openBtn, 'the Overview exposes the open-record button of the selected agent');
  harness.click(openBtn);
  const modalBody = doc.querySelector('.modal-body');
  assert.ok(modalBody, 'the agent record modal is open');
  assert.ok(/RUNNING/.test(modalBody.textContent), `the modal shows the running agent (${modalBody.textContent})`);

  const next = cloneSnapshot(snap);
  next.generatedAt = '2026-12-01T10:00:12.000Z';
  next.agents[0].status = 'idle';
  next.agents[0].active = false;
  harness.setSnapshot(next);
  harness.advance(1000);
  await harness.flush();

  assert.ok(doc.querySelector('[data-testid="record-modal"]'), 'the record still exists, so the modal stays open');
  const modalAfter = doc.querySelector('.modal-body');
  assert.ok(modalAfter, 'the modal body is rendered');
  assert.ok(/IDLE/.test(modalAfter.textContent), `the open modal re-rendered with the changed agent state (${modalAfter.textContent})`);
});

/* ==========================================================================
   F-010 — cli:<engine>:<runId> actor identity (monitor data)
   ========================================================================== */

test('F-010 a cli:<engine>:<runId> actor seen only in the audit trail is a delegate with its full actor and engine', () => {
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
  assert.ok(!snap.runs.some((run) => run.runId === 'run-old-1'), 'no run record or run directory exists for run-old-1');
  const agent = snap.agents.find((item) => item.id === 'run-old-1');
  assert.ok(agent, 'the cli actor seen only in the audit trail is listed as an agent');
  assert.strictEqual(agent.type, 'delegate', `a cli:<engine>:<runId> actor is a CLI delegate (got ${JSON.stringify(agent.type)})`);
  assert.strictEqual(agent.actor, 'cli:kimi:run-old-1', `the full cli:<engine>:<runId> actor is kept (got ${JSON.stringify(agent.actor)})`);
  assert.strictEqual(agent.engine, 'kimi', `the engine is parsed from the actor (got ${JSON.stringify(agent.engine)})`);

  const event = snap.activity.find((item) => item.actor === 'cli:kimi:run-old-1');
  assert.ok(event, 'the audit line keeps the cli actor in the activity list');
});

test('F-010 a live run and a finished run keep their delegate identity and engine', () => {
  const root = buildProject();

  const running = readSnapshot(root);
  const live = running.agents.find((agent) => agent.id === 'run-0001');
  assert.ok(live, 'the active run is listed as an agent');
  assert.strictEqual(live.status, 'running');
  assert.strictEqual(live.active, true);
  assert.strictEqual(live.type, 'delegate', 'a live cli run is a delegate');
  assert.strictEqual(live.actor, 'cli:codex:run-0001', 'a live cli run keeps its full actor');
  assert.strictEqual(live.engine, 'codex');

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
  assert.ok(done, 'the finished run is still traceable');
  assert.strictEqual(done.status, 'finished');
  assert.strictEqual(done.outcome, 'completed');
  assert.strictEqual(done.active, false);
  assert.strictEqual(done.type, 'delegate', 'a finished cli run is a delegate');
  assert.strictEqual(done.actor, 'cli:codex:run-0001', 'a finished cli run keeps its dispatch actor');
  assert.strictEqual(done.engine, 'codex');
  assert.ok(finished.runs.some((run) => run.runId === 'run-0001'), 'the recorded run is listed');
});

/* ==========================================================================
   F-011 — table scrollLeft restored by key, not by document ordinal
   ========================================================================== */

test('F-011 switching views restores table scrollLeft by data-scroll key so Files opens at 0 and Overview starts fresh', async () => {
  const snap = cloneSnapshot(baseSnapshot());
  const harness = await bootMonitor(snap);
  const doc = harness.document;

  const overview = doc.querySelector('[data-scroll="overview-workers"]');
  assert.ok(overview, 'the Overview agents table is mounted');
  assert.strictEqual(overview.scrollLeft, 0, 'the Overview table starts at scrollLeft 0');

  overview.scrollLeft = 75;

  harness.keydown('4', { target: doc.body });
  const files = doc.querySelector('[data-scroll="files-list"]');
  assert.ok(files, 'the Files view renders its named table');
  assert.strictEqual(files.scrollLeft, 0, `the Files table starts at scrollLeft 0, not the outgoing Overview offset (got ${files.scrollLeft})`);

  harness.keydown('1', { target: doc.body });
  const overviewAgain = doc.querySelector('[data-scroll="overview-workers"]');
  assert.ok(overviewAgain, 'the Overview table is mounted again');
  assert.strictEqual(overviewAgain.scrollLeft, 0, `the Overview table starts fresh when the view is opened again (got ${overviewAgain.scrollLeft})`);
});

test('F-011 a same-view data patch keeps the named table scrollLeft', async () => {
  const snap = cloneSnapshot(baseSnapshot());
  const harness = await bootMonitor(snap);
  const doc = harness.document;

  const overview = doc.querySelector('[data-scroll="overview-workers"]');
  assert.ok(overview, 'the Overview agents table is mounted');
  overview.scrollLeft = 75;
  overview.scrollTop = 90;

  const next = cloneSnapshot(snap);
  next.generatedAt = '2026-12-01T10:00:12.000Z';
  next.tasks[0].status = 'done';
  harness.setSnapshot(next);
  harness.advance(1000);
  await harness.flush();

  assert.match(
    doc.querySelector('.phase-seg[data-phase-id="01"] .seg-meta').textContent,
    /1\/1 done/,
    'the non-activity data change was rendered',
  );
  const after = doc.querySelector('[data-scroll="overview-workers"]');
  assert.ok(after, 'the Overview table is rendered after the poll');
  assert.strictEqual(after.scrollLeft, 75, 'the named table scrollLeft is preserved across a same-view data patch');
  assert.strictEqual(after.scrollTop, 90, 'the named table scrollTop is preserved across a same-view data patch');
});

/* ==========================================================================
   F-012 — the dead Files FAILED filter and failed styling are removed (D-004)
   ========================================================================== */

test('F-012 the Files view drops the dead FAILED filter and renders no failed file badge or note', async () => {
  const snap = cloneSnapshot(baseSnapshot());
  snap.activity.unshift({
    ts: '2026-12-01T10:00:05.000Z', actor: 'subagent:a1', tool: 'Write',
    paths: ['src/x.js'], ok: false, kind: 'failed-attempt', stage: 'edit', source: 'hook', live: false,
  });
  snap.files.push({
    path: 'src/x.js',
    actor: 'subagent:a1',
    tool: 'Write',
    ts: '2026-12-01T10:00:05.000Z',
    ok: true,
    edits: 1,
    history: [{ ts: '2026-12-01T10:00:05.000Z', actor: 'subagent:a1', tool: 'Write', ok: true }],
  });
  const harness = await bootMonitor(snap);
  const doc = harness.document;

  assert.ok(!css.includes('.status-badge.fs-failed'), 'the failed file badge style is removed');
  assert.ok(!css.includes('.file-note.note-failed'), 'the failed file note style is removed');
  assert.ok(css.includes('.status-badge.fs-edited'), 'the edited file badge style stays');

  harness.keydown('4', { target: doc.body });
  const view = doc.querySelector('#viewport [data-view="files"]');
  assert.ok(view, 'the Files view is shown');

  assert.ok(
    doc.querySelector('[data-filter-key="files"][data-filter-value="failed"]') === null,
    'the dead FAILED filter chip no longer exists',
  );
  const editedChip = doc.querySelector('[data-filter-key="files"][data-filter-value="edited"]');
  assert.ok(editedChip, 'the EDITED filter chip still exists');

  const row = doc.querySelector('[data-row-type="file"][data-row-id="src/x.js"]');
  assert.ok(row, 'the recorded edit of src/x.js is listed');
  const badge = row.querySelector('.status-badge');
  assert.ok(badge, 'the file row carries its status badge');
  assert.ok(badge.classList.contains('fs-edited'), 'the file row shows the edited badge');
  assert.ok(!badge.classList.contains('fs-failed'), 'the file row carries no failed badge');
  assert.ok(view.querySelector('.fs-failed') === null, 'no failed file badge is rendered in the Files view');
  assert.ok(view.querySelector('.note-failed') === null, 'no failed file note is rendered in the Files view');

  harness.click(editedChip);
  const filtered = doc.querySelectorAll('[data-row-type="file"]').map((el) => el.getAttribute('data-row-id'));
  assert.deepStrictEqual(filtered, ['src/app.js', 'src/x.js'], 'the EDITED filter lists the recorded edits');
  const inspector = doc.querySelector('[data-testid="file-inspector"]');
  assert.ok(inspector && inspector.querySelector('.note-new'), 'the file detail keeps the recorded-edit note');
  assert.ok(inspector.querySelector('.note-failed') === null, 'the file detail has no failed note');

  harness.keydown('3', { target: doc.body });
  const failedRow = doc.querySelectorAll('[data-row-type="event"]')
    .find((el) => el.textContent.includes('src/x.js'));
  assert.ok(failedRow, 'the failed attempt stays visible in Activity (D-004)');
  assert.match(failedRow.textContent, /FAILED/, 'the failed attempt is labelled FAILED in Activity');
});

/* ==========================================================================
   F-013 — corrupt run dispatch.json / result.json warn naming the file
   ========================================================================== */

test('F-013 a malformed run dispatch record warns naming that file while the run stays listed', () => {
  const root = buildProject();
  writeJson(root, '.maestro/session/active-runs.json', []);
  write(root, '.maestro/evidence/04/mondata/run/dispatch.json', '{"run_id": "run-0001", ');

  const snap = readSnapshot(root);
  const run = snap.runs.find((item) => item.dir === '.maestro/evidence/04/mondata/run');
  assert.ok(run, 'the run directory is still listed without a readable dispatch record');
  assert.strictEqual(run.runId, 'run', 'the run falls back to its directory name');
  assert.ok(
    snap.warnings.some((warning) => /run\/dispatch\.json/.test(warning)),
    `a warning names the malformed dispatch file (warnings: ${JSON.stringify(snap.warnings)})`,
  );
});

test('F-013 a malformed run result record warns naming that file while the valid dispatch keeps the run listed', () => {
  const root = buildProject();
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
  write(root, '.maestro/evidence/04/mondata/run/result.json', '{"status": "completed", "exitCode": 0');

  const snap = readSnapshot(root);
  const run = snap.runs.find((item) => item.dir === '.maestro/evidence/04/mondata/run');
  assert.ok(run, 'the run is still listed from its valid dispatch record');
  assert.strictEqual(run.runId, 'run-0001');
  assert.strictEqual(run.actor, 'cli:codex:run-0001');
  assert.strictEqual(run.engine, 'codex');
  assert.strictEqual(run.status, 'completed');
  assert.ok(
    snap.warnings.some((warning) => /run\/result\.json/.test(warning)),
    `a warning names the malformed result file (warnings: ${JSON.stringify(snap.warnings)})`,
  );
});

test('F-013 a run directory with neither dispatch nor result warns about neither file', () => {
  const root = buildProject();
  writeJson(root, '.maestro/session/active-runs.json', []);
  fs.mkdirSync(path.join(root, '.maestro', 'evidence', '04', 'mondata', 'run'), { recursive: true });

  const snap = readSnapshot(root);
  const run = snap.runs.find((item) => item.dir === '.maestro/evidence/04/mondata/run');
  assert.ok(run, 'the empty run directory is still listed');
  assert.ok(
    !snap.warnings.some((warning) => /dispatch\.json|result\.json/.test(warning)),
    `a missing dispatch or result record stays silent (warnings: ${JSON.stringify(snap.warnings)})`,
  );
});

/* ==========================================================================
   F-014 — plan.path is the project-relative .maestro/project/PLAN.md
   ========================================================================== */

test('F-014 the snapshot publishes the project-relative plan path when the plan exists and when it is missing', () => {
  const root = buildProject();
  const withPlan = readSnapshot(root);
  assert.strictEqual(
    withPlan.plan.path,
    '.maestro/project/PLAN.md',
    `an existing plan is published relative to the project (got ${JSON.stringify(withPlan.plan.path)})`,
  );
  assert.match(withPlan.plan.text, /PLAN-MARKER/, 'the plan text is still published');

  const missingRoot = buildProject();
  fs.rmSync(path.join(missingRoot, '.maestro', 'project', 'PLAN.md'));
  const missing = readSnapshot(missingRoot);
  assert.strictEqual(
    missing.plan.path,
    '.maestro/project/PLAN.md',
    `a missing plan still publishes the relative path (got ${JSON.stringify(missing.plan.path)})`,
  );
  assert.ok(
    missing.warnings.some((warning) => /PLAN\.md is missing/.test(warning)),
    `the missing plan is still warned (warnings: ${JSON.stringify(missing.warnings)})`,
  );
});
