'use strict';

// PHASE-01 p01t3 — acceptance tests for findings F-015, F-016 and F-018
// (PHASE-06):
//   F-015  a search that matches no agent shows the inspector empty state,
//          opens no record on Enter and restores the selection when cleared;
//   F-016  a fresh git init + maestro init + greenfield setup reports
//          git_share.shared true on the default exclude layout, while a bare
//          .maestro/ rule with no exceptions still reports false;
//   F-018  focus survives a re-render for a set-filter chip and for the pause
//          button across a data-change poll, and the re-rendered pause button
//          is focused after the click toggles pause.
//
// Written before the fixes: F-015, the F-016 default-layout test and both
// F-018 tests fail on the current tree; the F-016 bare-rule test pins the
// existing refusal. Every top-level test name starts with its finding id so a
// fix task can select its own tests with `node --test --test-name-pattern`.
//
// The CLI tests run only in temp dirs (os.tmpdir) through tests/helpers.js
// (mkProject/withHome/runCli, owner env without session markers); they never
// touch this repository.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');
const { baseSnapshot, cloneSnapshot, bootMonitor } = require('./p14-harness.js');

/* ==========================================================================
   CLI FIXTURE HELPERS (F-016)
   ========================================================================== */

function ok(root, env, args) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(res.status, 0, `maestro ${args.join(' ')}: ${res.stdout}${res.stderr}`);
  return res;
}

function discover(root, env) {
  const res = ok(root, env, ['setup', 'discover', '--json']);
  return JSON.parse(res.stdout);
}

// The fake DOM nodes are deep circular graphs: a failed assert.strictEqual on
// two elements makes node:assert inspect them at depth 1000 and hang. Compare
// identities with assert.ok and print only a short descriptor on failure.
function describeElement(el) {
  if (!el || !el.tagName) return String(el);
  const parts = [];
  const id = el.getAttribute('id');
  const action = el.getAttribute('data-action');
  const filterKey = el.getAttribute('data-filter-key');
  const filterValue = el.getAttribute('data-filter-value');
  if (id) parts.push(`#${id}`);
  if (action) parts.push(`data-action=${action}`);
  if (filterKey) parts.push(`data-filter-key=${filterKey}`);
  if (filterValue) parts.push(`data-filter-value=${filterValue}`);
  return `<${String(el.tagName).toLowerCase()}${parts.length ? ` ${parts.join(' ')}` : ''}>`;
}

function assertActive(doc, expected, message) {
  assert.ok(
    doc.activeElement === expected,
    `${message} (activeElement: ${describeElement(doc.activeElement)}, expected: ${describeElement(expected)})`,
  );
}

/* ==========================================================================
   F-015 — no roster agent is shown when the filter matches nothing
   ========================================================================== */

test('F-015 a search that matches no agent shows the inspector empty state, opens no record on Enter and restores the selection when cleared', async () => {
  const snap = cloneSnapshot(baseSnapshot());
  const harness = await bootMonitor(snap);
  const doc = harness.document;
  const overlay = doc.getElementById('overlay-root');

  const row = doc.querySelector('[data-row-id="a1"]');
  assert.ok(row, 'the Overview lists agent a1');
  harness.click(row);

  const inspector = doc.querySelector('[data-testid="worker-inspector"]');
  assert.ok(inspector, 'the Overview renders the agent inspector');
  assert.ok(/subagent:a1/.test(inspector.textContent), 'the inspector shows the selected agent before the search');

  const input = doc.querySelector('[data-search="workers"]');
  assert.ok(input, 'the Overview exposes the agent search input');
  input.value = 'zzz-no-match';
  harness.input(input);

  assert.ok(doc.querySelector('[data-row-type="agent"]') === null, 'no agent row matches the search');
  assert.match(
    doc.getElementById('viewport').textContent,
    /NO AGENTS MATCH THE CURRENT SEARCH OR FILTER/,
    'the agent table shows its empty message',
  );

  const empty = doc.querySelector('[data-testid="worker-inspector"]');
  assert.ok(empty, 'the agent inspector is still rendered');
  assert.ok(
    /NO AGENT SELECTED|OUTSIDE (?:THE )?CURRENT FILTER|OUTSIDE FILTER/i.test(empty.textContent),
    `the inspector shows its empty state instead of a roster agent (got ${JSON.stringify(empty.textContent)})`,
  );
  assert.strictEqual(
    empty.querySelector('[data-open-type="agent"]'),
    null,
    'the inspector offers no OPEN RECORD button for a hidden agent',
  );

  assert.strictEqual(overlay.innerHTML, '', 'no record modal is open while the search matches nothing');
  harness.keydown('Enter', { target: doc.body });
  assert.strictEqual(overlay.innerHTML, '', 'Enter opens no record modal when the search matches no agent');
  assert.ok(doc.querySelector('[data-testid="record-modal"]') === null, 'no record modal is rendered');

  const again = doc.querySelector('[data-search="workers"]');
  assert.ok(again, 'the search input is rendered');
  again.value = '';
  harness.input(again);

  assert.ok(doc.querySelector('[data-row-id="a1"]'), 'agent a1 is listed again once the search is cleared');
  const restored = doc.querySelector('[data-testid="worker-inspector"]');
  assert.ok(restored, 'the agent inspector is rendered after clearing the search');
  const openBtn = restored.querySelector('[data-open-type="agent"]');
  assert.ok(openBtn, 'the inspector shows the selected agent again');
  assert.strictEqual(openBtn.getAttribute('data-open-id'), 'a1', 'the selection is restored to agent a1');
});

