'use strict';

// PHASE-01 p01t6 — acceptance tests for PHASE-06 (documentation drift,
// deviation 42 of .maestro/setup/brownfield-analysis.md). Every test compares
// a documented claim with the code the document describes, so each one fails
// on today's documentation and passes once PHASE-06 corrects the documents.
// No test asserts an internal function or variable name: the code side is
// read from the CLI, from the hook entry point fed a payload on stdin, or
// from the file a citation names.
//
// Channels: `maestro` runs in a temporary project root (the shared p15
// harness), the hook entry point `hooks/core/maestro-hook.js`, and static
// reads of the documents the deviation names. Node built-ins only.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { makeTempRoot, runCli, hookPayload, readJsonlTolerant } = require('./p15-p01-harness.test.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');

// ---------------------------------------------------------------------------
// document readers
// ---------------------------------------------------------------------------

const readRepo = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// `token` as a whole word: not preceded or followed by a word character or a
// hyphen, so `installed` never matches inside `not-installed`.
const tokenIn = (text, token) => new RegExp(`(?<![\\w-])${escapeRe(token)}(?![\\w-])`).test(text);

// Every line of `rel` that holds all `needles`; never empty.
function linesWith(rel, ...needles) {
  const found = readRepo(rel)
    .split(/\r?\n/)
    .filter((line) => needles.every((needle) => line.includes(needle)));
  assert.ok(found.length > 0, `${rel} must hold a line with ${needles.map((n) => JSON.stringify(n)).join(' and ')}`);
  return found.join('\n');
}

// The line of `rel` that holds `needle` plus the rest of its paragraph (the
// following lines up to the next blank line).
function paragraphWith(rel, needle) {
  const lines = readRepo(rel).split(/\r?\n/);
  const start = lines.findIndex((line) => line.includes(needle));
  assert.ok(start >= 0, `${rel} must hold a line with ${JSON.stringify(needle)}`);
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length && lines[i].trim() !== ''; i += 1) out.push(lines[i]);
  return out.join('\n');
}

// The one table row of `rel` whose first cell is `cell` (a backticked word).
function tableRowFirst(rel, cell) {
  const re = new RegExp(`^\\|\\s*${escapeRe(cell)}\\s*\\|`);
  const rows = readRepo(rel).split(/\r?\n/).filter((line) => re.test(line));
  assert.strictEqual(rows.length, 1, `${rel} must hold one table row starting with ${cell} (found ${rows.length})`);
  return rows[0];
}

// The one table row of `rel` whose second cell (the "Where" column) is `where`.
function tableRowWhere(rel, where) {
  const rows = readRepo(rel).split(/\r?\n/).filter((line) => {
    const cells = line.split('|').map((cell) => cell.trim());
    return cells.length >= 4 && cells[2] === where;
  });
  assert.strictEqual(rows.length, 1, `${rel} must hold one table row whose "Where" cell is ${JSON.stringify(where)} (found ${rows.length})`);
  return rows[0];
}

