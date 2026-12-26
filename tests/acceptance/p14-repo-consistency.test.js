'use strict';

// Acceptance tests for PHASE-02 — repo doc/code consistency and the optional
// contract `domain` metadata (decision D-001). Written test-first: every test
// fails until PHASE-02 lands.
//
// Fixed contracts under test:
//
//   (1) SKILL.md and references/contract.md state that `maestro task
//       recontract` keeps the same task_id and implementer and may only shrink
//       the scope or add paths already flagged `out_of_scope` for that task;
//       the old wording ("scope or less", "scope never widened") is gone.
//   (2) The SKILL.md "Only the owner runs these" paragraph names
//       `maestro --cli`, `maestro link` and `maestro unlink`.
//   (3) The SKILL.md CLI-owned file list names the setup control files
//       setup/manifest.json, setup/policy.json and setup/protection.json.
//   (4) references/state-machine.md, README.md and README.ar.md name the goal
//       check on the goal_defined edge and the clean audit requirement on the
//       final_audit and archive edges.
//   (5) hooks/core/guard.js has a comment near the OWNER_ONLY regex pointing
//       to ownerModeMaestro and the hook self-removal rule (HOOK_SELF_REMOVE)
//       as the coverage for -d, delegation native and hooks
//       remove/restore/install --advisory.
//   (6) lib/core/contract.js accepts an optional `domain` metadata key (a
//       non-empty string or a non-empty array of non-empty strings);
//       `maestro contract check` accepts domain "database" and refuses
//       CONTRACT_INVALID for domain 42 or an empty array.
//   (7) Under a strict setup policy and an active architecture whose manifest
//       carries a blocking constraint with domains ["database"] and no scope
//       match, `maestro delegate --contract <c> --tier heavy` for a registered
//       contract with domain "database" is refused CONSTRAINT_BLOCKED (exit 3);
//       a contract with domain "frontend" or without domain is not refused by
//       that constraint, and a task whose task_id happens to be a constraint
//       domain is not blocked either (delegate no longer passes task_id as the
//       domain).
//   (8) The unknown global flag usage message (lib/cli/args.js KNOWN_FLAGS)
//       lists --delegate and --hooks.
//   (9) tests/dispatch.test.js has no test title saying "in state planning";
//       the test that transitions the mission to suspended names suspended.
//
//
// Every CLI run uses a temp project (mkProject) and a temp MAESTRO_HOME
// (withHome); no real home directory, no agent CLI, no network.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const VALID_CONTRACT = path.join(repoRoot, 'tests', 'fixtures', 'contracts', 'valid.json');

const readRepo = (rel) => fs.readFileSync(path.join(repoRoot, ...rel.split('/')), 'utf8');

function paragraphs(text) {
  return text.split(/\r?\n\s*\r?\n/);
}

function paragraphContaining(text, re) {
  const found = paragraphs(text).find((p) => re.test(p));
  assert.ok(found, `document must contain a paragraph matching ${re}`);
  return found;
}

function writeFile(root, rel, text) {
  const abs = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  return abs;
}

function inProject(fn) {
  const root = mkProject();
  return withHome((home, env) => fn(root, { ...env, HOME: home, USERPROFILE: home }));
}

function runOk(root, env, args, label) {
  const res = runCli(args, { cwd: root, env });
  assert.strictEqual(
    res.status,
    0,
    `${label || `maestro ${args.join(' ')}`} must exit 0 (stdout: ${res.stdout} stderr: ${res.stderr})`,
  );
  return res;
}

