'use strict';

// Acceptance suite for PHASE-04 — guard protection for .maestro/setup/, dual
// mechanical integration (SessionStart, status, doctor, monitor, delegate,
// strict-only gates) and doctrinal/documentation integration (PLAN decisions
// D-001..D-004). Written test-first: every test fails until PHASE-04 lands.
//
// Fixed contract under test:
//
//   (a) guard-paths.js classify(): .maestro/setup/manifest.json,
//       .maestro/setup/MANIFEST.json, .maestro/setup/policy.json,
//       .maestro/setup/protection.json and .maestro/setup (ancestor) are
//       'cli_only'; .maestro/setup/01-system-architecture.md is 'maestro'.
//   (b) guard.js evaluate():
//       - writes to setup/manifest.json, MANIFEST.json, policy.json and
//         protection.json are denied CLI_ONLY_FILE;
//       - shell `maestro setup protection off|on` is denied
//         OWNER_TERMINAL_REQUIRED (also with host: 'antigravity'), while
//         `maestro setup protection status` is allowed;
//       - with protection on (the default), subagent/executor writes under
//         .maestro/setup/ are denied SETUP_PROTECTED;
//       - the main agent may edit setup docs while manifest.status is 'draft',
//         is denied SETUP_PROTECTED once status is 'active', and is allowed
//         again when protection.json has enabled: false.
//   (c) SessionStart injects one concise architecture status line (missing vs
//       configured) staying within MAX_CONTEXT = 1990 chars.
//   (d) `maestro status` includes a concise architecture line and stays <= 20
//       lines.
//   (e) `maestro doctor` and `maestro doctor --json` include architecture
//       status and the maestro-setup skill.
//   (f) `maestro monitor --json` includes an architecture summary.
//   (g) `maestro delegate` injects a concise path-only .maestro/setup/ pointer
//       (and relevant doc paths, never full doc contents) into brief.md when
//       configured, and no pointer when unconfigured.
//   (h) advisory policy (default) never blocks plan submit, phase start or
//       delegate when unconfigured or with a pending ADR; strict policy exits 3
//       ARCHITECTURE_MISSING / ARCHITECTURE_PENDING_ADR on all three.
//   (i) `maestro audit verify` stays clean (exit 0) with .maestro/setup/
//       present and shareable in .git/info/exclude.
//   (j) doctrinal/documentation integration in SKILL.md,
//       skills/maestro-review/SKILL.md,
//       skills/maestro-review/references/checklist.md,
//       skills/maestro-test/SKILL.md, references/cli.md, README.md and
//       README.ar.md.
//
// Every CLI run uses a fresh temp project (mkProject) and a fresh MAESTRO_HOME
// (withHome); no real home directory, no agent CLI, no network.

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('./helpers.js');
const guardPaths = require('../hooks/core/guard-paths.js');
const guard = require('../hooks/core/guard.js');

