'use strict';

// PHASE-01 acceptance tests (test-first) for MAESTRO Effort documentation and
// doctrine consistency (SC-03; implemented in PHASE-04).
//
// Contract under test (.maestro/project/GOAL.md, .maestro/project/PLAN.md):
//   - SKILL.md stays concise (< 420 lines), lists `project/effort.json` in
//     "Files the CLI owns", lists `maestro effort` in "Only the owner runs
//     these", and describes all four levels (`low`, `medium`, `high`, `max`).
//   - templates/PHASE.md documents optional `Review group`.
//   - references/{cli,review-gate,phases,state-machine,prevention-layers,hooks}.md
//     document `maestro effort`, `review phase`, `review group`, `phase rework`,
//     `EFFORT_CHANGED`, and `project/effort.json`.
//   - README.md and README.ar.md document MAESTRO Effort.
//
// Uses only built-in node:* modules.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..', '..');

const readRepo = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

function paragraphs(text) {
  return text.split(/\r?\n[ \t]*\r?\n+/).map((p) => p.trim()).filter(Boolean);
}

function paragraphWith(rel, needle) {
  const found = paragraphs(readRepo(rel)).find((p) => p.includes(needle));
  assert.ok(found, `${rel} must contain a paragraph with ${JSON.stringify(needle)}`);
  return found;
}

function assertContainsAll(rel, needles) {
  const text = readRepo(rel);
  for (const needle of needles) {
    assert.ok(text.includes(needle), `${rel} must document ${JSON.stringify(needle)}`);
  }
}

// ---------------------------------------------------------------------------
// 1. SKILL.md
// ---------------------------------------------------------------------------

test('p27: SKILL.md stays under 420 lines', () => {
  const lines = readRepo('SKILL.md').trimEnd().split(/\r?\n/);
  assert.ok(lines.length < 420, `SKILL.md must be < 420 lines (got ${lines.length})`);
});

test('p27: SKILL.md lists project/effort.json in Files the CLI owns and maestro effort in Only the owner runs these', () => {
  const cliOwned = paragraphWith('SKILL.md', 'Files the CLI owns');
  assert.ok(
    cliOwned.includes('project/effort.json'),
    `SKILL.md "Files the CLI owns" must list project/effort.json:\n${cliOwned}`,
  );

  const ownerOnly = paragraphWith('SKILL.md', 'Only the owner runs these');
  assert.ok(
    ownerOnly.includes('maestro effort'),
    `SKILL.md "Only the owner runs these" must list maestro effort:\n${ownerOnly}`,
  );
});

test('p27: SKILL.md describes all four MAESTRO Effort levels (low, medium, high, max)', () => {
  const skill = readRepo('SKILL.md');
  assert.ok(/effort/i.test(skill), 'SKILL.md must describe MAESTRO Effort');
  for (const level of ['low', 'medium', 'high', 'max']) {
    assert.ok(
      new RegExp(`\\b${level}\\b`).test(skill),
      `SKILL.md must describe effort level "${level}"`,
    );
  }
});

// ---------------------------------------------------------------------------
// 2. templates/PHASE.md
// ---------------------------------------------------------------------------

test('p27: templates/PHASE.md documents optional Review group', () => {
  const text = readRepo('templates/PHASE.md');
  assert.ok(
    /Review group/i.test(text),
    'templates/PHASE.md must document the optional Review group section',
  );
  assert.ok(
    /optional/i.test(text),
    'templates/PHASE.md must note that Review group is optional',
  );
});

// ---------------------------------------------------------------------------
// 3. references/*.md
// ---------------------------------------------------------------------------

test('p27: references/cli.md documents maestro effort, --group, review phase, review group, phase rework, EFFORT_CHANGED, and project/effort.json', () => {
  assertContainsAll('references/cli.md', [
    'maestro effort',
    '--group',
    'review phase',
    'review group',
    'phase rework',
    'EFFORT_CHANGED',
    'project/effort.json',
  ]);
});

test('p27: references/review-gate.md documents effort-scaled review gates, review phase, review group, and phase rework', () => {
  assertContainsAll('references/review-gate.md', [
    'maestro effort',
    'review phase',
    'review group',
    'phase rework',
    'project/effort.json',
  ]);
});

test('p27: references/phases.md documents Review group, --group, review phase, review group, phase rework, and effort-aware closing', () => {
  assertContainsAll('references/phases.md', [
    'Review group',
    '--group',
    'review phase',
    'review group',
    'phase rework',
    'maestro effort',
    'project/effort.json',
  ]);
});

test('p27: references/state-machine.md documents EFFORT_CHANGED, project/effort.json, under_review, review phase/group, and phase rework', () => {
  assertContainsAll('references/state-machine.md', [
    'maestro effort',
    'review phase',
    'review group',
    'phase rework',
    'EFFORT_CHANGED',
    'project/effort.json',
    'under_review',
  ]);
});

test('p27: references/prevention-layers.md documents project/effort.json, EFFORT_CHANGED, and owner-terminal maestro effort', () => {
  assertContainsAll('references/prevention-layers.md', [
    'maestro effort',
    'EFFORT_CHANGED',
    'project/effort.json',
  ]);
});

test('p27: references/hooks.md documents effort reporting, EFFORT_CHANGED, and project/effort.json', () => {
  assertContainsAll('references/hooks.md', [
    'maestro effort',
    'EFFORT_CHANGED',
    'project/effort.json',
  ]);
});

// ---------------------------------------------------------------------------
// 4. README.md and README.ar.md
// ---------------------------------------------------------------------------

test('p27: README.md and README.ar.md document MAESTRO Effort', () => {
  for (const rel of ['README.md', 'README.ar.md']) {
    const text = readRepo(rel);
    assert.ok(/MAESTRO Effort/i.test(text), `${rel} must document MAESTRO Effort`);
    for (const level of ['low', 'medium', 'high', 'max']) {
      assert.ok(new RegExp(`\\b${level}\\b`).test(text), `${rel} must mention effort level "${level}"`);
    }
    assert.ok(text.includes('maestro effort'), `${rel} must mention "maestro effort"`);
  }
});