// The bodies of the fenced code blocks of `text`.
function codeBlocks(text) {
  const blocks = [];
  const re = /```[^\n]*\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text)) !== null) blocks.push(m[1]);
  return blocks;
}

// ---------------------------------------------------------------------------
// code channels
// ---------------------------------------------------------------------------

function initProject() {
  const root = makeTempRoot('project');
  const res = runCli(['init'], { root });
  assert.strictEqual(res.status, 0, `maestro init exits 0 (stderr: ${res.stderr})`);
  return root;
}

function installHooks(root, host) {
  const res = runCli(['hooks', 'install', '--host', host], { root });
  assert.strictEqual(res.status, 0, `maestro hooks install --host ${host} exits 0 (stderr: ${res.stderr})`);
}

// The state `maestro doctor` reports for one host of a project root.
function doctorState(root, host) {
  const res = runCli(['doctor', '--json'], { root });
  assert.strictEqual(res.status, 0, `maestro doctor --json exits 0 (stderr: ${res.stderr})`);
  const fact = JSON.parse(res.stdout).hosts.find((entry) => entry.host === host);
  assert.ok(fact, `the doctor report names ${host}`);
  return fact.state;
}

// The hook entry point, exactly as a host runs it: the payload (or a raw
// stdin string) on stdin, the verdict in the host's own output contract.
// The guard-relevant environment of the caller is not inherited.
function runHook({ root, host = 'claude-code', event, payload, input }) {
  const env = { ...process.env, MAESTRO_HOME: makeTempRoot('home') };
  for (const key of ['MAESTRO_EXECUTOR_TOKEN', 'MAESTRO_ALLOW_MAIN_WRITE', 'MAESTRO_HOOK_DISABLE', 'MAESTRO_OWNER_TERMINAL']) {
    delete env[key];
  }
  const res = spawnSync(process.execPath, [HOOK_ENTRY, '--host', host, '--event', event], {
    cwd: root,
    env,
    input: input !== undefined ? input : JSON.stringify(payload),
    encoding: 'utf8',
  });
  if (res.error) return { status: 1, stdout: '', stderr: `runHook: spawn failed: ${res.error.message}` };
  return { root, status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

// {decision: 'deny' | 'allow', reason} from a hook run: nothing printed is an
// allow, a block/deny JSON is a deny with its reason.
function verdict(res) {
  const text = res.stdout.trim();
  if (text === '') return { decision: res.status === 0 ? 'allow' : 'deny', reason: res.stderr.trim() };
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return { decision: 'deny', reason: text };
  }
  const reason = doc.reason || (doc.hookSpecificOutput && doc.hookSpecificOutput.permissionDecisionReason) || '';
  const denied =
    doc.decision === 'block' ||
    doc.decision === 'deny' ||
    (doc.hookSpecificOutput && doc.hookSpecificOutput.permissionDecision === 'deny');
  return { decision: denied ? 'deny' : 'allow', reason };
}

// The code word a deny reason starts with (`CODE: ...`), or null.
function denyCode(reason) {
  const m = /^([A-Z][A-Z_]+):/.exec(String(reason).trim());
  return m ? m[1] : null;
}

// ---------------------------------------------------------------------------
// references/hooks.md — the doctor states (hooks/doctor.js)
// ---------------------------------------------------------------------------

test('deviation 42 — references/hooks.md names every state maestro doctor reports for a host', () => {
  const fresh = initProject();
  const notInstalled = doctorState(fresh, 'claude-code');

  const installedRoot = initProject();
  installHooks(installedRoot, 'claude-code');
  const installed = doctorState(installedRoot, 'claude-code');

  const disabledRoot = initProject();
  installHooks(disabledRoot, 'claude-code');
  const configFile = path.join(disabledRoot, '.claude', 'settings.json');
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  config.disableAllHooks = true; // the host-wide switch that turns the hooks off
  fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
  const disabled = doctorState(disabledRoot, 'claude-code');

  const brokenRoot = initProject();
  installHooks(brokenRoot, 'claude-code');
  fs.writeFileSync(path.join(brokenRoot, '.claude', 'settings.json'), '{ this is not json');
  const broken = doctorState(brokenRoot, 'claude-code');

  const observed = [notInstalled, installed, disabled, broken];
  assert.deepStrictEqual(
    [...new Set(observed)].sort(),
    ['broken', 'disabled', 'installed', 'not-installed'],
    'the four scenarios report the four states the doctor can report',
  );

  const documented = paragraphWith('references/hooks.md', '`maestro doctor` is read-only');
  for (const state of new Set(observed)) {
    assert.ok(
      tokenIn(documented, state),
      `references/hooks.md must name the doctor state "${state}": ${documented}`,
    );
  }
});

// ---------------------------------------------------------------------------
// references/hooks.md — the audit line (lib/core/audit.js)
// ---------------------------------------------------------------------------

test('deviation 42 — the audit line references/hooks.md describes carries every field a real post_tool_use audit line has', () => {
  const root = initProject();
  const target = path.join(root, 'src', 'a.js');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, 'module.exports = 1;\n');

  const res = runHook({
    root,
    event: 'post_tool_use',
    payload: hookPayload({ root, tool_name: 'Write', tool_input: { file_path: target } }),
  });
  assert.strictEqual(res.status, 0, `the post_tool_use hook exits 0 (stderr: ${res.stderr})`);

  const { records, torn } = readJsonlTolerant(path.join(root, '.maestro', 'audit', 'changes.jsonl'));
  assert.deepStrictEqual(torn, [], 'the audit file holds no torn line');
  assert.strictEqual(records.length, 1, `the write left exactly one audit line (got ${JSON.stringify(records)})`);

  const documented = linesWith('references/hooks.md', 'audit line', 'changes.jsonl');
  for (const field of Object.keys(records[0])) {
    assert.ok(
      tokenIn(documented, field),
      `references/hooks.md must name the audit line field "${field}": ${documented}`,
    );
  }
});

// ---------------------------------------------------------------------------
// references/hooks.md — what fails closed (hooks/core/maestro-hook.js)
// ---------------------------------------------------------------------------

test('deviation 42 — references/hooks.md says a pre_tool_use call the guard cannot evaluate fails closed for every guarded tool and for a payload it cannot read', () => {
  const root = initProject();

  const unreadable = verdict(runHook({ root, event: 'pre_tool_use', input: 'this is not a payload' }));
  assert.strictEqual(unreadable.decision, 'deny', 'a pre_tool_use payload the hook cannot read is denied');
  assert.strictEqual(denyCode(unreadable.reason), 'GUARD_ERROR', `the deny names the guard error (got ${unreadable.reason})`);

  // A subagent launch is neither a write nor a shell tool, and its input is
  // too broken to evaluate: it fails closed all the same.
  const subagentTool = verdict(
    runHook({
      root,
      event: 'pre_tool_use',
      payload: { cwd: root, session_id: 'p15-session', tool_name: 'Task', tool_input: null },
    }),
  );
  assert.strictEqual(subagentTool.decision, 'deny', 'a subagent launch the guard cannot evaluate is denied');
  assert.strictEqual(denyCode(subagentTool.reason), 'GUARD_ERROR', `the deny names the guard error (got ${subagentTool.reason})`);

  const control = runHook({ root, event: 'post_tool_use', input: 'this is not a payload' });
  assert.strictEqual(control.status, 0, 'an event that guards nothing still fails open');
  assert.strictEqual(control.stdout.trim(), '', 'a call that fails open prints nothing');

  const documented = paragraphWith('references/hooks.md', 'Errors fail open');
  assert.ok(tokenIn(documented, 'GUARD_ERROR'), `the paragraph still names the fail-closed code word: ${documented}`);
  assert.ok(
    /subagent/i.test(documented) || /any tool|every tool|all tools|whatever the tool|any guarded|any call/i.test(documented),
    `references/hooks.md must not limit the fail-closed rule to write and shell tools: ${documented}`,
  );
  assert.ok(
    /unparsable|unparseable|cannot be parsed|unreadable|not valid JSON|too broken|no payload/i.test(documented),
    `references/hooks.md must say that a pre_tool_use payload it cannot read fails closed too: ${documented}`,
  );
});

// ---------------------------------------------------------------------------
// references/cli.md — the supported hosts (hooks/install.js)
// ---------------------------------------------------------------------------

test('deviation 42 — references/cli.md states the number of hosts the hook installer accepts', () => {
  const root = initProject();

  // The hosts references/hooks.md documents, each accepted by the installer.
  const lines = readRepo('references/hooks.md').split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith('## Host table'));
  assert.ok(start >= 0, 'references/hooks.md holds a host table');
  const documented = [];
  for (let i = start + 1; i < lines.length && !lines[i].startsWith('## '); i += 1) {
    const m = /^\|\s*([a-z][a-z0-9-]*)\s*\|/.exec(lines[i]);
    if (m) documented.push(m[1]);
  }
  assert.ok(documented.length > 0, 'the host table names hosts');

  const accepted = [];
  for (const id of documented) {
    const res = runCli(['hooks', 'install', '--host', id, '--dry-run'], { root });
    assert.strictEqual(res.status, 0, `maestro hooks install --host ${id} --dry-run exits 0 (stderr: ${res.stderr})`);
    accepted.push(id);
  }

  const refused = runCli(['hooks', 'install', '--host', 'not-a-host', '--dry-run'], { root });
  assert.notStrictEqual(refused.status, 0, 'a host outside the supported set is refused');
  assert.match(`${refused.stdout}${refused.stderr}`, /UNSUPPORTED_ENGINE/, 'the refusal names the code word');

  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  const row = tableRowFirst('references/cli.md', '`UNSUPPORTED_ENGINE`');
  assert.ok(
    tokenIn(row, String(accepted.length)) || tokenIn(row, words[accepted.length]),
    `references/cli.md must state that the installer accepts ${accepted.length} hosts (${accepted.join(', ')}): ${row}`,
  );
});

// ---------------------------------------------------------------------------
// references/cli.md — the guard deny words (hooks/core/guard.js)
// ---------------------------------------------------------------------------

test('deviation 42 — references/cli.md names the code word the guard denies a Codex subagent launch with when it would copy the parent conversation', () => {
  const root = initProject();
  const briefRel = '.maestro/evidence/01/probe/brief.md';
  fs.mkdirSync(path.dirname(path.join(root, ...briefRel.split('/'))), { recursive: true });
  fs.writeFileSync(path.join(root, ...briefRel.split('/')), '# Brief — task probe (tier light, mode read-only)\n');

  const res = runHook({
    root,
    host: 'codex',
    event: 'pre_tool_use',
    payload: {
      cwd: root,
      session_id: 'p15-session',
      tool_name: 'Task',
      tool_input: { description: 'probe', prompt: `follow ${briefRel}`, fork_turns: 'all' },
    },
  });
  const v = verdict(res);
  assert.strictEqual(v.decision, 'deny', `a Codex subagent launch that copies the conversation is denied (got ${JSON.stringify(res)})`);
  const code = denyCode(v.reason);
  assert.ok(code, `the deny reason starts with a code word (got ${v.reason})`);
  assert.strictEqual(code, 'SUBAGENT_CONTEXT', `the deny code word is the one the guard emits (got ${v.reason})`);

  const row = tableRowWhere('references/cli.md', 'guard denies');
  assert.ok(tokenIn(row, code), `references/cli.md must name ${code} among the guard deny words: ${row}`);
});

// ---------------------------------------------------------------------------
// SKILL.md — the files the CLI owns (hooks/core/guard-paths.js)
// ---------------------------------------------------------------------------

test('deviation 42 — SKILL.md names every .maestro path the guard refuses to anyone but the CLI and the hooks', () => {
  const root = initProject();
  const probes = [
    'project/state.json',
    'project/history.jsonl',
    'project/decisions.jsonl',
    'project/memory.json',
    'project/phases.json',
    'project/delegation.json',
    'project/audit-ignore',
    'session/current.json',
    'session/active-runs.json',
    'setup/manifest.json',
    'setup/policy.json',
    'setup/protection.json',
    'archive/probe.json',
    'audit/probe.jsonl',
    'host/probe.json',
    'shelves/probe.json',
  ];

  const cliOnly = [];
  for (const rel of probes) {
    const abs = path.join(root, '.maestro', ...rel.split('/'));
    const v = verdict(
      runHook({
        root,
        event: 'pre_tool_use',
        payload: hookPayload({ root, tool_name: 'Write', tool_input: { file_path: abs } }),
      }),
    );
    if (v.decision === 'deny' && denyCode(v.reason) === 'CLI_ONLY_FILE') cliOnly.push(rel);
  }
  assert.deepStrictEqual(
    cliOnly.slice().sort(),
    probes.slice().sort(),
    'every probed path is refused as a CLI-only file',
  );

  const control = verdict(
    runHook({
      root,
      event: 'pre_tool_use',
      payload: hookPayload({ root, tool_name: 'Write', tool_input: { file_path: path.join(root, '.maestro', 'project', 'notes.md') } }),
    }),
  );
  assert.strictEqual(control.decision, 'allow', 'a .maestro note the CLI does not own stays writable');

  const sentence = paragraphWith('SKILL.md', 'Files the CLI owns');
  const entries = [];
  for (const m of sentence.matchAll(/`([^`]+)`/g)) {
    if (!m[1].includes('/')) continue;
    const entry = m[1].replace(/^\.maestro\//, '').replace(/\/\*\*$/, '').replace(/\/$/, '');
    if (entry !== '') entries.push(entry);
  }
  assert.ok(entries.length > 0, `the sentence names the files the CLI owns: ${sentence}`);

  for (const rel of cliOnly) {
    const named = entries.some((entry) => rel === entry || rel.startsWith(`${entry}/`));
    assert.ok(named, `SKILL.md must name ${rel} among the files the CLI owns: ${sentence}`);
  }
});