// A contract file derived from the valid fixture; `patch` overrides keys (a key
// set to undefined is removed).
function contractFile(root, name, patch = {}) {
  const doc = { ...JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8')), ...patch };
  for (const key of Object.keys(doc)) if (doc[key] === undefined) delete doc[key];
  const file = path.join(root, '.maestro', 'notes', `${name}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

// --- (1) recontract wording --------------------------------------------------

test('SKILL.md and references/contract.md state recontract keeps task_id and implementer and may only shrink scope or add flagged out_of_scope paths', () => {
  const skill = readRepo('SKILL.md');
  assert.ok(!/scope or less/i.test(skill), 'SKILL.md must no longer say "scope or less"');
  const skillRecontract = paragraphs(skill).find(
    (p) => /recontract/i.test(p) && /task[ _]id/i.test(p) && /implementer/i.test(p),
  );
  assert.ok(skillRecontract, 'SKILL.md must have a recontract paragraph stating the same task_id and implementer');
  assertRecontractWording('SKILL.md', skillRecontract);

  const contractDoc = readRepo('references/contract.md');
  assert.ok(
    !/scope never widened/i.test(contractDoc),
    'references/contract.md must no longer say "scope never widened"',
  );
  const contractRecontract = paragraphs(contractDoc).find(
    (p) => /recontract/i.test(p) && /task[ _]id/i.test(p) && /implementer/i.test(p),
  );
  assert.ok(
    contractRecontract,
    'references/contract.md must have a recontract paragraph stating the same task_id and implementer',
  );
  assertRecontractWording('references/contract.md', contractRecontract);
});

// A recontract paragraph may only shrink the scope, except that it may add
// paths already flagged out_of_scope for that task.
function assertRecontractWording(label, paragraph) {
  assert.ok(
    paragraph.includes('out_of_scope'),
    `${label} recontract wording must mention the out_of_scope paths: ${paragraph}`,
  );
  assert.ok(
    /shrink|narrow|subset|reduce|smaller|only remove|only drop|never grow|no larger/i.test(paragraph),
    `${label} recontract wording must state the scope may only shrink: ${paragraph}`,
  );
  const clause =
    paragraph
      .split(/(?:[.!?]\s+|\n+)/)
      .find((part) => part.includes('out_of_scope')) || paragraph;
  assert.ok(
    /\b(add|adds|added|adding|include|includes|included|including|accept|accepts|accepted|accepting|restore|restores|restored|restoring|allow|allows|allowed|permit|permits|permitted|admit|admits|admitted|bring|brings|brought)\b/i.test(clause),
    `${label} recontract wording must permit adding already flagged out_of_scope paths: ${paragraph}`,
  );
  assert.ok(
    /\b(flagged|already|marked|listed|named|declared)\b/i.test(clause),
    `${label} recontract wording must limit additions to paths already flagged out_of_scope: ${paragraph}`,
  );
}

// --- (2) owner-only commands in SKILL.md ------------------------------------

test('SKILL.md owner-only paragraph names maestro --cli, maestro link and maestro unlink', () => {
  const skill = readRepo('SKILL.md');
  const ownerPara = paragraphContaining(skill, /Only the owner runs these/);
  for (const command of ['maestro --cli', 'maestro link', 'maestro unlink']) {
    assert.ok(
      ownerPara.includes(command),
      `SKILL.md owner-only list must name \`${command}\`: ${ownerPara}`,
    );
  }
});

// --- (3) CLI-owned setup control files in SKILL.md --------------------------

test('SKILL.md CLI-owned file list names setup/manifest.json, setup/policy.json and setup/protection.json', () => {
  const skill = readRepo('SKILL.md');
  const cliOwned = paragraphContaining(skill, /Files the CLI owns/i);
  for (const file of ['setup/manifest.json', 'setup/policy.json', 'setup/protection.json']) {
    assert.ok(
      cliOwned.includes(file),
      `SKILL.md CLI-owned list must name ${file}: ${cliOwned}`,
    );
  }
});

// --- (4) goal check and clean audit edges in the lifecycle docs -------------

function tableEdge(text, from, to) {
  const rows = text
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith('|'));
  const found = rows.find((line) => {
    const cells = line.split('|').map((cell) => cell.trim());
    return cells[1] === from && cells[2].split(',').map((cell) => cell.trim()).includes(to);
  });
  assert.ok(found, `lifecycle table must have the edge ${from} -> ${to}`);
  return found;
}

