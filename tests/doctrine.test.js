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
//   README      Every success-criteria row of the approved GOAL.md — the 12
//               rows pinned in GOAL_SUCCESS_ROWS below, because the build
//               workspace that held GOAL.md is not shipped in a clean clone —
//               appears in a README.md section (heading or body) that
//               also names at least one test file that exists under tests/
//               (written <name>.test.js or tests/<name>.test.js). A single
//               mapping table covering all rows satisfies this.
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

// The success-criteria rows of the approved GOAL.md (first column of the table
// under the "معايير النجاح" heading). Pinned here as a constant because GOAL.md
// lives in the build workspace, a folder that is not shipped in a clean
// clone; the test must be self-contained and never read it.
const GOAL_SUCCESS_ROWS = [
  'Flags',
  'Wizard',
  'Planning',
  'Questions',
  'Phases',
  'Delegation',
  'Review',
  'Memory',
  'Hooks',
  'History',
  'Security',
  'Context',
];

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
  ['UserPromptSubmit', 'user_prompt_submit'],
  ['user_prompt_submit', 'user_prompt_submit'],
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
  const sections = readmeSections(readRepoFile('README.md'));
  const testFileRe = /([A-Za-z0-9][A-Za-z0-9_-]*\.test\.js)/g;

  const missing = GOAL_SUCCESS_ROWS.filter((row) => {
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

// ---------------------------------------------------------------------------
// Deviation 42 of .maestro/setup/brownfield-analysis.md — the ten claim/code
// pairs PHASE-06 corrected. Every test reads the document and the code or the
// directory the document describes, like the checks above: static reads and
// read-only requires only, no CLI, no temp dirs, nothing written.
// ---------------------------------------------------------------------------

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// `token` as a whole word: neither preceded nor followed by a word character
// or a hyphen, so `installed` never matches inside `not-installed`.
const tokenIn = (text, token) => new RegExp(`(?<![\\w-])${escapeRe(token)}(?![\\w-])`).test(text);

// The blank-line-separated paragraph of `rel` that holds `needle`; never empty.
function paragraphWith(rel, needle) {
  const found = paragraphs(readRepoFile(rel)).find((p) => p.includes(needle));
  assert.ok(found, `${rel} must hold a paragraph with ${JSON.stringify(needle)}`);
  return found;
}

// Every line of `rel` that holds all `needles`; never empty.
function linesWith(rel, ...needles) {
  const found = readRepoFile(rel)
    .split('\n')
    .filter((line) => needles.every((needle) => line.includes(needle)));
  assert.ok(
    found.length > 0,
    `${rel} must hold a line with ${needles.map((n) => JSON.stringify(n)).join(' and ')}`,
  );
  return found.join('\n');
}

// The one table row of `rel` whose first cell is `wanted` (a backticked word).
function tableRowFirst(rel, wanted) {
  const rows = markdownTables(readRepoFile(rel)).flat().filter((cells) => cells[0] === wanted);
  assert.strictEqual(rows.length, 1, `${rel} must hold one table row starting with ${wanted} (found ${rows.length})`);
  return rows[0];
}

// `n` named by a sentence, as a digit or as a count word.
const COUNT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
function countNamed(text, n) {
  return tokenIn(text, String(n)) || (n < COUNT_WORDS.length && tokenIn(text, COUNT_WORDS[n]));
}

test('deviation 42: references/hooks.md names every doctor state hooks/doctor.js reports', () => {
  const states = [
    ...new Set([...readRepoFile('hooks/doctor.js').matchAll(/state:\s*'([a-z][a-z-]*)'/g)].map((m) => m[1])),
  ];
  assert.ok(states.length > 0, "hooks/doctor.js reports the doctor states as state: '<name>'");

  const documented = paragraphWith('references/hooks.md', '`maestro doctor` is read-only');
  const missing = states.filter((state) => !tokenIn(documented, state));
  assert.deepStrictEqual(
    missing,
    [],
    `references/hooks.md must name every doctor state hooks/doctor.js reports (missing: ${missing.join(', ')})`,
  );

  const named = [...documented.matchAll(/`([a-z][a-z-]+)`/g)].map((m) => m[1]);
  const invented = named.filter((state) => !states.includes(state));
  assert.deepStrictEqual(
    invented,
    [],
    `references/hooks.md names doctor states hooks/doctor.js does not report: ${invented.join(', ')}`,
  );
});

test('deviation 42: references/hooks.md audit line names every field lib/core/audit.js writes', () => {
  const build = /const line = \{([^}]*)\}/.exec(readRepoFile('lib/core/audit.js'));
  assert.ok(build, 'lib/core/audit.js builds the audit line as an object literal (const line = { ... })');
  const fields = build[1].split(',').map((entry) => entry.split(':')[0].trim()).filter(Boolean);
  assert.ok(fields.length > 0, 'the audit line lib/core/audit.js writes has fields');

  const documented = linesWith('references/hooks.md', 'audit line', 'changes.jsonl');
  const missing = fields.filter((field) => !tokenIn(documented, field));
  assert.deepStrictEqual(
    missing,
    [],
    `references/hooks.md must name every field lib/core/audit.js writes in the audit line (missing: ${missing.join(', ')})`,
  );
});

test('deviation 42: references/hooks.md says pre_tool_use fails closed for every tool hooks/core/maestro-hook.js guards', () => {
  const hook = readRepoFile('hooks/core/maestro-hook.js');
  assert.match(hook, /if\s*\(!payload\)\s*return true/, 'hooks/core/maestro-hook.js fails closed on a payload it cannot read');
  assert.match(
    hook,
    /toolClass\(payload\.tool_name,\s*payload\.tool_input\)\s*!==\s*null/,
    'hooks/core/maestro-hook.js treats any tool with a non-null class as guarded',
  );
  assert.match(hook, /'GUARD_ERROR'/, 'hooks/core/maestro-hook.js denies with GUARD_ERROR');

  const documented = paragraphWith('references/hooks.md', 'Errors fail open');
  assert.ok(tokenIn(documented, 'GUARD_ERROR'), `the paragraph names the fail-closed code word: ${documented}`);
  assert.ok(
    /subagent/i.test(documented) || /any tool|every tool|all tools|whatever the tool|any guarded|any call/i.test(documented),
    `references/hooks.md must not limit the fail-closed rule to write and shell tools: ${documented}`,
  );
  assert.ok(
    /unparsable|unparseable|cannot be parsed|unreadable|not valid JSON|too broken|no payload/i.test(documented),
    `references/hooks.md must say that a pre_tool_use payload it cannot read fails closed too: ${documented}`,
  );
});

test('deviation 42: references/cli.md states the number of hosts hooks/install.js accepts', () => {
  const install = require('../hooks/install.js');
  const row = tableRowFirst('references/cli.md', '`UNSUPPORTED_ENGINE`');
  const hosts = install.HOSTS.length;
  const meaning = row[row.length - 1];
  assert.ok(
    countNamed(meaning, hosts),
    `references/cli.md must state that the hooks installer accepts ${hosts} hosts (${install.HOSTS.join(', ')}): ${row.join(' | ')}`,
  );
});

test('deviation 42: references/cli.md guard-deny row names the deny word hooks/core/guard.js emits for a Codex subagent launch', () => {
  const guard = readRepoFile('hooks/core/guard.js');
  const emitted = new Set([...guard.matchAll(/deny\(\s*'([A-Z][A-Z_]+)'/g)].map((m) => m[1]));
  for (const m of readRepoFile('hooks/core/maestro-hook.js').matchAll(/code:\s*'([A-Z][A-Z_]+)'/g)) emitted.add(m[1]);
  assert.ok(emitted.size > 0, 'hooks/core/guard.js emits deny code words');

  const row = markdownTables(readRepoFile('references/cli.md')).flat().find((cells) => cells[1] === 'guard denies');
  assert.ok(row, 'references/cli.md holds one table row whose Where cell is "guard denies"');
  const named = [...row[0].matchAll(/`([A-Z][A-Z_]+)`/g)].map((m) => m[1]);
  assert.ok(named.length > 0, `the guard-deny row names the code words: ${row[0]}`);

  const unknown = named.filter((code) => !emitted.has(code));
  assert.deepStrictEqual(
    unknown,
    [],
    `references/cli.md names guard-deny words the guard does not emit: ${unknown.join(', ')}`,
  );

  const forkDeny = /deny\(\s*'([A-Z][A-Z_]+)'\s*,\s*[^\n]*fork_turns/.exec(guard);
  assert.ok(forkDeny, 'hooks/core/guard.js denies a Codex subagent launch that would copy the parent conversation (fork_turns)');
  assert.ok(
    named.includes(forkDeny[1]),
    `references/cli.md must name ${forkDeny[1]} among the guard deny words: ${row[0]}`,
  );
});

test('deviation 42: SKILL.md names every CLI-only file and directory hooks/core/guard-paths.js protects', () => {
  const source = readRepoFile('hooks/core/guard-paths.js');
  const list = (name) => {
    const m = new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`).exec(source);
    assert.ok(m, `hooks/core/guard-paths.js declares ${name}`);
    return [...m[1].replace(/\/\/[^\n]*/g, '').matchAll(/'([^']+)'/g)].map((x) => x[1]);
  };
  const files = list('CLI_ONLY_FILES');
  const dirs = list('CLI_ONLY_DIRS');
  assert.ok(files.length > 0 && dirs.length > 0, 'hooks/core/guard-paths.js protects CLI-only files and directories');

  const documented = paragraphWith('SKILL.md', 'Files the CLI owns');
  const entries = [];
  for (const m of documented.matchAll(/`([^`]+)`/g)) {
    if (!m[1].includes('/') && !dirs.includes(m[1])) continue;
    const entry = m[1].replace(/^\.maestro\//, '').replace(/\/\*\*$/, '').replace(/\/$/, '');
    if (entry !== '') entries.push(entry);
  }
  assert.ok(entries.length > 0, `the paragraph names the files the CLI owns: ${documented}`);

  const missing = [...files, ...dirs].filter((entry) => !entries.includes(entry));
  assert.deepStrictEqual(
    missing,
    [],
    `SKILL.md must name every CLI-only path hooks/core/guard-paths.js protects (missing: ${missing.join(', ')})`,
  );
});

test('deviation 42: README.md names every template in templates/', () => {
  const names = fs
    .readdirSync(repoPath('templates'), { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => e.name.replace(/\.md$/, ''));
  assert.ok(names.length > 0, 'templates/ holds templates');

  const layout = readRepoFile('README.md').split('\n').filter((line) => line.includes('templates/'));
  assert.ok(layout.length > 0, 'README.md shows the repository layout with its templates/ entry');

  const documented = layout.join('\n');
  const missing = names.filter((name) => !tokenIn(documented, name));
  assert.deepStrictEqual(
    missing,
    [],
    `README.md must name every template of templates/ (missing: ${missing.join(', ')})`,
  );
});

test('deviation 42: every repository file tests/fixtures/payloads/README.md cites exists', () => {
  const text = readRepoFile('tests/fixtures/payloads/README.md');
  const roots = ['hooks/', 'references/', 'tests/', 'lib/', 'bin/', 'scripts/', 'templates/', 'delegates/'];
  const cited = new Set();
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    const token = m[1].replace(/:\d[\d\s,-]*$/, ''); // drop a `:line` or `:a-b,c-d` suffix
    if (!roots.some((root) => token.startsWith(root))) continue;
    if (token.includes('<')) continue; // a placeholder such as hooks/adapters/<host>/README.md
    cited.add(token);
  }
  assert.ok(cited.size > 0, 'tests/fixtures/payloads/README.md cites repository files');

  const missing = [...cited].filter((rel) => !fs.existsSync(repoPath(...rel.split('/'))));
  assert.deepStrictEqual(
    missing,
    [],
    `tests/fixtures/payloads/README.md cites files that do not exist: ${missing.join(', ')}`,
  );
});

test('deviation 42: the zcode matcher tests/fixtures/payloads/README.md documents is the matcher hooks/install.js writes', () => {
  const matcher = /zcode:\s*\{[\s\S]*?matchers:\s*\{\s*PreToolUse:\s*'([^']+)'/.exec(readRepoFile('hooks/install.js'));
  assert.ok(matcher, 'hooks/install.js writes a PreToolUse matcher for zcode');

  const bullet = paragraphWith('tests/fixtures/payloads/README.md', '**zcode/**');
  const documented = [...bullet.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((token) => token.startsWith('^'));
  assert.strictEqual(documented.length, 1, `the zcode bullet documents one matcher: ${bullet}`);
  assert.strictEqual(
    documented[0],
    matcher[1],
    `tests/fixtures/payloads/README.md must document the matcher hooks/install.js writes (${matcher[1]}): ${bullet}`,
  );
});

// Every `install.js:<from>[-<to>][, <from>[-<to>]]` citation of `rel`, as
// inclusive [from, to] pairs.
function citedInstallRanges(rel) {
  const ranges = [];
  for (const m of readRepoFile(rel).matchAll(/install\.js:(\d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*)/g)) {
    for (const part of m[1].split(',')) {
      const [from, to] = part.split('-').map((n) => Number.parseInt(n.trim(), 10));
      ranges.push([from, Number.isFinite(to) ? to : from]);
    }
  }
  return ranges;
}

// The hooks/install.js lines the ranges name; every range must be inside the file.
function citedInstallLines(ranges) {
  const lines = readRepoFile('hooks/install.js').split('\n');
  const out = [];
  for (const [from, to] of ranges) {
    assert.ok(
      from >= 1 && to >= from && to <= lines.length,
      `hooks/install.js has ${lines.length} lines; the cited range ${from}-${to} is out of bounds`,
    );
    for (let i = from; i <= to; i += 1) out.push(lines[i - 1]);
  }
  return out.join('\n');
}

test('deviation 42: the install.js line ranges the adapter READMEs cite cover the code they describe', () => {
  const zcodeRanges = citedInstallRanges('hooks/adapters/zcode/README.md');
  assert.ok(zcodeRanges.length > 0, 'hooks/adapters/zcode/README.md cites hooks/install.js line ranges');
  const zcodeCited = citedInstallLines(zcodeRanges);
  assert.match(
    zcodeCited,
    /type:\s*'process'/,
    `the cited install.js lines (${JSON.stringify(zcodeRanges)}) must show the type:"process" entry the zcode README describes`,
  );
  assert.match(
    zcodeCited,
    /\bargs\b/,
    `the cited install.js lines (${JSON.stringify(zcodeRanges)}) must show the entry argument vector`,
  );

  const kimiRanges = citedInstallRanges('hooks/adapters/kimi-code/README.md');
  assert.ok(kimiRanges.length > 0, 'hooks/adapters/kimi-code/README.md cites hooks/install.js line ranges');
  const kimiCited = citedInstallLines(kimiRanges);
  assert.match(
    kimiCited,
    /\[\[hooks\]\]/,
    `the cited install.js lines (${JSON.stringify(kimiRanges)}) must show the [[hooks]] block the kimi-code README describes`,
  );
});

test('deviation 42: CHANGELOG.md has the 0.9.2, 0.9.3 and 0.9.4 entries in version order', () => {
  const lines = readRepoFile('CHANGELOG.md').split('\n');
  const indexOf = (version) => {
    const re = new RegExp(`^##\\s*\\[?${escapeRe(version)}\\]?(?:\\s|$)`);
    const index = lines.findIndex((line) => re.test(line.trim()));
    assert.ok(index >= 0, `CHANGELOG.md must have a "## [${version}]" heading`);
    return index;
  };

  const versions = ['0.9.5', '0.9.4', '0.9.3', '0.9.2', '0.9.1'];
  const indexes = versions.map(indexOf);
  for (let i = 1; i < indexes.length; i += 1) {
    assert.ok(
      indexes[i - 1] < indexes[i],
      `CHANGELOG.md must list ${versions[i - 1]} before ${versions[i]}`,
    );
  }

  for (const version of ['0.9.2', '0.9.3', '0.9.4']) {
    const start = indexOf(version);
    const body = [];
    for (let i = start + 1; i < lines.length && !/^##\s/.test(lines[i]); i += 1) body.push(lines[i]);
    assert.ok(
      body.some((line) => line.trim().startsWith('- ')),
      `the ${version} entry must list at least one change`,
    );
  }
});
