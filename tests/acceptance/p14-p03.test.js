'use strict';

// PHASE-01 p01t2 — acceptance tests for findings F-003, F-004, F-005 and
// F-006 (PHASE-03):
//   F-003  a poll that only advances the running agent's elapsedMs/
//          generatedAt does not rewrite #viewport, header.topbar or the
//          footer; the elapsed text is updated in place and a focused
//          [data-action] button stays document.activeElement;
//   F-004  the inspector pane and the Help Runs table keep their scrollTop
//          across a re-render caused by a non-activity data change, while
//          the existing named scroll offsets stay preserved;
//   F-005  Overview ACTIVE ONLY leaves only the running agent row, the live
//          strip shows SHOWING 1 / 2 and CLEAR restores both rows;
//   F-006  Space on a focused [data-action] button is neither cancelled nor a
//          pause toggle; Space on the page body still toggles pause.
//
// Written before the fixes: F-003, F-004, F-005 and F-006 fail on the current
// tree. Every top-level test name starts with its finding id so a fix task can
// select its own tests with `node --test --test-name-pattern`.

const { test } = require('node:test');
const assert = require('node:assert');

const { baseSnapshot, cloneSnapshot, bootMonitor } = require('./p14-harness.js');

/* ==========================================================================
   F-003 — an elapsed-only poll keeps the view, header and footer in place
   ========================================================================== */

test('F-003 an elapsed-only poll of a running agent updates the elapsed text and focus in place without rewriting the view, header or footer', async () => {
  const snap = cloneSnapshot(baseSnapshot());
  snap.agents[0].status = 'running';
  snap.agents[0].active = true;
  const harness = await bootMonitor(snap);
  const doc = harness.document;

  const viewport = doc.getElementById('viewport');
  const header = doc.querySelector('header.topbar');
  const footer = doc.querySelector('footer.keyhints');
  assert.ok(viewport && header && footer, 'the monitor shell is mounted');

  const elapsed = doc.querySelector('[data-row-id="a1"] .elapsed');
  assert.ok(elapsed, 'the running agent row shows its elapsed cell');
  const elapsedBefore = String(elapsed.textContent).trim();
  assert.match(elapsedBefore, /^\d{2}:\d{2}$/, `the elapsed cell shows a duration (got ${JSON.stringify(elapsedBefore)})`);
  const clockBefore = doc.querySelector('[data-clock]').textContent;

  const refresh = doc.querySelector('[data-action="refresh"]');
  assert.ok(refresh, 'the header exposes a [data-action] button');
  refresh.focus();
  assert.strictEqual(doc.activeElement, refresh, 'the refresh button is focused before the poll');

  const viewportWrites = viewport._innerHTMLWrites;
  const headerWrites = header._innerHTMLWrites;
  const footerWrites = footer._innerHTMLWrites;

  // Second snapshot: only generatedAt and the running agent's elapsedMs moved.
  const next = cloneSnapshot(snap);
  next.generatedAt = '2026-12-01T10:00:11.000Z';
  next.agents[0].elapsedMs += 1000;
  harness.setSnapshot(next);
  harness.advance(1000);
  await harness.flush();

  assert.strictEqual(
    viewport._innerHTMLWrites,
    viewportWrites,
    '#viewport.innerHTML is not rewritten when only elapsedMs and generatedAt changed',
  );
  assert.strictEqual(
    header._innerHTMLWrites,
    headerWrites,
    'header.topbar innerHTML is not rewritten when only elapsedMs and generatedAt changed',
  );
  assert.strictEqual(
    footer._innerHTMLWrites,
    footerWrites,
    'the footer innerHTML is not rewritten when only elapsedMs and generatedAt changed',
  );

  const elapsedAfter = doc.querySelector('[data-row-id="a1"] .elapsed');
  assert.strictEqual(elapsedAfter, elapsed, 'the elapsed text is the same element, updated in place');
  const elapsedText = String(elapsedAfter.textContent).trim();
  assert.notStrictEqual(elapsedText, elapsedBefore, `the elapsed text advances (was ${elapsedBefore}, now ${elapsedText})`);
  assert.match(elapsedText, /^\d{2}:\d{2}$/, `the elapsed text stays a duration (got ${elapsedText})`);

  const clockAfter = doc.querySelector('[data-clock]').textContent;
  assert.notStrictEqual(clockAfter, clockBefore, 'the snapshot clock still advances in place');

  assert.strictEqual(
    doc.activeElement,
    doc.querySelector('[data-action="refresh"]'),
    'the focused [data-action] button is still document.activeElement after the poll',
  );
});

/* ==========================================================================
   F-004 — the inspector pane and the Help Runs table keep their scrollTop
   ========================================================================== */