function mermaidEdge(text, nodeLabel) {
  const lines = text.split(/\r?\n/);
  const found = lines.find((line) => line.includes(`["${nodeLabel}"]`) && line.includes('-->'));
  assert.ok(found, `lifecycle diagram must have an edge into ${nodeLabel}`);
  return found;
}

test('references/state-machine.md names the goal check on goal_defined and the clean audit on final_audit and archive edges', () => {
  const stateMachine = readRepo('references/state-machine.md');
  const goalEdge = tableEdge(stateMachine, 'initialized', 'goal_defined');
  assert.ok(
    /maestro goal check|goal\.check/i.test(goalEdge),
    `state-machine goal_defined edge must name the goal check: ${goalEdge}`,
  );
  for (const [from, to] of [
    ['executing', 'final_audit'],
    ['final_audit', 'reporting'],
    ['reporting', 'archived'],
  ]) {
    const edge = tableEdge(stateMachine, from, to);
    assert.ok(
      /audit verify|clean audit/i.test(edge),
      `state-machine ${from} -> ${to} edge must name the clean audit requirement: ${edge}`,
    );
  }
});

test('README.md and README.ar.md name the goal check on goal_defined and the clean audit on final_audit and archive edges', () => {
  for (const name of ['README.md', 'README.ar.md']) {
    const text = readRepo(name);
    const goalEdge = mermaidEdge(text, 'goal_defined');
    assert.ok(
      /maestro goal check|goal\.check/i.test(goalEdge),
      `${name} goal_defined edge must name the goal check: ${goalEdge}`,
    );
    for (const node of ['final_audit', 'reporting', 'archived']) {
      const edge = mermaidEdge(text, node);
      assert.ok(
        /audit verify|clean audit/i.test(edge),
        `${name} edge into ${node} must name the clean audit requirement: ${edge}`,
      );
    }
  }
});

// --- (5) guard.js OWNER_ONLY comment ----------------------------------------

// The comments of a JS source, with code and string contents removed.
function commentsOnly(source) {
  let out = '';
  let i = 0;
  let state = 'code';
  let prev = '';
  const regexStart = /[(,=:[!&|?{};+\-*%^~<>]/;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line'; i += 2; continue; }
      if (ch === '/' && next === '*') { state = 'block'; i += 2; continue; }
      if (ch === '"' || ch === "'" || ch === '`') { state = ch; i += 1; continue; }
      if (ch === '/' && (prev === '' || regexStart.test(prev))) {
        i += 1;
        let inClass = false;
        while (i < source.length) {
          const c = source[i];
          if (c === '\\') { i += 2; continue; }
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) { i += 1; break; }
          i += 1;
        }
        prev = '/';
        continue;
      }
      if (!/\s/.test(ch)) prev = ch;
      i += 1;
    } else if (state === 'line') {
      if (ch === '\n') { out += '\n'; state = 'code'; } else out += ch;
      i += 1;
    } else if (state === 'block') {
      if (ch === '*' && next === '/') { state = 'code'; i += 2; } else { out += ch; i += 1; }
    } else {
      if (ch === '\\') { i += 2; continue; }
      if (ch === state) state = 'code';
      i += 1;
    }
  }
  return out;
}

test('hooks/core/guard.js comments near OWNER_ONLY point to ownerModeMaestro and HOOK_SELF_REMOVE for -d, delegation native and hook management', () => {
  const guardText = readRepo('hooks/core/guard.js');
  const marker = guardText.indexOf('const OWNER_ONLY');
  assert.ok(marker !== -1, 'hooks/core/guard.js must declare OWNER_ONLY');
  const region = commentsOnly(guardText.slice(Math.max(0, marker - 2500), marker + 1000));
  for (const needle of ['ownerModeMaestro', 'HOOK_SELF_REMOVE', 'delegation native', 'hooks', '--advisory']) {
    assert.ok(
      region.includes(needle),
      `the comment near OWNER_ONLY must mention ${needle}`,
    );
  }
  assert.ok(
    /(?:^|[^-\w])-d(?![-\w])/.test(region),
    'the comment near OWNER_ONLY must mention -d',
  );
  for (const word of ['remove', 'restore', 'install']) {
    assert.ok(
      new RegExp(`\\b${word}\\b`).test(region),
      `the comment near OWNER_ONLY must cover hooks ${word}`,
    );
  }
});

