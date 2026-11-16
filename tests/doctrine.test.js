'use strict';

// P11 acceptance tests — doctrine consistency (test-first: the doctrine does
// not exist yet, so every test in this file fails now, and each must fail for
// the missing doctrine, never vacuously).
//
// Fixed contract under test — the P11 implementer must meet exactly this:
//
//   Files       SKILL.md; references/{lifecycle,state-machine,delegation-tiers,
//               contract,memory,hooks,prevention-layers,karpathy,review-gate,
//               cli}.md (the master mission §6.1 owned set); README.md;
//               README.ar.md.
//   Frontmatter SKILL.md opens with a `---` fenced YAML block closed by a
//               second `---` line, setting `name: maestro` and a single-line
//               `description:` that is non-empty, at most 1024 characters,
//               and says when to use the skill (contains "use" and the word
//               "when").
//   Commands    Every `maestro <word>` written inside inline backticks or a
//               fenced code block in SKILL.md or any references/*.md must be
//               a command registered by lib/cli/registry.js createRegistry
//               over lib/commands. Flags (-d, -h, --help) and the word help
//               are not commands (flag tokens never match the bare-word
//               pattern); placeholders like <command> or [-d] never match
//               either. `node bin/maestro.js ...` and prose mentions outside
//               code formatting are ignored, by design.
//   Hooks table references/hooks.md contains a markdown table whose header
//               row starts with a cell matching /host/i and has exactly one
//               cell starting with "event" (e.g. "Events wired"). The first
//               column holds the host ids (claude-code, codex, kimi-code,
//               zcode, opencode); the events column lists, per host, exactly
//               the events hooks/install.js expectedEvents(host) wires —
//               native CamelCase (PreToolUse) or normalized snake_case
//               (pre_tool_use) spellings both count. An events cell must
//               name events and nothing else: any scanned token counts as
//               wired, so limit notes such as "no PreCompact" belong in
//               another column or in prose. zcode must show no PreCompact.
//               This file compares against the exported expectedEvents()
//               lists instead of spawning `maestro hooks install --host <id>
//               --dry-run` — the same source of truth, deterministic, and
//               explicitly allowed by the phase contract.
//   README      Every success-criteria row of the approved GOAL.md
//               (.orvex/mission/artifacts/GOAL.md, or .orvex/mission/GOAL.md
//               in the main tree — same approved table) appears in a README.md
//               section (heading or body) that also names at least one test
//               file that exists under tests/ (written <name>.test.js or
//               tests/<name>.test.js). A single mapping table covering all
//               rows satisfies this.
//   Limits      references/prevention-layers.md lists each honest limit of
//               master mission §6.9, checked per blank-line-separated
//               paragraph: the shell scan is a heuristic; MCP write verbs
//               outside the guard regex get through; hosts without
//               PreToolUse; OpenCode is experimental; a deleted or renamed
//               hook config; shell edits of .maestro markdown; the approval
//               gate cannot prove a human approved; hosts that do not mark
//               subagents fall back to guarding everyone.
//   Roles       SKILL.md states the governing rule (the main agent never
//               writes or edits product code, even for small tasks;
//               operational files under .maestro/ are allowed) and carries
//               markdown headings for Human Owner, Control Plane, Execution
//               Plane and Evidence & Artifacts — together the "five
//               responsibilities" of the phase contract (the governing rule
//               plus the four planes).
//   Lifecycle   The lib/core/state.js TRANSITIONS states, in table order,
//               appear as a word-bounded subsequence in SKILL.md or in
//               references/lifecycle.md, and suspended is documented in one
//               of the two.
//   Tiers       references/delegation-tiers.md names the light, specialized
//               and heavy tiers; some paragraph says that choosing a native
//               subagent or a CLI implementer (-d) is a separate/distinct/
//               orthogonal layer from the tier choice; every engine of
//               lib/delegation/capabilities.js MATRIX is named, and no engine
//               name vendored under delegates/skills/*-delegate outside the
//               MATRIX appears.
//   Links       Every references/<name>.md path mentioned in SKILL.md exists,
//               every file in references/ is mentioned there, and the owned
//               §6.1 reference set is present.
//   Arabic      README.ar.md exists and more than half of its letters are
//               Arabic script.
//
// This file drives no CLI: doctrine checks are static reads plus read-only
// requires of the landed modules the phase contract names (registry,
// state.TRANSITIONS, capabilities.MATRIX, install.expectedEvents). No temp
// dirs, no MAESTRO_HOME, nothing written. All module requires are inside the
// tests so a missing module fails its own test alone.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const repoPath = (...parts) => path.join(repoRoot, ...parts);