test('F-004 the overview inspector scrollTop survives a re-render on a non-activity data change while the named scroll offsets stay preserved', async () => {
  const snap = cloneSnapshot(baseSnapshot());
  const harness = await bootMonitor(snap);
  const doc = harness.document;

  const inspector = doc.querySelector('[data-testid="worker-inspector"]');
  assert.ok(inspector, 'the overview renders its inspector pane');
  assert.ok(inspector.classList.contains('inspector-scroll'), 'the inspector is an .inspector-scroll pane');
  inspector.scrollTop = 120;

  const workers = doc.querySelector('[data-scroll="overview-workers"]');
  const feed = doc.querySelector('[data-scroll="overview-events"]');
  assert.ok(workers && feed, 'the named scroll containers are mounted');
  workers.scrollTop = 90;
  workers.scrollLeft = 75;
  feed.scrollTop = 60;

  const next = cloneSnapshot(snap);
  next.generatedAt = '2026-12-01T10:00:12.000Z';
  next.tasks[0].status = 'done';
  harness.setSnapshot(next);
  harness.advance(1000);
  await harness.flush();

  assert.match(
    doc.querySelector('.phase-seg[data-phase-id="01"] .seg-meta').textContent,
    /1\/1 done/,
    'the non-activity data change was rendered (the view re-rendered)',
  );

  const inspectorAfter = doc.querySelector('.inspector-scroll');
  assert.ok(inspectorAfter, 'the inspector is rendered after the poll');
  assert.strictEqual(inspectorAfter.scrollTop, 120, 'the inspector scrollTop is preserved across the data-change re-render');
  assert.strictEqual(
    doc.querySelector('[data-testid="worker-inspector"]').scrollTop,
    120,
    'the worker inspector scrollTop is preserved',
  );

  assert.strictEqual(doc.querySelector('[data-scroll="overview-workers"]').scrollTop, 90, 'the agents table scrollTop is still preserved');
  assert.strictEqual(doc.querySelector('[data-scroll="overview-workers"]').scrollLeft, 75, 'the agents table scrollLeft is still preserved');
  assert.strictEqual(doc.querySelector('[data-scroll="overview-events"]').scrollTop, 60, 'the feed scrollTop is still preserved');
});

test('F-004 the Help Runs table scrollTop survives a re-render on a non-activity data change', async () => {
  const snap = cloneSnapshot(baseSnapshot());
  snap.runs = [
    {
      runId: 'r1',
      actor: 'subagent:a1',
      engine: 'kimi',
      model: 'test-model',
      status: 'completed',
      ts: '2026-12-01T10:00:05.000Z',
      startedAt: '2026-12-01T10:00:00.000Z',
      endedAt: '2026-12-01T10:00:05.000Z',
      exit: 0,
      phase: '01',
      task: 't1',
      dir: '.maestro/evidence/01/t1/run',
      host: 'kimi',
      active: false,
      calls: [],
      latestCall: null,
      outOfScope: [],
    },
  ];
  const harness = await bootMonitor(snap);
  const doc = harness.document;

  harness.keydown('7', { target: doc.body });
  const runsTable = doc.querySelector('table[aria-label="Runs"]');
  assert.ok(runsTable, 'the Help view renders the Runs table');
  const runsWrap = runsTable.parentNode;
  assert.ok(runsWrap && runsWrap.classList.contains('table-wrap'), 'the Runs table sits in a .table-wrap');
  runsWrap.scrollTop = 80;

  const next = cloneSnapshot(snap);
  next.generatedAt = '2026-12-01T10:00:13.000Z';
  next.session.closed = true;
  harness.setSnapshot(next);
  harness.advance(1000);
  await harness.flush();

  const after = doc.querySelector('table[aria-label="Runs"]');
  assert.ok(after, 'the Runs table is rendered after the poll');
  assert.match(doc.getElementById('viewport').textContent, /closed/, 'the non-activity data change was rendered (the view re-rendered)');
  assert.strictEqual(after.parentNode.scrollTop, 80, 'the Help Runs table scrollTop is preserved across the re-render');
});

/* ==========================================================================
   F-005 — Overview ACTIVE ONLY filters the roster
   ========================================================================== */

function finishedAgent() {
  return {
    id: 'a2',
    actor: 'subagent:a2',
    type: 'agent',
    engine: 'kimi',
    status: 'finished',
    taskId: 't1',
    phase: '01',
    source: 'hook',
    model: 'test-model',
    host: 'kimi',
    startedAt: '2026-12-01T09:00:00.000Z',
    endedAt: '2026-12-01T09:30:00.000Z',
    elapsedMs: 1800000,
    active: false,
    lastActionAt: '2026-12-01T09:30:00.000Z',
    lastStage: 'finished task t1',
    lastTool: { tool: 'Bash', path: 'bin/maestro.js' },
    run: null,
    exit: 0,
  };
}

function rowIds(doc) {
  return doc.querySelectorAll('.worker-row').map((row) => row.getAttribute('data-row-id')).sort();
}