// --- (6) contract `domain` metadata -----------------------------------------

test('lib/core/contract.js and maestro contract check accept optional domain metadata (string or array) and refuse invalid types CONTRACT_INVALID', () => {
  const contract = require(path.join(repoRoot, 'lib', 'core', 'contract.js'));
  const base = JSON.parse(fs.readFileSync(VALID_CONTRACT, 'utf8'));

  for (const domain of ['database', ['database', 'backend']]) {
    assert.doesNotThrow(
      () => contract.validate({ ...base, domain }, 'heavy'),
      `contract.validate must accept domain ${JSON.stringify(domain)}`,
    );
  }
  for (const domain of [42, [], [''], ['database', 42], '']) {
    assert.throws(
      () => contract.validate({ ...base, domain }, 'heavy'),
      (err) => err && err.gate === 'CONTRACT_INVALID',
      `contract.validate must refuse domain ${JSON.stringify(domain)} as CONTRACT_INVALID`,
    );
  }

  inProject((root, env) => {
    const validString = contractFile(root, 'contract-domain-string', { task_id: 't1', domain: 'database' });
    const okString = runCli(['contract', 'check', validString, '--tier', 'heavy'], { cwd: root, env });
    assert.strictEqual(
      okString.status,
      0,
      `contract check must accept domain "database" (got ${okString.status}); stderr: ${okString.stderr}`,
    );

    const validArray = contractFile(root, 'contract-domain-array', {
      task_id: 't1',
      domain: ['database', 'backend'],
    });
    const okArray = runCli(['contract', 'check', validArray, '--tier', 'heavy'], { cwd: root, env });
    assert.strictEqual(
      okArray.status,
      0,
      `contract check must accept an array domain (got ${okArray.status}); stderr: ${okArray.stderr}`,
    );

    for (const [name, domain] of [
      ['number', 42],
      ['empty-array', []],
    ]) {
      const bad = contractFile(root, `contract-domain-bad-${name}`, { task_id: 't1', domain });
      const res = runCli(['contract', 'check', bad, '--tier', 'heavy'], { cwd: root, env });
      assert.strictEqual(
        res.status,
        3,
        `contract check with domain ${JSON.stringify(domain)} must exit 3 (got ${res.status}); stderr: ${res.stderr}`,
      );
      assert.ok(
        res.stderr.includes('CONTRACT_INVALID'),
        `contract check with domain ${JSON.stringify(domain)} must name CONTRACT_INVALID; stderr: ${res.stderr}`,
      );
    }
  });
});

// --- (7) strict verification matches the contract domain --------------------

const GOAL_TEXT = [
  '# Goal',
  '## Request', 'Ship the demo.',
  '## Intent', '- Literal ask: ship the demo.',
  '## End result', 'The demo works.',
  '## Problem', 'The demo does not work yet.',
  '## What exists now', 'A repository with no demo.',
  '## Constraints', '- Node >= 18; no new dependencies.',
  '## Must not be touched', '- package.json',
  '## Success criteria', '- SC-01: `node -e "process.exit(0)"` exits 0',
].join('\n');

const PLAN_TEXT = [
  '# PLAN',
  '',
  '## Objective',
  'Ship the demo.',
  '',
  '## Assumptions',
  '- Node >= 18 is available.',
  '',
  '## Non-goals',
  '- No publishing.',
  '',
  '## Architecture',
  '- One CLI over lib/ modules.',
  '',
  '## Phases index',
  '- 01: demo phase (PHASE-01.md)',
  '',
  '## Risks',
  '- None known.',
  '',
  '## Verification strategy',
  '- node --test tests/',
  '',
].join('\n');

const QUESTIONS_TEXT = '# QUESTIONS\n\nNo open questions.\n';