const repoRoot = path.resolve(__dirname, '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const VALID_CONTRACT = path.join(__dirname, 'fixtures', 'contracts', 'valid.json');

const DOC_NAMES = [
  '01-system-architecture.md',
  '02-technology-stack.md',
  '03-design-patterns.md',
  '04-project-structure.md',
  '05-layer-architecture.md',
  '06-communication-and-contracts.md',
  '07-engineering-standards.md',
  '08-architectural-constraints.md',
  '09-release-management.md',
];

const DOC_TOPICS = {
  '01': ['System Architecture', 'Architectural Diagrams'],
  '02': ['Technology Stack'],
  '03': ['Design Patterns'],
  '04': ['Project Structure', 'Naming Conventions'],
  '05': ['Layer Responsibilities', 'Dependency Rules'],
  '06': ['Component Communication', 'Integration Contracts', 'Error Handling Strategy'],
  '07': ['Coding Standards', 'Security Guidelines', 'Testing Strategy'],
  '08': ['Architectural Constraints', 'Architecture Decision Records (ADRs)'],
  '09': ['Release Management', 'Documentation Strategy', 'Deployment Strategy'],
};

const TOPIC_TEXT = {
  'System Architecture':
    'The application is a layered Node.js service. The HTTP transport accepts requests, delegates business rules to domain services, and persistence runs through repository interfaces.',
  'Architectural Diagrams':
    'The diagrams below show the component dependency direction and the request flow through the layers.',
  'Technology Stack':
    'Runtime: Node.js 18 LTS. Language: JavaScript in CommonJS modules. Persistence: PostgreSQL 15. Testing: node:test and node:assert. No external runtime dependencies are permitted.',
  'Design Patterns':
    'The repository pattern isolates persistence behind interfaces. A service layer owns business rules, and the strategy pattern selects payment providers at composition time.',
  'Project Structure':
    'src/ holds runtime code, src/transport/ holds HTTP handlers, src/domain/ holds business rules, src/repositories/ holds persistence adapters, tests/ holds automated tests, and scripts/ holds maintenance commands.',
  'Naming Conventions':
    'Files use kebab-case. JavaScript modules export named functions. Database tables use snake_case plural nouns, and domain identifiers use the glossary vocabulary.',
  'Layer Responsibilities':
    'Transport validates input and maps status codes. Domain owns business rules and transactions. Repositories translate domain objects to SQL. Persistence stores rows.',
  'Dependency Rules':
    'Transport may call domain. Domain may call repository interfaces. Domain must not import transport or concrete SQL adapters. Repositories must not import transport.',
  'Component Communication':
    'Layers exchange plain data objects. Services return result objects and throw typed domain errors. External integrations use versioned HTTP clients with explicit timeouts.',
  'Integration Contracts':
    'The public API is documented in OpenAPI. Each external call has a contract test covering status codes and payload shape. Contract changes require a new ADR.',
  'Error Handling Strategy':
    'Domain errors carry a stable code and are mapped once in the transport layer. Unexpected errors are logged with correlation identifiers and never expose internal details to clients.',
  'Coding Standards':
    'Use strict mode, small functions with a single responsibility, explicit error handling, and pure functions in the domain layer. Avoid shared mutable state.',
  'Security Guidelines':
    'Validate every external input. Store secrets in environment variables only. Hash passwords with a memory-hard algorithm. Enforce authorization at the transport boundary.',
  'Testing Strategy':
    'Automated tests use node:test and run in temporary directories. Every domain rule has a unit test, every adapter has an integration test, and every public route has an end-to-end test.',
  'Architectural Constraints':
    'Dependencies only point inward toward the domain layer. Direct SQL from transport or domain code is forbidden. Schema changes and new runtime dependencies require an approved ADR.',
  'Architecture Decision Records (ADRs)':
    'Significant decisions are recorded in adrs/ADR-NNN-<slug>.md with status proposed or accepted. Proposed decisions remain pending until approved by the owner, and an accepted ADR supersedes conflicting earlier decisions.',
  'Release Management':
    'Releases use semantic versioning, are tagged in Git and recorded in CHANGELOG.md. A release is cut from a green main branch with a dated changelog entry.',
  'Documentation Strategy':
    'README.md covers setup, run and test commands. User-facing changes update the documentation in the same task, and release notes link to the changelog entry.',
  'Deployment Strategy':
    'Development, staging and production deployments are scripted from a clean checkout using environment variables for configuration, with rollback to the previous release tag on failed health checks.',
};

const MERMAID_LINES = [
  '```mermaid',
  'flowchart TD',
  '  Client[Client] --> API[HTTP Transport]',
  '  API --> Domain[Domain Services]',
  '  Domain --> Store[(Persistence)]',
  '```',
];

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

// --- generic helpers ---------------------------------------------------------

function writeFile(root, rel, text) {
  const abs = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  return abs;
}

function writeJson(root, rel, value) {
  writeFile(root, rel, `${JSON.stringify(value, null, 2)}\n`);
}

const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');

function inProject(fn) {
  return withHome((home, env) => fn(mkProject(), env, home));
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

function assertGate(res, code, label) {
  assert.strictEqual(res.status, 3, `${label}: exit 3 expected (stdout: ${res.stdout} stderr: ${res.stderr})`);
  assert.ok(res.stderr.includes(code), `${label}: stderr must carry ${code}: ${res.stderr}`);
}

function initProject(root, env) {
  runOk(root, env, ['init'], 'maestro init');
}

// --- setup fixtures ----------------------------------------------------------

function renderDoc(name, { extra = '' } = {}) {
  const prefix = name.slice(0, 2);
  const title = name.replace(/^\d+-/, '').replace(/\.md$/, '').replace(/-/g, ' ');
  const parts = [`# ${title}`, ''];
  for (const topic of DOC_TOPICS[prefix] || []) {
    parts.push(`## ${topic}`, '', TOPIC_TEXT[topic], '');
  }
  if (extra) parts.push(extra);
  parts.push(...MERMAID_LINES, '');
  return parts.join('\n');
}

function numberedDocs(dir) {
  return fs.readdirSync(dir).filter((name) => /^0[1-9]-.+\.md$/.test(name)).sort();
}

function writeValidDocs(root, { sentinel } = {}) {
  const dir = path.join(root, '.maestro', 'setup');
  const docs = numberedDocs(dir);
  assert.strictEqual(docs.length, 9, `expected 9 numbered setup docs, found: ${docs.join(', ') || '(none)'}`);
  for (const name of docs) {
    const extra = sentinel && name.startsWith('01-') ? `${sentinel}\n` : '';
    fs.writeFileSync(path.join(dir, name), renderDoc(name, { extra }));
  }
  const rows = docs.map((name) => `| ${name} | ${(DOC_TOPICS[name.slice(0, 2)] || []).join(', ')} |`);
  fs.writeFileSync(
    path.join(dir, 'INDEX.md'),
    [
      '# MAESTRO Setup Index',
      '',
      'Central Architectural Source of Truth for this project.',
      '',
      '| Document | Topics |',
      '|---|---|',
      ...rows,
      '',
    ].join('\n'),
  );
}

function setupConfigured(root, env, { pendingAdr = false, sentinel } = {}) {
  runOk(root, env, ['setup', 'init', '--mode', 'greenfield'], 'setup init');
  writeValidDocs(root, { sentinel });
  if (pendingAdr) {
    runOk(
      root,
      env,
      ['setup', 'adr', 'new', 'Use PostgreSQL', '--status', 'proposed', '--domain', 'database'],
      'setup adr new',
    );
  }
}

function writePolicy(root, value) {
  const dir = path.join(root, '.maestro', 'setup');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'policy.json'), `${JSON.stringify({ policy: value }, null, 2)}\n`);
}