function readRepoFile(rel) {
  try {
    return fs.readFileSync(repoPath(rel), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error(`doctrine file missing: ${rel} (the P11 doctrine has not been written yet)`);
    }
    throw err;
  }
}

// GOAL.md sits in .orvex/mission/artifacts/ in worktrees and directly under
// .orvex/mission/ in the main tree; both carry the same approved table.
function readGoal() {
  for (const rel of ['.orvex/mission/artifacts/GOAL.md', '.orvex/mission/GOAL.md']) {
    try {
      return fs.readFileSync(repoPath(rel), 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  throw new Error('the approved goal was not found (.orvex/mission/artifacts/GOAL.md or .orvex/mission/GOAL.md)');
}

function referenceFiles() {
  let entries;
  try {
    entries = fs.readdirSync(repoPath('references'), { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error('doctrine directory missing: references/ (the P11 doctrine has not been written yet)');
    }
    throw err;
  }
  return entries.filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name);
}

// Blank-line-separated paragraphs: the unit for "the doc must say X" checks,
// so writers keep freedom of phrasing inside one block.
function paragraphs(text) {
  return text.split(/\n[ \t]*\n+/).map((p) => p.trim()).filter((p) => p !== '');
}

// Inline backtick spans plus fenced code blocks: the only places where a
// `maestro <command>` mention counts.
function codeSegments(text) {
  const segments = [];
  const rest = text.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code) => {
    segments.push(code);
    return '\n';
  });
  for (const m of rest.matchAll(/`([^`\n]+)`/g)) segments.push(m[1]);
  return segments;
}

function commandWords(texts) {
  const words = new Set();
  for (const segment of codeSegments(texts.join('\n'))) {
    for (const m of segment.matchAll(/\bmaestro\s+([A-Za-z][A-Za-z0-9-]*)/g)) {
      const word = m[1];
      if (word === 'help') continue; // help/--help are not commands; flag tokens never match the word pattern
      words.add(word);
    }
  }
  return [...words];
}

// Markdown tables: consecutive |-led lines, split into trimmed cells.
function markdownTables(text) {
  const rowGroups = [];
  let current = [];
  for (const line of text.split('\n')) {
    if (/^\s*\|/.test(line)) current.push(line);
    else if (current.length > 0) { rowGroups.push(current); current = []; }
  }
  if (current.length > 0) rowGroups.push(current);
  return rowGroups.map((rows) =>
    rows.map((row) =>
      row.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim()),
    ),
  );
}

const isSeparatorRow = (cells) => cells.every((c) => /^:?-+:?$/.test(c));

// Native CamelCase and normalized snake_case spellings, both mapped to the
// normalized names install.js uses. Longest names first where one embeds
// another (PostToolUseFailure before PostToolUse).
const EVENT_TOKENS = [
  ['PostToolUseFailure', 'post_tool_use_failure'],
  ['post_tool_use_failure', 'post_tool_use_failure'],
  ['SessionStart', 'session_start'],
  ['session_start', 'session_start'],
  ['PreToolUse', 'pre_tool_use'],
  ['pre_tool_use', 'pre_tool_use'],
  ['PostToolUse', 'post_tool_use'],
  ['post_tool_use', 'post_tool_use'],
  ['PreCompact', 'pre_compact'],
  ['pre_compact', 'pre_compact'],
  ['SessionEnd', 'session_end'],
  ['session_end', 'session_end'],
  ['Stop', 'stop'],
  ['stop', 'stop'],
];
const EVENT_TOKEN_RE = new RegExp(`\\b(${EVENT_TOKENS.map(([t]) => t).join('|')})\\b`, 'gi');
const NORMALIZED = new Map(EVENT_TOKENS.map(([token, norm]) => [token.toLowerCase(), norm]));

function wiredEvents(cell) {
  const found = new Set();
  for (const m of cell.matchAll(EVENT_TOKEN_RE)) found.add(NORMALIZED.get(m[1].toLowerCase()));
  return [...found];
}

// The success-criteria rows of the approved GOAL.md: first column of the
// table under the "معايير النجاح" heading (header and separator skipped).
function goalSuccessRows() {
  const goal = readGoal();
  const all = goal.split('\n');
  const start = all.findIndex((l) => l.includes('معايير النجاح'));
  assert.ok(start !== -1, 'GOAL.md must contain the success-criteria section (معايير النجاح)');
  const rows = [];
  for (let i = start + 1; i < all.length; i += 1) {
    if (/^## /.test(all[i])) break;
    if (!/^\s*\|/.test(all[i])) continue;
    const cells = all[i].split('|');
    if (cells.length < 2) continue;
    const first = cells[1].trim();
    if (first === '' || first === 'المجال' || isSeparatorRow([first])) continue;
    rows.push(first);
  }
  assert.strictEqual(
    rows.length,
    12,
    `the GOAL.md success table must have 12 rows; parsed ${rows.length} (${rows.join(', ')})`,
  );
  return rows;
}

function readmeSections(text) {
  const sections = [];
  let current = { heading: '(preamble)', body: [] };
  for (const line of text.split('\n')) {
    if (/^#{1,6}\s/.test(line)) {
      sections.push(current);
      current = { heading: line, body: [] };
    } else {
      current.body.push(line);
    }
  }
  sections.push(current);
  return sections;
}

// The reference files master mission §6.1 assigns to P11.
const OWNED_REFERENCES = [
  'lifecycle',
  'state-machine',
  'delegation-tiers',
  'contract',
  'memory',
  'hooks',
  'prevention-layers',
  'karpathy',
  'review-gate',
  'cli',
];

test('SKILL.md has valid frontmatter', () => {
  const lines = readRepoFile('SKILL.md').split('\n');
  assert.strictEqual(lines[0], '---', 'SKILL.md must start with a --- frontmatter fence');
  const close = lines.indexOf('---', 1);
  assert.ok(close > 0, 'the frontmatter fence must be closed by a second --- line');

  const fm = {};
  for (const line of lines.slice(1, close)) {
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (m && !(m[1] in fm)) fm[m[1]] = m[2].trim();
  }
  assert.strictEqual(fm.name, 'maestro', 'frontmatter must set name: maestro');

  const description = fm.description || '';
  assert.ok(description.length > 0, 'frontmatter must set a non-empty description');
  assert.ok(
    description.length <= 1024,
    `the description must be at most 1024 characters (got ${description.length})`,
  );
  assert.ok(
    /use/i.test(description) && /\bwhen\b/i.test(description),
    'the description must say when to use the skill (mention "use" and "when")',
  );
});

test('every CLI command named in SKILL.md/references exists in the registry', () => {
  const { createRegistry } = require('../lib/cli/registry.js');
  const registry = createRegistry(repoPath('lib', 'commands'));

  const texts = [readRepoFile('SKILL.md'), ...referenceFiles().map((name) => readRepoFile(`references/${name}`))];
  const words = commandWords(texts);
  assert.ok(
    words.length > 0,
    'expected at least one `maestro <command>` mention in backticks or code blocks across SKILL.md/references',
  );

  const registered = new Set(registry.names());
  const unknown = words.filter((w) => !registered.has(w));
  assert.deepStrictEqual(
    unknown,
    [],
    `commands named in the doctrine but not registered in lib/commands: ${unknown.join(', ')}`,
  );
});

test('references/hooks.md host table matches install.js event lists', () => {
  const install = require('../hooks/install.js');
  const tables = markdownTables(readRepoFile('references/hooks.md')).filter(
    (rows) =>
      rows.length >= 2 &&
      /^host/i.test(rows[0][0] || '') &&
      rows[0].some((c) => /^events?\b/i.test(c)),
  );
  assert.ok(
    tables.length > 0,
    'references/hooks.md must contain a markdown table with a host column first and an events column',
  );
  const table = tables[0];
  const eventCol = table[0].findIndex((c) => /^events?\b/i.test(c));
  assert.notStrictEqual(eventCol, 0, 'the events column must not be the first column (first column is the host id)');

  const byHost = new Map();
  for (const cells of table.slice(1)) {
    if (isSeparatorRow(cells)) continue;
    byHost.set(cells[0], cells[eventCol] || '');
  }

  for (const host of install.HOSTS) {
    assert.ok(byHost.has(host), `the hooks.md host table must have a row for host "${host}"`);
    const wired = wiredEvents(byHost.get(host));
    assert.deepStrictEqual(
      wired.sort(),
      [...install.expectedEvents(host)].sort(),
      `hooks.md events for ${host} must be exactly what install.js wires: ${install.expectedEvents(host).join(', ')}`,
    );
    if (host === 'zcode') {
      assert.ok(!wired.includes('pre_compact'), 'zcode must show no PreCompact in the hooks.md host table');
    }
  }
});

test('every success-criteria row of GOAL.md is cited in README', () => {
  const rows = goalSuccessRows();
  const sections = readmeSections(readRepoFile('README.md'));
  const testFileRe = /([A-Za-z0-9][A-Za-z0-9_-]*\.test\.js)/g;

  const missing = rows.filter((row) => {
    const nameRe = new RegExp(`\\b${row}\\b`);
    return !sections.some((sec) => {
      const body = sec.body.join('\n');
      if (!nameRe.test(sec.heading) && !nameRe.test(body)) return false;
      for (const m of body.matchAll(testFileRe)) {
        if (fs.existsSync(repoPath('tests', m[1]))) return true;
      }
      return false;
    });
  });
  assert.deepStrictEqual(
    missing,
    [],
    `GOAL.md success rows not mapped to an existing tests/*.test.js in a README.md section: ${missing.join(', ')}`,
  );
});

test('prevention-layers.md lists each limit in section 6.9', () => {
  const paras = paragraphs(readRepoFile('references/prevention-layers.md'));
  const said = (...patterns) => paras.some((p) => patterns.every((re) => re.test(p)));
  const limits = [
    ['the shell scan is a heuristic', [/\bshell\b/i, /heuristic/i]],
    ['MCP write verbs outside the guard regex get through', [/\bMCP\b/i, /\bverbs?\b|regex/i]],
    ['hosts without PreToolUse', [/\bPreToolUse\b/i, /\bwithout\b|\bno\b|lack|miss/i]],
    ["OpenCode's plugin is experimental", [/\bOpenCode\b/i, /experimental/i]],
    ['a deleted or renamed hook config defeats the guard', [/\bconfig/i, /delet|renam/i]],
    ['.maestro markdown can be edited from the shell (not hash-detected)', [/\.maestro\b/i, /markdown|prose/i, /shell|edit/i]],
    ['the approval gate cannot prove a human approved', [/approv/i, /prove|proof/i]],
    ['hosts that do not mark subagents guard everyone and say so', [/subagent/i, /distinguish|tell|fall back|everyone|main from/i]],
  ];
  const missing = limits.filter(([, patterns]) => !said(...patterns)).map(([label]) => label);
  assert.deepStrictEqual(
    missing,
    [],
    `prevention-layers.md is missing the honest limits of master mission §6.9: ${missing.join('; ')}`,
  );
});

test('SKILL.md states the governing rule and the five responsibilities', () => {
  const text = readRepoFile('SKILL.md');
  const paras = paragraphs(text);
  const headings = text.split('\n').filter((l) => /^#{1,6}\s/.test(l));

  // The governing rule, in both clauses.
  assert.ok(
    paras.some((p) => /never/i.test(p) && /product code/i.test(p) && /small/i.test(p)),
    'SKILL.md must state that the main agent never writes or edits product code, even for small tasks',
  );
  assert.ok(
    paras.some((p) => /\.maestro\b/i.test(p) && /\ballow|permitted|\bmay\b|\bonly\b/i.test(p)),
    'SKILL.md must state that operational files under .maestro/ are allowed',
  );

  // The responsibility planes ("five responsibilities" = the governing rule
  // above plus these four sections).
  const planes = [
    ['Human Owner', (h) => /human owner/i.test(h)],
    ['Control Plane', (h) => /control plane/i.test(h)],
    ['Execution Plane', (h) => /execution plane/i.test(h)],
    ['Evidence & Artifacts', (h) => /evidence/i.test(h) && /artifact/i.test(h)],
  ];
  const missing = planes.filter(([, match]) => !headings.some(match)).map(([label]) => label);
  assert.deepStrictEqual(
    missing,
    [],
    `SKILL.md is missing responsibility sections for: ${missing.join(', ')}`,
  );
});

test('SKILL.md lifecycle lists every gated state in order', () => {
  const { TRANSITIONS } = require('../lib/core/state.js');
  const states = Object.keys(TRANSITIONS); // §6.3 order, asserted by tests/state.test.js

  const inOrder = (text) => {
    let from = 0;
    for (const state of states) {
      const m = new RegExp(`\\b${state}\\b`).exec(text.slice(from));
      if (!m) return false;
      from += m.index + state.length;
    }
    return true;
  };

  const skill = readRepoFile('SKILL.md');
  const lifecycle = readRepoFile('references/lifecycle.md');
  assert.ok(
    inOrder(skill) || inOrder(lifecycle),
    `the lifecycle states must appear in order (${states.join(' -> ')}) in SKILL.md or references/lifecycle.md`,
  );
  assert.ok(
    /\bsuspended\b/.test(skill) || /\bsuspended\b/.test(lifecycle),
    'suspended must be documented as part of the lifecycle (SKILL.md or references/lifecycle.md)',
  );
});

test('delegation tiers are documented as separate layers', () => {
  const { SUPPORTED } = require('../lib/delegation/capabilities.js');
  const text = readRepoFile('references/delegation-tiers.md');

  for (const tier of ['light', 'specialized', 'heavy']) {
    assert.ok(
      new RegExp(`\\b${tier}\\b`, 'i').test(text),
      `delegation-tiers.md must name the ${tier} tier`,
    );
  }
  assert.ok(
    paragraphs(text).some(
      (p) =>
        /subagent/i.test(p) &&
        (/\bCLI\b/.test(p) || /`-d`|\b-d\b/.test(p)) &&
        /separat|distinct|orthogonal|independent|different/i.test(p),
    ),
    'delegation-tiers.md must say that choosing a subagent or a CLI implementer (-d) is a separate layer from the tier choice',
  );

  for (const engine of SUPPORTED) {
    assert.ok(
      new RegExp(`\\b${engine}\\b`, 'i').test(text),
      `delegation-tiers.md must list the engine ${engine} from the capabilities MATRIX`,
    );
  }
  const vendoredEngines = fs
    .readdirSync(repoPath('delegates', 'skills'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.endsWith('-delegate'))
    .map((e) => e.name.slice(0, -'-delegate'.length));
  const outside = vendoredEngines
    .filter((e) => !SUPPORTED.includes(e))
    .filter((e) => new RegExp(`\\b${e}\\b`, 'i').test(text));
  assert.deepStrictEqual(
    outside,
    [],
    `delegation-tiers.md must not name engines outside the capabilities MATRIX: ${outside.join(', ')}`,
  );
});

test('every references/*.md linked from SKILL.md exists and every file in references/ is linked', () => {
  const skill = readRepoFile('SKILL.md');
  const referenced = new Set(
    [...skill.matchAll(/references\/([A-Za-z0-9][\w-]*)\.md/g)].map((m) => `${m[1]}.md`),
  );
  const onDisk = referenceFiles();

  assert.ok(
    referenced.size > 0,
    'SKILL.md must link its references (paths of the form references/<name>.md)',
  );
  const broken = [...referenced].filter((name) => !onDisk.includes(name));
  assert.deepStrictEqual(
    broken,
    [],
    `SKILL.md links to reference files that do not exist: ${broken.join(', ')}`,
  );
  const unlinked = onDisk.filter((name) => !referenced.has(name));
  assert.deepStrictEqual(
    unlinked,
    [],
    `files in references/ never linked from SKILL.md: ${unlinked.join(', ')}`,
  );
  const missingOwned = OWNED_REFERENCES.map((n) => `${n}.md`).filter((name) => !onDisk.includes(name));
  assert.deepStrictEqual(
    missingOwned,
    [],
    `references/ is missing the master mission §6.1 owned files: ${missingOwned.join(', ')}`,
  );
});

test('README.ar.md exists and is in Arabic', () => {
  const text = readRepoFile('README.ar.md');
  const arabic = (text.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  assert.ok(arabic > 0, 'README.ar.md must contain Arabic script');
  assert.ok(
    arabic > latin,
    `the majority of README.ar.md letters must be Arabic script (Arabic ${arabic} vs Latin ${latin})`,
  );
});