const PHASE_TEXT = [
  '# PHASE-01 — Demo phase',
  '',
  '## Objective',
  'Demo.',
  '',
  '## Goal criteria',
  '- SC-01',
  '',
  '## Scope',
  '- src/util.js',
  '',
  '## Out of scope',
  '- everything else',
  '',
  '## Owned files',
  '- src/util.js',
  '',
  '## Acceptance tests',
  '- acceptance/phase-01.test.js',
  '',
  '## Verification commands',
  '- node acceptance/phase-01.test.js',
  '',
  '## Atomic tasks',
  '- t1: make the acceptance test pass',
  '',
  '## Evidence',
  '- .maestro/evidence/01/',
  '',
].join('\n');

// `setup init` scaffolds placeholder docs; rewrite every numbered doc from the
// manifest so `maestro setup check` passes (each topic heading, no placeholder,
// one Mermaid diagram), whatever number of docs the manifest lists.
function writeValidSetupDocs(root) {
  const dir = path.join(root, '.maestro', 'setup');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  for (const entry of manifest.docs) {
    const doc = typeof entry === 'string' ? { file: entry, title: entry, topics: [] } : entry;
    const lines = [`# ${doc.title || doc.file}`, ''];
    for (const topic of doc.topics || []) {
      lines.push(`## ${topic}`, '', `This document describes ${topic.toLowerCase()} for the project.`, '');
    }
    lines.push('```mermaid', 'flowchart TD', '  Client[Client] --> Service[Service]', '```', '');
    fs.writeFileSync(path.join(dir, doc.file), lines.join('\n'));
  }
  return manifest;
}

// Active architecture with a blocking constraint bound to the "database"
// domain and a scope that the contract's src/util.js never matches.
function configureActiveArchitecture(root, env, constraint) {
  runOk(root, env, ['setup', 'init', '--mode', 'greenfield'], 'setup init');
  const manifestPath = path.join(root, '.maestro', 'setup', 'manifest.json');
  const manifest = writeValidSetupDocs(root);
  const updated = { ...manifest, status: 'active', constraints: [constraint] };
  fs.writeFileSync(manifestPath, `${JSON.stringify(updated, null, 2)}\n`);
}

// init -> setup (active, constraint) -> executing with phase 01 in_progress.
function walkToExecuting(root, env, constraint) {
  runOk(root, env, ['init'], 'maestro init');
  configureActiveArchitecture(root, env, constraint);
  writeFile(root, '.maestro/project/GOAL.md', GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'walk'], `transition ${to}`);
  }
  writeFile(root, '.maestro/project/PLAN.md', PLAN_TEXT);
  writeFile(root, '.maestro/project/QUESTIONS.md', QUESTIONS_TEXT);
  runOk(root, env, ['plan', 'submit'], 'plan submit');
  runOk(root, env, ['questions', 'check'], 'questions check');
  for (const to of ['questions_open', 'discussing']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'walk'], `transition ${to}`);
  }
  const phaseMd = writeFile(root, '.maestro/notes/PHASE-01.md', PHASE_TEXT);
  writeFile(root, 'acceptance/phase-01.test.js', "'use strict';\nrequire('node:assert').ok(true);\n");
  runOk(root, env, ['phase', 'new', '01', '--file', phaseMd], 'phase new');
  runOk(root, env, ['plan', 'approve', '--by', 'owner', '--note', 'owner words'], 'plan approve');
  runOk(root, env, ['plan', 'freeze'], 'plan freeze');
  runOk(root, env, ['state', 'transition', 'executing', '--reason', 'walk'], 'transition executing');
  runOk(root, env, ['phase', 'start', '01'], 'phase start');
}