/* ==========================================================================
   F-016 — the git share report matches the default init exclude layout
   ========================================================================== */

test('F-016 a fresh git init, maestro init and greenfield setup report git_share.shared true on the default exclude layout', () => {
  withHome((home, env) => {
    const root = mkProject();
    ok(root, env, ['init']);
    ok(root, env, ['setup', 'init', '--mode', 'greenfield']);

    const check = spawnSync('git', ['check-ignore', '-q', '.maestro/setup/manifest.json'], { cwd: root, encoding: 'utf8' });
    assert.strictEqual(
      check.status,
      1,
      `.maestro/setup/manifest.json is not ignored by the default init exclude layout (git check-ignore exited ${check.status})`,
    );

    const data = discover(root, env);
    assert.ok(data.git_share && typeof data.git_share === 'object', 'setup discover reports git_share');
    assert.strictEqual(
      data.git_share.shared,
      true,
      `the default init layout leaves .maestro/setup/ shareable in Git (git_share: ${JSON.stringify(data.git_share)})`,
    );
  });
});

test('F-016 a bare .maestro/ exclude rule with no exceptions reports shared false with the bare-ignore reason', () => {
  withHome((home, env) => {
    const root = mkProject();
    ok(root, env, ['init']);
    ok(root, env, ['setup', 'init', '--mode', 'greenfield']);

    fs.writeFileSync(path.join(root, '.git', 'info', 'exclude'), '.maestro/\n');

    const data = discover(root, env);
    assert.ok(data.git_share && typeof data.git_share === 'object', 'setup discover reports git_share');
    assert.strictEqual(
      data.git_share.shared,
      false,
      `a bare .maestro/ rule ignores .maestro/setup/ (git_share: ${JSON.stringify(data.git_share)})`,
    );
    assert.match(
      String(data.git_share.reason),
      /bare|exception/i,
      `the reason names the bare rule or the missing exceptions (got ${data.git_share.reason})`,
    );
    assert.ok(
      Array.isArray(data.git_share.exceptions) && data.git_share.exceptions.includes('!.maestro/setup/'),
      'the report keeps the setup exceptions list',
    );
  });
});

/* ==========================================================================
   F-018 — focus survives a re-render for buttons and chips
   ========================================================================== */

test('F-018 a focused set-filter chip is document.activeElement again after the click re-renders the view', async () => {
  const snap = cloneSnapshot(baseSnapshot());
  const harness = await bootMonitor(snap);
  const doc = harness.document;

  const filesTab = doc.querySelector('[data-tab="files"]');
  assert.ok(filesTab, 'the tabs offer the Files view');
  harness.click(filesTab);

  const chipSelector = '[data-action="set-filter"][data-filter-key="files"][data-filter-value="edited"]';
  const chip = doc.querySelector(chipSelector);
  assert.ok(chip, 'the Files view renders the EDITED filter chip');
  chip.focus();
  assertActive(doc, chip, 'the filter chip is focused before the click');

  harness.click(chip);

  const chipAfter = doc.querySelector(chipSelector);
  assert.ok(chipAfter, 'the EDITED chip is rendered after the click');
  assert.strictEqual(chipAfter.getAttribute('aria-pressed'), 'true', 'the clicked chip is the active filter');
  assertActive(
    doc,
    chipAfter,
    'the freshly rendered EDITED chip is document.activeElement after the re-render',
  );
});

test('F-018 a focused toggle-pause button survives a data-change poll and the re-rendered pause button is focused after the click', async () => {
  const snap = cloneSnapshot(baseSnapshot());
  const harness = await bootMonitor(snap);
  const doc = harness.document;

  const pause = doc.querySelector('[data-action="toggle-pause"]');
  assert.ok(pause, 'the header renders the pause button');
  pause.focus();
  assertActive(doc, pause, 'the pause button is focused before the poll');

  const next = cloneSnapshot(snap);
  next.generatedAt = '2026-12-01T10:00:11.000Z';
  next.tasks[0].status = 'done';
  harness.setSnapshot(next);
  harness.advance(1000);
  await harness.flush();

  assert.match(
    doc.querySelector('.phase-seg[data-phase-id="01"] .seg-meta').textContent,
    /1\/1 done/,
    'the data change rendered a new view',
  );

  const pauseAfterPoll = doc.querySelector('[data-action="toggle-pause"]');
  assert.ok(pauseAfterPoll, 'the header still renders a pause button after the poll');
  assertActive(
    doc,
    pauseAfterPoll,
    'the pause button is document.activeElement after the data-change poll',
  );

  harness.click(pauseAfterPoll);
  const paused = doc.querySelector('[data-action="toggle-pause"]');
  assert.ok(paused, 'the header renders a pause button after the click');
  assert.strictEqual(paused.getAttribute('aria-pressed'), 'true', 'the click toggled pause');
  assertActive(
    doc,
    paused,
    'the freshly rendered pause button is document.activeElement after the click',
  );
});