// ---------------------------------------------------------------------------
// README.md — the templates (templates/)
// ---------------------------------------------------------------------------

test('deviation 42 — README.md names every template in templates/', () => {
  const dir = path.join(repoRoot, 'templates');
  const names = fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.md'))
    .map((file) => file.replace(/\.md$/, ''));
  assert.ok(names.length > 0, 'templates/ holds templates');

  const blocks = codeBlocks(readRepo('README.md')).filter((block) => block.includes('templates/'));
  assert.ok(blocks.length > 0, 'README.md shows the repository layout with its templates/ entry');

  const missing = names.filter((name) => !blocks.some((block) => tokenIn(block, name)));
  assert.deepStrictEqual(missing, [], `README.md must name every template of templates/ (missing: ${missing.join(', ')})`);
});

// ---------------------------------------------------------------------------
// tests/fixtures/payloads/README.md — the files and the zcode matcher
// ---------------------------------------------------------------------------

test('deviation 42 — every repository file tests/fixtures/payloads/README.md cites exists', () => {
  const text = readRepo('tests/fixtures/payloads/README.md');
  const roots = ['hooks/', 'references/', 'tests/', 'lib/', 'bin/', 'scripts/', 'templates/', 'delegates/'];
  const cited = new Set();
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    const token = m[1].replace(/:\d[\d\s,-]*$/, ''); // drop a `:line` or `:a-b,c-d` suffix
    if (!roots.some((root) => token.startsWith(root))) continue;
    if (token.includes('<')) continue; // a placeholder such as hooks/adapters/<host>/README.md
    cited.add(token);
  }
  assert.ok(cited.size > 0, 'the fixtures README cites repository files');

  const missing = [...cited].filter((rel) => !fs.existsSync(path.join(repoRoot, rel)));
  assert.deepStrictEqual(missing, [], `tests/fixtures/payloads/README.md cites files that do not exist: ${missing.join(', ')}`);
});

