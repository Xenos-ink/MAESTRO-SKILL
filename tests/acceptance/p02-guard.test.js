'use strict';

// PHASE-01 t1 — acceptance tests for PHASE-02 (guard shell-parser hardening),
// findings A1-01, A1-02, A1-05, A1-08, A1-10 and A1-12 of
// .maestro/session/analysis/a1-gaps.md. Written test-first: each deny-side
// case is ALLOWED by the current guard (the bypass), and each A1-05, A1-10
// and A1-12 allow-side case is DENIED by it (the false denial). Controls pin
// the verdicts that must survive the fix.
//
// Entry point and channels are those of tests/guard-hardening2.test.js: the
// hook entry hooks/core/maestro-hook.js is spawned with --host claude-code
// --event pre_tool_use and the JSON payload on stdin, in a temp project
// prepared with `maestro init` and a temp MAESTRO_HOME (tests/helpers.js).
// A deny is exit 0 + stdout JSON {"decision":"block","reason":"<CODE>: ..."};
// an allow is exit 0 with no deny decision. Every payload is a main-agent
// call (no agent_id), whose verdict does not depend on the lifecycle state.
// The guard only judges the command; nothing is executed, so the URLs below
// are never fetched.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { mkProject, withHome, runCli } = require('../helpers.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const HOOK_ENTRY = path.join(repoRoot, 'hooks', 'core', 'maestro-hook.js');
const URL = 'https://example.com/a.js';

// env is the full withHome env; the owner escape must not leak in from the
// caller's environment.
function runHook(payload, { cwd, env }) {
  const childEnv = { ...env };
  delete childEnv.MAESTRO_ALLOW_MAIN_WRITE;
  const result = spawnSync(process.execPath, [HOOK_ENTRY, '--host', 'claude-code', '--event', 'pre_tool_use'], {
    cwd,
    env: childEnv,
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  if (result.error) {
    return { status: 1, stdout: '', stderr: `runHook: spawn failed: ${result.error.message}` };
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function payload(proj, tool, input) {
  return { hook_event_name: 'PreToolUse', session_id: 'sess-p02-guard', cwd: proj, tool_name: tool, tool_input: input };
}

const bashOf = (proj, command) => payload(proj, 'Bash', { command });
const psOf = (proj, command) => payload(proj, 'PowerShell', { command });
const writeOf = (proj, file) => payload(proj, 'Write', { file_path: file, content: 'p02 probe\n' });

function setupProject(env) {
  const proj = mkProject();
  const res = runCli(['init'], { cwd: proj, env });
  assert.strictEqual(res.status, 0, `maestro init failed: ${res.stderr}`);
  return proj;
}

// The claude-code deny decision, or null for an allow.
function decision(res, label) {
  assert.strictEqual(res.status, 0, `${label}: expected exit 0, got ${res.status} (stdout: ${res.stdout}, stderr: ${res.stderr})`);
  const out = res.stdout.trim();
  if (!out.startsWith('{')) return null;
  const parsed = JSON.parse(out);
  return parsed.decision === 'block' ? parsed : null;
}

function expectDeny(res, codeWord, label) {
  const d = decision(res, label);
  assert.ok(d, `${label}: expected deny ${codeWord}, got allow (stdout: ${JSON.stringify(res.stdout)})`);
  assert.ok(String(d.reason).includes(codeWord), `${label}: deny must name ${codeWord} (reason: ${d.reason})`);
}

function expectAllow(res, label) {
  const d = decision(res, label);
  assert.ok(!d, `${label}: expected allow, got deny (reason: ${d && d.reason})`);
}

// --- A1-01 -------------------------------------------------------------------

test('A1-01: a command substitution inside ${...} cannot hide a write', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    const denyCases = [
      'echo ${x:-$(cat package.json > src/x.js)}',
      ': ${x:=$(rm -rf src)}',
      'echo ${x:-`rm src/a.js`}',
      'echo ${ echo hi > src/a.js; }',
    ];
    for (const command of denyCases) {
      expectDeny(runHook(bashOf(proj, command), { cwd: proj, env }), 'MAIN_AGENT_PRODUCT_WRITE', `A1-01 ${command}`);
    }
    // Controls: a plain parameter stays one word.
    expectDeny(runHook(bashOf(proj, 'echo x > ${HOME}/a'), { cwd: proj, env }), 'MAIN_AGENT_PRODUCT_WRITE', 'A1-01 control echo x > ${HOME}/a');
    expectAllow(runHook(bashOf(proj, 'echo ${HOME}'), { cwd: proj, env }), 'A1-01 control echo ${HOME}');
  });
});

// --- A1-02 -------------------------------------------------------------------

test('A1-02: a quote desync cannot make the raw pass strip a <file>target redirect as an XML tag', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    const denyCases = [
      "# it's\ncat <package.json>src/x.js",
      "echo it\\'s; cat <package.json>src/x.js",
      "true # it's\ncat <README.md>src/x.js 2>&1",
    ];
    for (const command of denyCases) {
      expectDeny(runHook(bashOf(proj, command), { cwd: proj, env }), 'MAIN_AGENT_PRODUCT_WRITE', `A1-02 ${JSON.stringify(command)}`);
    }
    // Controls: plain form already denied; tags in search patterns stay allowed.
    expectDeny(runHook(bashOf(proj, 'cat <package.json>src/x.js'), { cwd: proj, env }), 'MAIN_AGENT_PRODUCT_WRITE', 'A1-02 control plain <a>b');
    expectAllow(runHook(bashOf(proj, 'grep "<div>" index.html'), { cwd: proj, env }), 'A1-02 control grep "<div>"');
    expectAllow(runHook(bashOf(proj, 'rg "<Name>" -n src'), { cwd: proj, env }), 'A1-02 control rg "<Name>"');
  });
});