function setStrict(root, env, { hasSetup }) {
  if (hasSetup) runOk(root, env, ['setup', 'policy', 'strict'], 'setup policy strict');
  else writePolicy(root, 'strict');
}

// --- lifecycle walks ---------------------------------------------------------

function walkToPlanning(root, env, { setup } = {}) {
  initProject(root, env);
  if (setup) setupConfigured(root, env, setup);
  writeFile(root, '.maestro/project/GOAL.md', GOAL_TEXT);
  for (const to of ['goal_defined', 'analyzing', 'planning']) {
    runOk(root, env, ['state', 'transition', to, '--reason', 'walk'], `transition ${to}`);
  }
  writeFile(root, '.maestro/project/PLAN.md', PLAN_TEXT);
  writeFile(root, '.maestro/project/QUESTIONS.md', QUESTIONS_TEXT);
}

function walkToExecuting(root, env, { setup } = {}) {
  walkToPlanning(root, env, { setup });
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
}

// --- guard helpers -----------------------------------------------------------

function writeSetupFiles(root, { status = 'draft', protection } = {}) {
  const dir = path.join(root, '.maestro', 'setup');
  fs.mkdirSync(path.join(dir, 'adrs'), { recursive: true });
  writeJson(root, '.maestro/setup/manifest.json', {
    status,
    version: '1.0.0',
    mode: 'greenfield',
    docs: DOC_NAMES,
    adrs: [],
    constraints: [],
  });
  writeJson(root, '.maestro/setup/policy.json', { policy: 'advisory' });
  if (protection !== undefined) writeJson(root, '.maestro/setup/protection.json', { enabled: protection });
  fs.writeFileSync(
    path.join(dir, '01-system-architecture.md'),
    '# System Architecture\n\nThe application is a layered Node.js service.\n',
  );
}

function writePayload(root, rel, extra = {}) {
  return {
    hook_event_name: 'PreToolUse',
    session_id: 'sess-setup-guard',
    cwd: root,
    tool_name: 'Write',
    tool_input: { file_path: path.join(root, ...rel.split('/')) },
    ...extra,
  };
}

function shellPayload(root, command) {
  return {
    hook_event_name: 'PreToolUse',
    session_id: 'sess-setup-guard',
    cwd: root,
    tool_name: 'Bash',
    tool_input: { command },
  };
}

function assertDeny(verdict, code, label) {
  assert.strictEqual(verdict.decision, 'deny', `${label}: expected deny (${JSON.stringify(verdict)})`);
  assert.strictEqual(verdict.code, code, `${label}: expected code ${code} (${JSON.stringify(verdict)})`);
  assert.ok(
    typeof verdict.reason === 'string' && verdict.reason.includes(code),
    `${label}: reason must name ${code} (${verdict.reason})`,
  );
}

function assertAllow(verdict, label) {
  assert.strictEqual(verdict.decision, 'allow', `${label}: expected allow (${JSON.stringify(verdict)})`);
}

// --- hook helpers ------------------------------------------------------------

