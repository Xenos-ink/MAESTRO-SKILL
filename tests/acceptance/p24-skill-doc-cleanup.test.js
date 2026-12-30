'use strict';

// PHASE-06 acceptance tests (written test-first before implementation).
//
// Contracts under test (.maestro/project/phases/PHASE-06.md):
//   1. SKILL.md is streamlined (< 420 lines).
//   2. SKILL.md does not instruct agents to use `/maestro -d` chat grants or
//      mention GRANT_SESSION_UNVERIFIED / session/attestations/ (or removed
//      chat-grant artifacts such as session/grants.json / DELEGATION_GRANTED).
//   3. SKILL.md includes the optional advisory hint for owner-terminal
//      `maestro guard pause` / `maestro guard resume` on small standalone
//      tweaks.
//   4. SKILL.md lists `project/guard-pause.json` under `Files the CLI owns`
//      and `maestro guard pause` / `maestro guard resume` under
//      `Only the owner runs these`.
//   5. references/cli.md, references/hooks.md, references/review-gate.md,
//      references/contract.md, and references/prevention-layers.md document
//      the new commands and terminal-only delegation without stale chat-grant
//      claims.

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

const STALE_CHAT_GRANT_PATTERNS = [
  ['GRANT_SESSION_UNVERIFIED', /GRANT_SESSION_UNVERIFIED/],
  ['GRANT_OTHER_SESSION', /GRANT_OTHER_SESSION/],
  ['session/attestations/', /session\/attestations\//],
  ['session/grants.json', /session\/grants\.json/],
  ['DELEGATION_GRANTED', /DELEGATION_GRANTED/],
  ['owner-chat', /owner-chat/],
];

function assertNoStaleChatGrantClaims(rel) {
  const text = readRepo(rel);
  for (const [label, re] of STALE_CHAT_GRANT_PATTERNS) {
    assert.ok(!re.test(text), `${rel} must not contain stale chat-grant reference ${label}`);
  }
}

// ---------------------------------------------------------------------------
// 1. SKILL.md streamlining and removed chat-grant prose
// ---------------------------------------------------------------------------

test('p24: SKILL.md is streamlined under 420 lines', () => {
  const text = readRepo('SKILL.md');
  const lines = text.trimEnd().split(/\r?\n/);
  assert.ok(lines.length < 420, `SKILL.md must be < 420 lines (got ${lines.length})`);
});

test('p24: SKILL.md does not instruct /maestro -d chat grants or mention removed attestation/grant paths', () => {
  assertNoStaleChatGrantClaims('SKILL.md');
  const lines = readRepo('SKILL.md').split(/\r?\n/);
  const offending = lines.filter((line) => {
    if (!/\/maestro\s+(?:-[a-z]\s+)*-d\b/.test(line)) return false;
    return !/\b(removed|no longer|never|retired|disabled|deprecated|terminal[- ]only)\b/i.test(line);
  });
  assert.deepStrictEqual(
    offending,
    [],
    `SKILL.md must not instruct agents to use /maestro -d chat grants:\n${offending.join('\n')}`,
  );
  assert.ok(
    !/by invoking\s+`?\/maestro\s+-d`?\s+in the chat/i.test(readRepo('SKILL.md')),
    'SKILL.md must not instruct invoking /maestro -d in chat',
  );
});

// ---------------------------------------------------------------------------
// 2. SKILL.md optional guard pause hint and ownership lists
// ---------------------------------------------------------------------------

test('p24: SKILL.md includes optional advisory hint for owner-terminal guard pause/resume on small standalone tweaks', () => {
  const skill = readRepo('SKILL.md');
  assert.ok(skill.includes('maestro guard pause'), 'SKILL.md must mention maestro guard pause');
  assert.ok(skill.includes('maestro guard resume'), 'SKILL.md must mention maestro guard resume');

  const paras = paragraphs(skill);
  const hint = paras.find(
    (p) =>
      /guard pause/i.test(p) &&
      /guard resume/i.test(p) &&
      /\b(small|trivial|standalone|one-off|tiny)\b/i.test(p) &&
      /\b(optional|advisory|may|can)\b/i.test(p),
  );
  assert.ok(
    hint,
    'SKILL.md must include an optional/advisory hint about owner-terminal maestro guard pause / resume for small standalone tweaks',
  );
});

test('p24: SKILL.md lists project/guard-pause.json under Files the CLI owns and guard pause|resume under Only the owner runs these', () => {
  const cliOwned = paragraphWith('SKILL.md', 'Files the CLI owns');
  assert.ok(
    cliOwned.includes('project/guard-pause.json'),
    `SKILL.md "Files the CLI owns" must list project/guard-pause.json:\n${cliOwned}`,
  );
  assert.ok(
    !cliOwned.includes('session/grants.json') && !cliOwned.includes('session/attestations/'),
    `SKILL.md "Files the CLI owns" must not list removed grant/attestation paths:\n${cliOwned}`,
  );

  const ownerOnly = paragraphWith('SKILL.md', 'Only the owner runs these');
  assert.ok(
    /maestro guard pause\|resume/.test(ownerOnly) ||
      (ownerOnly.includes('maestro guard pause') && ownerOnly.includes('maestro guard resume')),
    `SKILL.md "Only the owner runs these" must list maestro guard pause|resume:\n${ownerOnly}`,
  );
});

// ---------------------------------------------------------------------------
// 3. References synchronized with new commands and terminal-only delegation
// ---------------------------------------------------------------------------

test('p24: references/cli.md documents new commands and terminal-only delegation without stale chat-grant claims', () => {
  assertNoStaleChatGrantClaims('references/cli.md');
  const text = readRepo('references/cli.md');
  for (const needle of [
    'guard pause',
    'guard resume',
    'guard status',
    'run cleanup',
    'review gate',
    '--retry-note',
    '--resume',
    'verification_shell',
    'GUARD_PAUSED',
  ]) {
    assert.ok(text.includes(needle), `references/cli.md must document ${JSON.stringify(needle)}`);
  }
  assert.ok(
    /delegation\.json/.test(text) && /terminal/i.test(text),
    'references/cli.md must document terminal-only delegation via delegation.json',
  );
});

test('p24: references/hooks.md documents guard pause/debounce and terminal-only delegation without stale chat-grant claims', () => {
  assertNoStaleChatGrantClaims('references/hooks.md');
  const text = readRepo('references/hooks.md');
  assert.ok(/guard[- ]pause/i.test(text), 'references/hooks.md must document guard pause / guard-pause.json');
  assert.ok(/debounc/i.test(text), 'references/hooks.md must document prompt-hook debouncing');
  assert.ok(/terminal/i.test(text), 'references/hooks.md must document terminal-only delegation');
});

test('p24: references/review-gate.md documents review gate, per-task baseline_tree diff, full verify.log, and pwsh shell', () => {
  const text = readRepo('references/review-gate.md');
  for (const needle of ['review gate', 'baseline_tree', '--against-head', 'verification_shell']) {
    assert.ok(text.includes(needle), `references/review-gate.md must document ${JSON.stringify(needle)}`);
  }
  assert.ok(/stdout/i.test(text) && /stderr/i.test(text), 'references/review-gate.md must document full stdout/stderr in verify.log');
});

test('p24: references/contract.md documents optional verification_shell', () => {
  const text = readRepo('references/contract.md');
  assert.ok(text.includes('verification_shell'), 'references/contract.md must document verification_shell');
  assert.ok(text.includes('pwsh'), 'references/contract.md must document the "pwsh" option');
});

test('p24: references/prevention-layers.md documents terminal-only delegation and guard pause without stale chat-grant claims', () => {
  assertNoStaleChatGrantClaims('references/prevention-layers.md');
  const text = readRepo('references/prevention-layers.md');
  assert.ok(/guard[- ]pause/i.test(text), 'references/prevention-layers.md must document guard pause / guard-pause.json');
  assert.ok(/terminal/i.test(text), 'references/prevention-layers.md must document terminal-only delegation');
});