test('deviation 42 — the zcode matcher tests/fixtures/payloads/README.md documents is the matcher the installer writes', () => {
  const root = initProject();
  installHooks(root, 'zcode');

  const config = JSON.parse(fs.readFileSync(path.join(root, '.zcode', 'config.json'), 'utf8'));
  const entries = config.hooks.events.PreToolUse;
  const installed = entries.map((entry) => entry.matcher).filter(Boolean);
  assert.strictEqual(installed.length, 1, `the installer writes one PreToolUse matcher (got ${JSON.stringify(entries)})`);

  const bullet = paragraphWith('tests/fixtures/payloads/README.md', '**zcode/**');
  const documented = [...bullet.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((token) => token.startsWith('^'));
  assert.strictEqual(documented.length, 1, `the zcode bullet documents one matcher: ${bullet}`);
  assert.strictEqual(
    documented[0],
    installed[0],
    `tests/fixtures/payloads/README.md must document the matcher the installer writes (${installed[0]}): ${bullet}`,
  );
});

// ---------------------------------------------------------------------------
// hooks/adapters/*/README.md — the install.js line ranges they cite
// ---------------------------------------------------------------------------

// Every `install.js:<from>[-<to>][, <from>[-<to>]]` citation of a README, as
// inclusive [from, to] pairs.
function citedInstallRanges(readmeRel) {
  const ranges = [];
  for (const m of readRepo(readmeRel).matchAll(/install\.js:(\d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*)/g)) {
    for (const part of m[1].split(',')) {
      const [from, to] = part.split('-').map((n) => Number.parseInt(n.trim(), 10));
      ranges.push([from, Number.isFinite(to) ? to : from]);
    }
  }
  return ranges;
}

// The install.js lines those ranges name (the file ends where it ends).
function citedInstallLines(ranges) {
  const lines = readRepo('hooks/install.js').split(/\r?\n/);
  const out = [];
  for (const [from, to] of ranges) {
    for (let i = Math.max(from, 1); i <= Math.min(to, lines.length); i += 1) out.push(lines[i - 1]);
  }
  return out.join('\n');
}

test('deviation 42 — the install.js line range hooks/adapters/zcode/README.md cites covers the process entry it describes', () => {
  const ranges = citedInstallRanges('hooks/adapters/zcode/README.md');
  assert.ok(ranges.length > 0, 'the zcode adapter README cites install.js line ranges');
  const cited = citedInstallLines(ranges);
  assert.match(
    cited,
    /type:\s*'process'/,
    `the cited install.js lines (${JSON.stringify(ranges)}) must show the type:"process" entry the README describes`,
  );
  assert.match(cited, /\bargs\b/, `the cited install.js lines (${JSON.stringify(ranges)}) must show the entry argument vector`);
});

test('deviation 42 — the install.js line range hooks/adapters/kimi-code/README.md cites covers the [[hooks]] code it describes', () => {
  const ranges = citedInstallRanges('hooks/adapters/kimi-code/README.md');
  assert.ok(ranges.length > 0, 'the kimi-code adapter README cites install.js line ranges');
  const cited = citedInstallLines(ranges);
  assert.match(
    cited,
    /\[\[hooks\]\]/,
    `the cited install.js lines (${JSON.stringify(ranges)}) must show the [[hooks]] block handling the README describes`,
  );
});

// ---------------------------------------------------------------------------
// CHANGELOG.md — the missing releases (D-010: filled from the git history
// between the v0.9.1 and v0.9.5 tags)
// ---------------------------------------------------------------------------

for (const version of ['0.9.2', '0.9.3', '0.9.4']) {
  test(`deviation 42 — CHANGELOG.md has a ${version} entry`, () => {
    const lines = readRepo('CHANGELOG.md').split(/\r?\n/);
    const heading = new RegExp(`^##\\s*\\[?${escapeRe(version)}\\]?(?:\\s|$)`);
    const start = lines.findIndex((line) => heading.test(line.trim()));
    assert.ok(start >= 0, `CHANGELOG.md must hold a "## [${version}]" heading`);

    const body = [];
    for (let i = start + 1; i < lines.length && !/^##\s/.test(lines[i]); i += 1) body.push(lines[i]);
    assert.ok(
      body.some((line) => line.trim().startsWith('- ')),
      `the ${version} entry must list at least one change`,
    );
  });
}