function runHook(host, event, payload, { cwd, env }) {
  const result = spawnSync(process.execPath, [HOOK_ENTRY, '--host', host, '--event', event], {
    cwd,
    env,
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runHook: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function sessionStartContext(root, env) {
  const res = runHook(
    'claude-code',
    'session_start',
    {
      hook_event_name: 'SessionStart',
      session_id: 'sess-setup-start',
      cwd: root,
      source: 'startup',
    },
    { cwd: root, env },
  );
  assert.strictEqual(res.status, 0, `session_start must exit 0 (stderr: ${res.stderr})`);
  let out;
  try {
    out = JSON.parse(res.stdout);
  } catch (err) {
    assert.fail(`session_start stdout must be JSON (${err.message}): ${res.stdout}`);
  }
  const text = (out.hookSpecificOutput || {}).additionalContext;
  assert.ok(typeof text === 'string' && text.length > 0, `session_start must inject additionalContext: ${res.stdout}`);
  return text;
}

function architectureLine(text) {
  const line = text.split(/\r?\n/).find((item) => /architecture/i.test(item));
  assert.ok(line, `context must carry an architecture status line: ${text}`);
  return line;
}

// ---------------------------------------------------------------------------
// (a) guard-paths.js classify
// ---------------------------------------------------------------------------

test('guard-paths classify makes setup control files and the setup ancestor cli_only, setup docs maestro', () => {
  const root = mkProject();
  const abs = (rel) => path.join(root, ...rel.split('/'));
  for (const rel of [
    '.maestro/setup/manifest.json',
    '.maestro/setup/MANIFEST.json',
    '.maestro/setup/policy.json',
    '.maestro/setup/protection.json',
    '.maestro/setup',
  ]) {
    assert.strictEqual(guardPaths.classify(root, abs(rel)), 'cli_only', `${rel} must classify as cli_only`);
  }
  assert.strictEqual(
    guardPaths.classify(root, abs('.maestro/setup/01-system-architecture.md')),
    'maestro',
    'setup documentation must classify as maestro',
  );
});

// ---------------------------------------------------------------------------
// (b) guard.js evaluate
// ---------------------------------------------------------------------------

test('guard evaluate denies writes to setup manifest, MANIFEST, policy and protection files with CLI_ONLY_FILE', () => {
  inProject((root, env) => {
    initProject(root, env);
    writeSetupFiles(root, { status: 'draft', protection: true });
    for (const rel of [
      '.maestro/setup/manifest.json',
      '.maestro/setup/MANIFEST.json',
      '.maestro/setup/policy.json',
      '.maestro/setup/protection.json',
    ]) {
      const verdict = guard.evaluate(writePayload(root, rel), root, env);
      assertDeny(verdict, 'CLI_ONLY_FILE', `main write ${rel}`);
    }
  });
});

test('guard evaluate denies shell maestro setup protection on|off with OWNER_TERMINAL_REQUIRED, including host antigravity', () => {
  inProject((root, env) => {
    initProject(root, env);
    for (const command of ['maestro setup protection off', 'maestro setup protection on']) {
      assertDeny(
        guard.evaluate(shellPayload(root, command), root, env),
        'OWNER_TERMINAL_REQUIRED',
        `${command} in a session`,
      );
      assertDeny(
        guard.evaluate(shellPayload(root, command), root, env, { host: 'antigravity' }),
        'OWNER_TERMINAL_REQUIRED',
        `${command} on antigravity`,
      );
    }
    assertAllow(
      guard.evaluate(shellPayload(root, 'maestro setup protection status'), root, env),
      'maestro setup protection status',
    );
    assertAllow(
      guard.evaluate(shellPayload(root, 'maestro setup protection status'), root, env, { host: 'antigravity' }),
      'maestro setup protection status on antigravity',
    );
  });
});

test('guard evaluate denies subagent and executor writes under .maestro/setup/ with SETUP_PROTECTED (protection on by default)', () => {
  inProject((root, env) => {
    initProject(root, env);
    writeSetupFiles(root, { status: 'draft' }); // no protection.json: protection defaults to on
    const subagent = guard.evaluate(
      writePayload(root, '.maestro/setup/01-system-architecture.md', { agent_id: 'sub-setup-1' }),
      root,
      env,
    );
    assertDeny(subagent, 'SETUP_PROTECTED', 'subagent write under .maestro/setup/');

    const token = 'b'.repeat(32);
    writeJson(root, '.maestro/session/active-runs.json', [
      {
        token_sha256: sha256Hex(token),
        run_id: 'run-setup-1',
        engine: 'kimi',
        task_id: 't1',
        phase: '01',
        started_at: new Date().toISOString(),
      },
    ]);
    const executor = guard.evaluate(
      writePayload(root, '.maestro/setup/01-system-architecture.md'),
      root,
      { ...env, MAESTRO_EXECUTOR_TOKEN: token },
    );
    assertDeny(executor, 'SETUP_PROTECTED', 'executor write under .maestro/setup/');
  });
});

test('guard evaluate allows the main agent to edit setup docs while manifest.status is draft', () => {
  inProject((root, env) => {
    initProject(root, env);
    writeSetupFiles(root, { status: 'draft', protection: true });
    const verdict = guard.evaluate(writePayload(root, '.maestro/setup/01-system-architecture.md'), root, env);
    assertAllow(verdict, 'main agent edit of draft setup doc');
    // CONTRAST: the same edit is refused once the manifest is active.
    writeSetupFiles(root, { status: 'active', protection: true });
    const contrast = guard.evaluate(writePayload(root, '.maestro/setup/01-system-architecture.md'), root, env);
    assertDeny(contrast, 'SETUP_PROTECTED', 'contrast: main agent edit of active setup doc');
  });
});

test('guard evaluate denies the main agent direct edits of active setup docs with SETUP_PROTECTED', () => {
  inProject((root, env) => {
    initProject(root, env);
    writeSetupFiles(root, { status: 'active', protection: true });
    const verdict = guard.evaluate(writePayload(root, '.maestro/setup/01-system-architecture.md'), root, env);
    assertDeny(verdict, 'SETUP_PROTECTED', 'main agent edit of active setup doc');
  });
});

test('guard evaluate allows main agent edits of active setup docs again when protection.json has enabled: false', () => {
  inProject((root, env) => {
    initProject(root, env);
    writeSetupFiles(root, { status: 'active', protection: true });
    const on = guard.evaluate(writePayload(root, '.maestro/setup/01-system-architecture.md'), root, env);
    assertDeny(on, 'SETUP_PROTECTED', 'contrast: protection on');
    writeSetupFiles(root, { status: 'active', protection: false });
    const verdict = guard.evaluate(writePayload(root, '.maestro/setup/01-system-architecture.md'), root, env);
    assertAllow(verdict, 'main agent edit with protection off');
  });
});

// ---------------------------------------------------------------------------
// (c) SessionStart architecture status
// ---------------------------------------------------------------------------

test('SessionStart injects a concise architecture status line (missing vs configured) within MAX_CONTEXT', () => {
  inProject((root, env) => {
    initProject(root, env);
    const missing = sessionStartContext(root, env);
    assert.ok(missing.length <= 1990, `context must stay within MAX_CONTEXT (1990 chars): ${missing.length}`);
    const line = architectureLine(missing);
    assert.match(line, /not configured|missing|unconfigured/i, `unconfigured architecture line: ${line}`);
    assert.ok(line.length <= 300, `architecture line must stay concise: ${line.length}`);
  });
  inProject((root, env) => {
    initProject(root, env);
    runOk(root, env, ['setup', 'init', '--mode', 'greenfield'], 'setup init');
    const configured = sessionStartContext(root, env);
    assert.ok(configured.length <= 1990, `context must stay within MAX_CONTEXT (1990 chars): ${configured.length}`);
    const line = architectureLine(configured);
    assert.doesNotMatch(line, /not configured|unconfigured|missing/i, `configured architecture line must not report missing state: ${line}`);
    assert.match(line, /configured|\.maestro\/setup|1\.0\.0/i, `configured architecture line: ${line}`);
    assert.ok(line.length <= 300, `architecture line must stay concise: ${line.length}`);
  });
});

// ---------------------------------------------------------------------------
// (d) maestro status
// ---------------------------------------------------------------------------

test('maestro status includes a concise architecture line and stays within 20 lines', () => {
  inProject((root, env) => {
    initProject(root, env);
    const out = runOk(root, env, ['status'], 'maestro status').stdout;
    const lines = out.split(/\r?\n/);
    assert.ok(lines.length <= 20, `status must stay within 20 lines (got ${lines.length}): ${out}`);
    const line = lines.find((item) => /architecture/i.test(item));
    assert.ok(line, `status must include an architecture line: ${out}`);
    assert.match(line, /not configured|missing|unconfigured/i, `unconfigured architecture line: ${line}`);
  });
  inProject((root, env) => {
    initProject(root, env);
    runOk(root, env, ['setup', 'init', '--mode', 'greenfield'], 'setup init');
    const out = runOk(root, env, ['status'], 'maestro status').stdout;
    const lines = out.split(/\r?\n/);
    assert.ok(lines.length <= 20, `status must stay within 20 lines (got ${lines.length}): ${out}`);
    const line = lines.find((item) => /architecture/i.test(item));
    assert.ok(line, `status must include an architecture line: ${out}`);
    assert.doesNotMatch(line, /not configured|unconfigured|missing/i, `configured architecture line must not report missing state: ${line}`);
    assert.match(line, /configured|\.maestro\/setup|1\.0\.0/i, `configured architecture line: ${line}`);
  });
});

// ---------------------------------------------------------------------------
// (e) maestro doctor
// ---------------------------------------------------------------------------

test('maestro doctor and maestro doctor --json include architecture status and the maestro-setup skill', () => {
  inProject((root, env) => {
    initProject(root, env);
    runOk(root, env, ['setup', 'init', '--mode', 'greenfield'], 'setup init');

    const text = runOk(root, env, ['doctor'], 'maestro doctor').stdout;
    const archLine = text.split(/\r?\n/).find((line) => /architecture/i.test(line));
    assert.ok(archLine, `doctor must report architecture status: ${text}`);
    assert.doesNotMatch(archLine, /not configured|unconfigured|missing/i, `configured architecture line must not report missing state: ${archLine}`);
    assert.match(archLine, /configured|\.maestro\/setup|1\.0\.0|draft|greenfield/i, `configured architecture line: ${archLine}`);
    assert.ok(text.includes('maestro-setup'), `doctor must report the maestro-setup skill: ${text}`);

    const jsonRes = runOk(root, env, ['doctor', '--json'], 'maestro doctor --json');
    let data;
    try {
      data = JSON.parse(jsonRes.stdout);
    } catch (err) {
      assert.fail(`doctor --json stdout must be JSON (${err.message}): ${jsonRes.stdout}`);
    }
    assert.ok(Object.prototype.hasOwnProperty.call(data, 'architecture'), 'doctor --json must carry an architecture field');
    assert.ok(data.architecture, 'doctor --json architecture must be present');
    assert.strictEqual(data.architecture.configured, true, 'doctor --json architecture.configured must be true when setup exists');
    assert.doesNotMatch(
      JSON.stringify(data.architecture),
      /"configured"\s*:\s*false|not configured|unconfigured|missing/i,
      'doctor --json architecture must not report missing state when configured',
    );
    assert.match(
      JSON.stringify(data.architecture),
      /configured|\.maestro\/setup|1\.0\.0|draft|greenfield/i,
      'doctor --json architecture must report the configured setup',
    );
    assert.ok(Array.isArray(data.skills), 'doctor --json must carry a skills array');
    assert.ok(
      data.skills.some((entry) => entry && entry.name === 'maestro-setup'),
      `doctor --json skills must include maestro-setup: ${JSON.stringify(data.skills)}`,
    );
  });
  inProject((root, env) => {
    initProject(root, env);
    const text = runOk(root, env, ['doctor'], 'maestro doctor unconfigured').stdout;
    const archLine = text.split(/\r?\n/).find((line) => /architecture/i.test(line));
    assert.ok(archLine, `doctor must report architecture status even when unconfigured: ${text}`);
    assert.match(archLine, /not configured|missing|unconfigured/i, `unconfigured architecture line: ${archLine}`);
    const data = JSON.parse(runOk(root, env, ['doctor', '--json'], 'maestro doctor --json unconfigured').stdout);
    assert.ok(data.architecture, 'doctor --json architecture is present when unconfigured');
    assert.match(
      JSON.stringify(data.architecture),
      /not configured|missing|unconfigured|"configured":false/i,
      'doctor --json architecture must report the missing setup',
    );
  });
});

// ---------------------------------------------------------------------------
// (f) maestro monitor --json
// ---------------------------------------------------------------------------

test('maestro monitor --json includes an architecture summary (configured and missing)', () => {
  inProject((root, env) => {
    initProject(root, env);
    runOk(root, env, ['setup', 'init', '--mode', 'greenfield'], 'setup init');
    const snap = JSON.parse(runOk(root, env, ['monitor', '--json'], 'maestro monitor --json').stdout);
    const arch = snap.architecture;
    assert.ok(arch && typeof arch === 'object', `monitor snapshot must include an architecture summary: ${JSON.stringify(arch)}`);
    assert.strictEqual(arch.configured, true, 'architecture.configured must be true when setup exists');
    const text = JSON.stringify(arch);
    assert.match(text, /1\.0\.0/, 'architecture summary must carry the version');
    assert.match(text, /greenfield/, 'architecture summary must carry the mode');
    assert.match(text, /advisory/, 'architecture summary must carry the policy');
    assert.match(text, /protection/i, 'architecture summary must carry the protection state');
  });
  inProject((root, env) => {
    initProject(root, env);
    const snap = JSON.parse(runOk(root, env, ['monitor', '--json'], 'maestro monitor --json unconfigured').stdout);
    const arch = snap.architecture;
    assert.ok(arch && typeof arch === 'object', 'monitor snapshot must include an architecture summary when unconfigured');
    assert.strictEqual(arch.configured, false, 'architecture.configured must be false when setup is missing');
  });
});

// ---------------------------------------------------------------------------
// (g) maestro delegate brief injection
// ---------------------------------------------------------------------------

test('maestro delegate injects a concise path-only .maestro/setup/ pointer into brief.md when configured', () => {
  inProject((root, env) => {
    const sentinel = 'ARCHITECTURE_DOC_BODY_SENTINEL_DO_NOT_COPY_INTO_BRIEF';
    walkToExecuting(root, env, { setup: { sentinel } });
    runOk(root, env, ['phase', 'start', '01'], 'phase start');
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', VALID_CONTRACT], 'task add');
    runOk(root, env, ['delegate', '--contract', VALID_CONTRACT, '--tier', 'heavy'], 'delegate');

    const briefFile = path.join(root, '.maestro', 'evidence', '01', 't1', 'brief.md');
    assert.ok(fs.existsSync(briefFile), 'delegate must write brief.md');
    const brief = fs.readFileSync(briefFile, 'utf8');
    assert.ok(brief.includes('.maestro/setup/'), `brief must point at .maestro/setup/: ${brief}`);
    assert.match(
      brief,
      /\.maestro\/setup\/(?:INDEX\.md|0[1-9]-[a-z-]+\.md)/,
      `brief must list relevant setup doc paths: ${brief}`,
    );
    assert.ok(!brief.includes(sentinel), 'brief must never embed setup document contents');
  });
});

test('maestro delegate brief has no setup pointer when architecture is not configured', () => {
  inProject((root, env) => {
    walkToExecuting(root, env);
    runOk(root, env, ['phase', 'start', '01'], 'phase start');
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', VALID_CONTRACT], 'task add');
    runOk(root, env, ['delegate', '--contract', VALID_CONTRACT, '--tier', 'heavy'], 'delegate');
    const brief = fs.readFileSync(path.join(root, '.maestro', 'evidence', '01', 't1', 'brief.md'), 'utf8');
    assert.ok(!brief.includes('.maestro/setup/'), `unconfigured brief must not claim a setup pointer: ${brief}`);
  });
});

// ---------------------------------------------------------------------------
// (h) advisory vs strict policy gates on plan submit, phase start, delegate
// ---------------------------------------------------------------------------

test('advisory policy never blocks plan submit, phase start or delegate when unconfigured', () => {
  inProject((root, env) => {
    walkToExecuting(root, env); // plan submit succeeds under advisory
    runOk(root, env, ['phase', 'start', '01'], 'advisory phase start');
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', VALID_CONTRACT], 'advisory task add');
    runOk(root, env, ['delegate', '--contract', VALID_CONTRACT, '--tier', 'heavy'], 'advisory delegate');
  });
});

test('advisory policy never blocks plan submit, phase start or delegate with a pending ADR', () => {
  inProject((root, env) => {
    walkToExecuting(root, env, { setup: { pendingAdr: true } }); // plan submit succeeds under advisory
    runOk(root, env, ['phase', 'start', '01'], 'advisory phase start with pending ADR');
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', VALID_CONTRACT], 'advisory task add');
    runOk(root, env, ['delegate', '--contract', VALID_CONTRACT, '--tier', 'heavy'], 'advisory delegate with pending ADR');
  });
});

test('strict policy exits 3 ARCHITECTURE_MISSING on plan submit when unconfigured', () => {
  inProject((root, env) => {
    walkToPlanning(root, env);
    writePolicy(root, 'strict');
    const res = runCli(['plan', 'submit'], { cwd: root, env });
    assertGate(res, 'ARCHITECTURE_MISSING', 'strict plan submit unconfigured');
  });
});

test('strict policy exits 3 ARCHITECTURE_MISSING on phase start when unconfigured', () => {
  inProject((root, env) => {
    walkToExecuting(root, env);
    writePolicy(root, 'strict');
    const res = runCli(['phase', 'start', '01'], { cwd: root, env });
    assertGate(res, 'ARCHITECTURE_MISSING', 'strict phase start unconfigured');
  });
});

test('strict policy exits 3 ARCHITECTURE_MISSING on delegate when unconfigured', () => {
  inProject((root, env) => {
    walkToExecuting(root, env);
    runOk(root, env, ['phase', 'start', '01'], 'phase start');
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', VALID_CONTRACT], 'task add');
    writePolicy(root, 'strict');
    const res = runCli(['delegate', '--contract', VALID_CONTRACT, '--tier', 'heavy'], { cwd: root, env });
    assertGate(res, 'ARCHITECTURE_MISSING', 'strict delegate unconfigured');
  });
});

test('strict policy exits 3 ARCHITECTURE_PENDING_ADR on plan submit when a proposed ADR is pending', () => {
  inProject((root, env) => {
    walkToPlanning(root, env, { setup: { pendingAdr: true } });
    setStrict(root, env, { hasSetup: true });
    const res = runCli(['plan', 'submit'], { cwd: root, env });
    assertGate(res, 'ARCHITECTURE_PENDING_ADR', 'strict plan submit pending ADR');
  });
});

test('strict policy exits 3 ARCHITECTURE_PENDING_ADR on phase start when a proposed ADR is pending', () => {
  inProject((root, env) => {
    walkToExecuting(root, env, { setup: { pendingAdr: true } });
    setStrict(root, env, { hasSetup: true });
    const res = runCli(['phase', 'start', '01'], { cwd: root, env });
    assertGate(res, 'ARCHITECTURE_PENDING_ADR', 'strict phase start pending ADR');
  });
});

test('strict policy exits 3 ARCHITECTURE_PENDING_ADR on delegate when a proposed ADR is pending', () => {
  inProject((root, env) => {
    walkToExecuting(root, env, { setup: { pendingAdr: true } });
    runOk(root, env, ['phase', 'start', '01'], 'phase start');
    runOk(root, env, ['task', 'add', '01', 't1', '--contract', VALID_CONTRACT], 'task add');
    setStrict(root, env, { hasSetup: true });
    const res = runCli(['delegate', '--contract', VALID_CONTRACT, '--tier', 'heavy'], { cwd: root, env });
    assertGate(res, 'ARCHITECTURE_PENDING_ADR', 'strict delegate pending ADR');
  });
});

// ---------------------------------------------------------------------------
// (i) audit verify with .maestro/setup/ present and shareable
// ---------------------------------------------------------------------------

test('maestro audit verify stays clean with .maestro/setup/ present and shareable in .git/info/exclude', () => {
  inProject((root, env) => {
    initProject(root, env);
    const exclude = path.join(root, '.git', 'info', 'exclude');
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    fs.writeFileSync(exclude, '.maestro/\n');
    runOk(root, env, ['setup', 'init', '--mode', 'greenfield'], 'setup init');
    writeValidDocs(root);

    const lines = fs
      .readFileSync(exclude, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim());
    assert.ok(lines.includes('!.maestro/setup/'), `exclude must contain !.maestro/setup/: ${lines.join(' | ')}`);
    assert.ok(lines.includes('!.maestro/setup/**'), `exclude must contain !.maestro/setup/**: ${lines.join(' | ')}`);

    const ignoredSetup = spawnSync('git', ['check-ignore', '-q', '.maestro/setup/manifest.json'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.notStrictEqual(
      ignoredSetup.status,
      0,
      '.maestro/setup/manifest.json must not be ignored (shareable in Git)',
    );
    const ignoredPrivate = spawnSync('git', ['check-ignore', '-q', '.maestro/project/state.json'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.strictEqual(ignoredPrivate.status, 0, 'private .maestro files stay ignored by Git');

    const verify = runCli(['audit', 'verify'], { cwd: root, env });
    assert.strictEqual(
      verify.status,
      0,
      `maestro audit verify must exit 0 with .maestro/setup/ present (stdout: ${verify.stdout} stderr: ${verify.stderr})`,
    );
  });
});

// ---------------------------------------------------------------------------
// F-016 — the git_share report matches the exclude file's rules
// ---------------------------------------------------------------------------

test('setup discover --json reports git_share.shared true on the default init exclude layout', () => {
  inProject((root, env) => {
    initProject(root, env);
    runOk(root, env, ['setup', 'init', '--mode', 'greenfield'], 'setup init');

    const data = JSON.parse(runOk(root, env, ['setup', 'discover', '--json'], 'setup discover').stdout);
    assert.ok(data.git_share && typeof data.git_share === 'object', 'discover reports git_share');
    assert.strictEqual(
      data.git_share.shared,
      true,
      `the default init layout leaves .maestro/setup/ shareable (git_share: ${JSON.stringify(data.git_share)})`,
    );
    assert.match(
      String(data.git_share.reason),
      /no exclude rule|shareable/i,
      `the reason explains why nothing hides .maestro/setup/ (got ${data.git_share.reason})`,
    );
  });
});

test('setup discover --json reports git_share.shared false with the bare-ignore reason for a bare .maestro/ rule and no exceptions', () => {
  inProject((root, env) => {
    initProject(root, env);
    runOk(root, env, ['setup', 'init', '--mode', 'greenfield'], 'setup init');
    fs.writeFileSync(path.join(root, '.git', 'info', 'exclude'), '.maestro/\n');

    const data = JSON.parse(runOk(root, env, ['setup', 'discover', '--json'], 'setup discover').stdout);
    assert.strictEqual(
      data.git_share.shared,
      false,
      `a bare .maestro/ rule ignores .maestro/setup/ (git_share: ${JSON.stringify(data.git_share)})`,
    );
    assert.match(String(data.git_share.reason), /bare/i, `the reason names the bare rule (got ${data.git_share.reason})`);
  });
});

test('setup discover --json still reports the missing exceptions for a .maestro/* rule with no exceptions', () => {
  inProject((root, env) => {
    initProject(root, env);
    runOk(root, env, ['setup', 'init', '--mode', 'greenfield'], 'setup init');
    fs.writeFileSync(path.join(root, '.git', 'info', 'exclude'), '.maestro/*\n');

    const data = JSON.parse(runOk(root, env, ['setup', 'discover', '--json'], 'setup discover').stdout);
    assert.strictEqual(
      data.git_share.shared,
      false,
      `a .maestro/* rule hides .maestro/setup/ without exceptions (git_share: ${JSON.stringify(data.git_share)})`,
    );
    assert.match(
      String(data.git_share.reason),
      /exceptions are missing/i,
      `the reason names the missing exceptions (got ${data.git_share.reason})`,
    );
  });
});

// ---------------------------------------------------------------------------
// (j) doctrinal and documentation integration
// ---------------------------------------------------------------------------

const DOCTRINE_FILES = [
  'SKILL.md',
  'skills/maestro-review/SKILL.md',
  'skills/maestro-review/references/checklist.md',
  'skills/maestro-test/SKILL.md',
];

test('core, maestro-review and maestro-test doctrine require setup discovery, compliance, conflict-stop/ADR and policy', () => {
  for (const rel of DOCTRINE_FILES) {
    const file = path.join(repoRoot, ...rel.split('/'));
    assert.ok(fs.existsSync(file), `${rel} must exist`);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes('.maestro/setup/'), `${rel} must name .maestro/setup/`);
    assert.ok(/maestro setup discover/i.test(text), `${rel} must require \`maestro setup discover\``);
    assert.ok(/conflict/i.test(text), `${rel} must state the conflict-stop rule`);
    assert.ok(/stop/i.test(text), `${rel} must state the conflict-stop rule`);
    assert.ok(/ADR|Architecture Decision Record/i.test(text), `${rel} must state the ADR update rule`);
    assert.ok(/advisory/i.test(text), `${rel} must explain the advisory policy`);
    assert.ok(/strict/i.test(text), `${rel} must explain the strict policy`);
  }
});

test('references/cli.md documents the maestro setup commands and setup guard code words', () => {
  const cli = fs.readFileSync(path.join(repoRoot, 'references', 'cli.md'), 'utf8');
  assert.ok(cli.includes('maestro setup'), 'references/cli.md must document maestro setup');
  for (const sub of ['init', 'check', 'discover', 'verify', 'adr', 'policy', 'protection']) {
    assert.ok(
      new RegExp(`maestro setup ${sub}\\b`).test(cli),
      `references/cli.md must document \`maestro setup ${sub}\``,
    );
  }
  assert.ok(cli.includes('.maestro/setup/'), 'references/cli.md must name .maestro/setup/');
  for (const code of [
    'SETUP_PROTECTED',
    'OWNER_TERMINAL_REQUIRED',
    'ARCHITECTURE_MISSING',
    'ARCHITECTURE_PENDING_ADR',
  ]) {
    assert.ok(cli.includes(code), `references/cli.md must document ${code}`);
  }
});

test('README.md and README.ar.md document the maestro-setup companion skill and .maestro/setup/', () => {
  for (const name of ['README.md', 'README.ar.md']) {
    const text = fs.readFileSync(path.join(repoRoot, name), 'utf8');
    assert.ok(/maestro-setup/.test(text), `${name} must mention maestro-setup`);
    assert.ok(text.includes('/maestro-setup'), `${name} must show /maestro-setup`);
    assert.ok(text.includes('.maestro/setup/'), `${name} must name .maestro/setup/`);
  }
});