// --- A1-05 -------------------------------------------------------------------

test('A1-05: git placeholders and <name@host> in quotes are not redirects; a redirect does not carry over a pipe', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    const allowCases = [
      'git log --format="%h | %an <%ae> | %cn <%ce> | %s" -n 60',
      'git log --format="%an <%ae>" | sort',
      'git commit --author="A <a@b>" -m x',
    ];
    for (const command of allowCases) {
      expectAllow(runHook(bashOf(proj, command), { cwd: proj, env }), `A1-05 ${command}`);
    }
    // Control: a real clobber redirect is still denied.
    expectDeny(runHook(bashOf(proj, 'echo x >| src/a.js'), { cwd: proj, env }), 'MAIN_AGENT_PRODUCT_WRITE', 'A1-05 control >|');
    // `> | sort` may be allowed or denied, but never with `sort` as the
    // written file (the redirect does not carry over the pipe).
    const d = decision(runHook(bashOf(proj, 'echo hi > | sort'), { cwd: proj, env }), 'A1-05 > | sort');
    assert.ok(!d || !/\bsort\b/.test(String(d.reason)), `A1-05: \`echo hi > | sort\` must not name sort as a target (reason: ${d && d.reason})`);
  });
});

// --- A1-08 -------------------------------------------------------------------

test('A1-08: rd/rmdir /s, Clear-Content, curl -o, wget -O, iwr -OutFile, unlink and shred are product writes', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    const denyCases = [
      [bashOf, 'rd /s /q lib'],
      [bashOf, 'rmdir /s /q src'],
      [psOf, 'Clear-Content src/a.js'],
      [psOf, 'clc src/a.js'],
      [bashOf, `curl -o src/a.js ${URL}`],
      [bashOf, `curl -sSLo src/a.js ${URL}`],
      [bashOf, `wget -O src/a.js ${URL}`],
      [psOf, `Invoke-WebRequest ${URL} -OutFile src/a.js`],
      [psOf, `iwr ${URL} -o src/a.js`],
      [bashOf, 'unlink src/a.js'],
      [bashOf, 'shred -u src/a.js'],
    ];
    for (const [of, command] of denyCases) {
      expectDeny(runHook(of(proj, command), { cwd: proj, env }), 'MAIN_AGENT_PRODUCT_WRITE', `A1-08 ${command}`);
    }
    // Controls: downloads to stdout or under .maestro/ stay allowed.
    expectAllow(runHook(bashOf(proj, `curl -s ${URL}`), { cwd: proj, env }), 'A1-08 control curl -s');
    expectAllow(runHook(bashOf(proj, `curl -o .maestro/session/x ${URL}`), { cwd: proj, env }), 'A1-08 control curl -o .maestro/session/x');
    expectAllow(runHook(psOf(proj, `Invoke-WebRequest ${URL}`), { cwd: proj, env }), 'A1-08 control Invoke-WebRequest');
  });
});

// --- A1-10 -------------------------------------------------------------------

test('A1-10: a folder named MAESTRO-SKILL or a % in git log is not a maestro hooks invocation', () => {
  withHome((home, env) => {
    const proj = setupProject(env);
    const dir = path.join(proj, 'MAESTRO-SKILL');
    fs.mkdirSync(path.join(dir, 'hooks'), { recursive: true });
    const allowCases = [
      `cd ${dir.replace(/\\/g, '/')} && ls hooks`,
      'git log --format=%h -- hooks',
    ];
    for (const command of allowCases) {
      expectAllow(runHook(bashOf(proj, command), { cwd: proj, env }), `A1-10 ${command}`);
    }
    // Control: the real removal stays denied.
    expectDeny(runHook(bashOf(proj, 'maestro hooks remove'), { cwd: proj, env }), 'HOOK_SELF_REMOVE', 'A1-10 control maestro hooks remove');
  });
});

// --- A1-12 -------------------------------------------------------------------

test('A1-12: a Write under os.tmpdir() outside the project is not a product write', () => {
  withHome((home, env) => {
    // mkProject puts the project under os.tmpdir() too, so the control below
    // pins that a temp path inside the root is still classified.
    const proj = setupProject(env);
    const scratch = path.join(os.tmpdir(), `maestro-p02-scratch-${process.pid}.txt`);
    expectAllow(runHook(writeOf(proj, scratch), { cwd: proj, env }), `A1-12 Write ${scratch}`);
    expectDeny(runHook(writeOf(proj, path.join(proj, 'src', 'a.js')), { cwd: proj, env }), 'MAIN_AGENT_PRODUCT_WRITE', 'A1-12 control Write src/a.js inside a temp project');
    // Control: a junction under tmp (the temp MAESTRO_HOME) that points into
    // src/ is still a product write.
    fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
    const link = path.join(home, 'src-link');
    fs.symlinkSync(path.join(proj, 'src'), link, 'junction');
    expectDeny(runHook(writeOf(proj, path.join(link, 'a.js')), { cwd: proj, env }), 'MAIN_AGENT_PRODUCT_WRITE', 'A1-12 control Write through a tmp junction into src/');
  });
});