function liveStripTexts(doc) {
  return doc.querySelectorAll('.live-strip').map((el) => el.textContent.replace(/\s+/g, ' ').trim());
}

test('F-005 the Overview ACTIVE ONLY toggle leaves only the running agent row, SHOWING 1 / 2, and CLEAR restores both', async () => {
  const snap = cloneSnapshot(baseSnapshot());
  snap.agents.push(finishedAgent());
  const harness = await bootMonitor(snap);
  const doc = harness.document;

  assert.deepStrictEqual(rowIds(doc), ['a1', 'a2'], 'the Overview lists both agents before the toggle');
  assert.ok(
    liveStripTexts(doc).some((text) => /SHOWING 2 \/ 2/.test(text)),
    `the live strip shows SHOWING 2 / 2 (got ${JSON.stringify(liveStripTexts(doc))})`,
  );

  const toggle = doc.querySelector('[data-action="toggle-active-only"]');
  assert.ok(toggle, 'the Overview renders the ACTIVE ONLY toggle');
  harness.click(toggle);

  assert.deepStrictEqual(rowIds(doc), ['a1'], 'ACTIVE ONLY leaves only the running agent row in the Overview');
  assert.ok(
    liveStripTexts(doc).some((text) => /SHOWING 1 \/ 2/.test(text)),
    `the live strip shows SHOWING 1 / 2 (got ${JSON.stringify(liveStripTexts(doc))})`,
  );
  assert.strictEqual(
    doc.querySelector('[data-action="toggle-active-only"]').getAttribute('aria-pressed'),
    'true',
    'the toggle shows its pressed state',
  );

  const clear = doc.querySelector('[data-action="clear"]');
  assert.ok(clear && !clear.hasAttribute('disabled'), 'CLEAR is enabled while the Overview filter is on');
  harness.click(clear);

  assert.deepStrictEqual(rowIds(doc), ['a1', 'a2'], 'CLEAR restores both agent rows');
  assert.strictEqual(
    doc.querySelector('[data-action="toggle-active-only"]').getAttribute('aria-pressed'),
    'false',
    'the toggle is off again after CLEAR',
  );
  assert.ok(
    liveStripTexts(doc).some((text) => /SHOWING 2 \/ 2/.test(text)),
    `the live strip shows SHOWING 2 / 2 again (got ${JSON.stringify(liveStripTexts(doc))})`,
  );
});

/* ==========================================================================
   F-006 — Space is not a global shortcut on a focused control
   ========================================================================== */

test('F-006 Space on a focused refresh button is not cancelled and does not toggle pause, while Space on the page body still toggles pause', async () => {
  const harness = await bootMonitor(baseSnapshot());
  const doc = harness.document;

  const refresh = doc.querySelector('[data-action="refresh"]');
  assert.ok(refresh, 'the header exposes a [data-action="refresh"] button');
  refresh.focus();
  assert.strictEqual(doc.activeElement, refresh, 'the refresh button is focused');

  const down = harness.keydown(' ', { target: refresh, code: 'Space' });
  assert.strictEqual(down.defaultPrevented, false, 'Space keydown on the focused button is not cancelled');
  const up = harness.keyup(' ', { target: refresh, code: 'Space' });
  assert.strictEqual(up.defaultPrevented, false, 'Space keyup on the focused button is not cancelled');

  const pauseAfter = doc.querySelector('[data-testid="pause-btn"]');
  assert.strictEqual(pauseAfter.getAttribute('aria-pressed'), 'false', 'Space on the focused button did not toggle pause');
  assert.match(pauseAfter.textContent, /PAUSE POLL/, 'the pause button still offers PAUSE POLL');
  assert.match(doc.querySelector('[data-testid="feed-status"]').textContent, /FEED LIVE/, 'the feed is still LIVE');

  // The fake DOM has no native Space activation: a browser clicks a focused
  // button on keyup when the key was not cancelled, so model that activation.
  harness.click(refresh);
  await harness.flush();
  assert.match(doc.getElementById('toast').textContent, /SNAPSHOT REFRESHED/, 'the focused refresh button action ran');
  assert.strictEqual(
    doc.querySelector('[data-testid="pause-btn"]').getAttribute('aria-pressed'),
    'false',
    'the refresh did not toggle pause',
  );

  const body = harness.keydown(' ', { target: doc.body, code: 'Space' });
  assert.strictEqual(body.defaultPrevented, true, 'Space on the page body is still the global pause shortcut');
  const paused = doc.querySelector('[data-testid="pause-btn"]');
  assert.strictEqual(paused.getAttribute('aria-pressed'), 'true', 'Space on the page body toggles pause');
  assert.match(paused.textContent, /RESUME POLL/, 'the pause button now offers RESUME POLL');
  assert.match(doc.querySelector('[data-testid="feed-status"]').textContent, /FEED PAUSED/, 'the feed shows PAUSED');
});