test('strict verification refuses delegate CONSTRAINT_BLOCKED only when the contract domain matches a blocking constraint', () => {
  inProject((root, env) => {
    const constraint = {
      id: 'C-01',
      rule: 'Direct SQL from transport or domain code is forbidden',
      blocking: true,
      domains: ['database'],
      scope: ['src/db/schema.sql'],
    };
    walkToExecuting(root, env, constraint);

    const dbFile = contractFile(root, 'contract-db', { task_id: 't1', domain: 'database' });
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', dbFile], 'task add t1');
    const frontendFile = contractFile(root, 'contract-fe', { task_id: 't2', domain: 'frontend' });
    runOk(root, env, ['task', 'add', '01', 't2', '--contract', frontendFile], 'task add t2');
    const noDomainFile = contractFile(root, 'contract-none', { task_id: 't3' });
    runOk(root, env, ['task', 'add', '01', 't3', '--contract', noDomainFile], 'task add t3');
    // A task whose task_id is itself the constraint domain: delegate must not
    // pass task_id as the domain, so this must not match the constraint.
    const taskIdDomainFile = contractFile(root, 'contract-taskid', { task_id: 'database' });
    runOk(root, env, ['task', 'add', '01', 'database', '--contract', taskIdDomainFile], 'task add database');

    runOk(root, env, ['setup', 'policy', 'strict'], 'setup policy strict');

    const blocked = runCli(['delegate', '--contract', dbFile, '--tier', 'heavy'], { cwd: root, env });
    assert.strictEqual(
      blocked.status,
      3,
      `delegate for a domain database contract must exit 3 (got ${blocked.status}); stderr: ${blocked.stderr}`,
    );
    assert.ok(
      blocked.stderr.includes('CONSTRAINT_BLOCKED'),
      `delegate for a domain database contract must name CONSTRAINT_BLOCKED; stderr: ${blocked.stderr}`,
    );

    for (const [label, file] of [
      ['domain frontend', frontendFile],
      ['without domain', noDomainFile],
      ['task_id equal to the constraint domain', taskIdDomainFile],
    ]) {
      const res = runCli(['delegate', '--contract', file, '--tier', 'heavy'], { cwd: root, env });
      assert.ok(
        !res.stderr.includes('CONSTRAINT_BLOCKED'),
        `delegate ${label} must not be refused by the database constraint; stderr: ${res.stderr}`,
      );
    }
  });
});

// --- (8) unknown flag usage lists --delegate and --hooks --------------------

test('the unknown global flag usage message lists --delegate and --hooks', () => {
  inProject((root, env) => {
    const res = runCli(['-x'], { cwd: root, env });
    assert.strictEqual(res.status, 2, `unknown flag must exit 2 (got ${res.status}); stderr: ${res.stderr}`);
    const match = /maestro: unknown flag "-x"\. Known: (.+)$/m.exec(res.stderr);
    assert.ok(match, `stderr must carry the unknown-flag usage message: ${res.stderr}`);
    const known = match[1].split(',').map((flag) => flag.trim());
    for (const flag of ['-d', '-h', '--help', '--delegate', '--hooks']) {
      assert.ok(
        known.includes(flag),
        `KNOWN_FLAGS must list ${flag}; got: ${known.join(', ')}`,
      );
    }
  });
});

// --- (9) dispatch test title ------------------------------------------------

test('tests/dispatch.test.js has no test title saying "in state planning" and the suspended-transition test names suspended', () => {
  const source = readRepo('tests/dispatch.test.js');
  const titles = [...source.matchAll(/^test\(\s*(['"])(.*?)\1/gm)].map((m) => m[2]);
  assert.ok(titles.length > 0, 'tests/dispatch.test.js must declare tests');
  for (const title of titles) {
    assert.ok(
      !/in state planning/i.test(title),
      `no dispatch test title may say "in state planning": ${title}`,
    );
  }
  const blocks = source.split(/\r?\n(?=test\()/);
  const suspendedBlock = blocks.find((block) => block.includes("'suspended'"));
  assert.ok(suspendedBlock, 'a dispatch test must transition the mission to suspended');
  const titleMatch = /^test\(\s*(['"])(.*?)\1/.exec(suspendedBlock);
  assert.ok(titleMatch, 'the suspended-transition block must start with a test title');
  const title = titleMatch[2];
  assert.ok(
    /suspended/i.test(title),
    `the suspended-transition test title must mention suspended: ${title}`,
  );
});
