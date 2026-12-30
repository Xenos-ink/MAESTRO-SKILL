'use strict';

// PHASE-01 p01t4 — acceptance tests for the CLI-contract phase (PHASE-04):
// deviations 1 to 15, 20 and 21 of .maestro/setup/brownfield-analysis.md.
//
// Every top-level test name starts with the id of the deviation it covers
// (decision D-009) and names the required behaviour, never an internal
// function or variable. The exit codes asserted for deviations 11 and 12 are
// the owner's decision on Q-03 (D-015): a failing archive or review exits 3,
// a cancelled uninstall exits 0.
//
// Written before the fixes: most of these tests fail on the current tree and
// PHASE-04 makes them green. Two of them (deviations 2 and 3) pin behaviour
// that the current tree already shows and that the consolidation must not
// lose; they are guards, not new requirements.
//
// Two decisions this file makes explicit, so PHASE-04 is not surprised:
//
//   deviation 6 — the test pins what the deviation states: ONE shared
//     usage-error shape, exit code 2, the message on stderr, the command
//     named. It does NOT require the refusal to name the offending
//     argument. The deviation (brownfield-analysis.md:226-231) and ADR-001's
//     Decision ask for one usage error, not for a particular content, and the
//     shape the tree carries today ("Usage: maestro doctor [--json]") names
//     the command and not the argument. A fix that keeps that shape is
//     correct and must not be failed by this test.
//
//   deviation 8 — every command runs against a COPY of the installation in a
//     temporary folder, in an environment whose HOME, APPDATA and npm prefix
//     are temporary too and whose PATH starts with stub programs, so a
//     command that ignored --help could reach neither the owner's machine
//     nor the global npm state. The sweep covers all 32 user commands,
//     update, link and unlink included: ADR-001's Decision requires every
//     command module to honour --help.
//
// Everything runs in temporary directories through the shared harness
// tests/acceptance/p15-p01-harness.test.js (makeTempRoot, runCli). Three
// things the harness cannot express use a local runner instead: a child that
// reports which modules the CLI loaded, a child that runs a copied
// installation of the skill in an environment whose home and npm prefix are
// temporary, and a child whose stdin claims to be a terminal so a confirmation
// prompt can be answered. No test touches this repository.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { makeTempRoot, runCli } = require('./p15-p01-harness.test.js');

const repoRoot = path.resolve(__dirname, '..', '..');
const BIN = path.join(repoRoot, 'bin', 'maestro.js');

/* ==========================================================================
   LOCAL RUNNER (what the shared harness cannot express)
   ========================================================================== */

// The in-session markers of lib/core/owner.js plus the owner's escape, as the
// shared harness strips them: a child of this test process inherits them.
const SESSION_MARKERS = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'KIMI_SESSION_ID',
  'KIMI_CODE_SESSION_ID',
  'KIMI_CODE_WORKSPACE_ID',
  'ZCODE_SESSION',
  'OPENCODE',
  'MAESTRO_EXECUTOR_TOKEN',
  'MAESTRO_OWNER_TERMINAL',
];

function hermeticEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!SESSION_MARKERS.includes(key.toUpperCase())) env[key] = value;
  }
  return { ...env, ...extra };
}

// `node ...argv` in a temporary directory; { status, stdout, stderr }.
function runNode(argv, { cwd, env = {}, input } = {}) {
  const res = spawnSync(process.execPath, argv, {
    cwd: cwd || makeTempRoot('cwd'),
    env: hermeticEnv(env),
    input,
    encoding: 'utf8',
  });
  if (res.error) {
    return { status: 1, stdout: '', stderr: `runNode: spawn failed: ${res.error.message}` };
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

// A child whose stdin claims to be a terminal, so a command that asks for
// confirmation reads the answer this test pipes in.
function forcedTty(bin, args) {
  return [
    'Object.defineProperty(process.stdin, "isTTY", { value: true });',
    `process.argv = [process.argv[0], ${JSON.stringify(bin)}, ...${JSON.stringify(args)}];`,
    `require(${JSON.stringify(bin)});`,
  ].join('\n');
}

// A copy of the installed skill in a temporary folder: SKILL.md, VERSION,
// package.json and the code the CLI needs, without the .git checkout this
// repository is.
function copyInstall(dest) {
  for (const item of ['SKILL.md', 'VERSION', 'package.json']) {
    fs.copyFileSync(path.join(repoRoot, item), path.join(dest, item));
  }
  for (const dir of ['bin', 'lib', 'hooks', 'delegates']) {
    fs.cpSync(path.join(repoRoot, dir), path.join(dest, dir), { recursive: true });
  }
  return dest;
}

// A folder of stub programs: a command that ignores --help and reaches for
// the global npm state finds these instead of npm and npx.
function stubBin(dir) {
  if (process.platform === 'win32') {
    for (const name of ['npm.cmd', 'npx.cmd']) {
      fs.writeFileSync(path.join(dir, name), '@echo off\r\necho maestro p15 stub\r\nexit /b 0\r\n');
    }
  } else {
    for (const name of ['npm', 'npx']) {
      const file = path.join(dir, name);
      fs.writeFileSync(file, '#!/bin/sh\necho "maestro p15 stub"\nexit 0\n');
      fs.chmodSync(file, 0o755);
    }
  }
  return dir;
}

// An environment in which a command cannot reach the owner's machine: a
// temporary HOME (the CLI reads os.homedir() on Windows), a temporary
// APPDATA, a temporary npm prefix and cache, and a PATH that starts with the
// stub programs.
function isolatedEnv(extra = {}) {
  const home = makeTempRoot('home');
  const npm = makeTempRoot('npm');
  const stub = stubBin(makeTempRoot('stub-bin'));
  return {
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    npm_config_prefix: npm,
    npm_config_cache: path.join(npm, 'cache'),
    PATH: `${stub}${path.delimiter}${process.env.PATH || ''}`,
    MAESTRO_HOME: makeTempRoot('maestro-home'),
    ...extra,
  };
}

// A MAESTRO_HOME whose one-time wizard is already completed, so a bare
// `maestro` reaches the project commands.
function completedWizardHome() {
  const home = makeTempRoot('home');
  fs.writeFileSync(
    path.join(home, 'config.json'),
    `${JSON.stringify({ wizard_completed: true, default_cli: null, clis: {}, safety: {} })}\n`,
  );
  return home;
}

// The core project lock, held by this (live) process: a command that takes it
// waits for it and is refused after its timeout.
function holdProjectLock(root) {
  const file = path.join(root, '.maestro', 'project', '.lock');
  fs.writeFileSync(file, `${process.pid} p15-p04-token`);
  return file;
}

// True when the project registry in `home` records `root`.
function registryRecords(home, root) {
  const file = path.join(home, 'projects.json');
  if (!fs.existsSync(file)) return false;
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return false;
  }
  if (!doc || !Array.isArray(doc.projects)) return false;
  const want = path.resolve(root);
  return doc.projects.some((entry) => {
    const got = path.resolve(String(entry && entry.root ? entry.root : ''));
    return process.platform === 'win32' ? got.toLowerCase() === want.toLowerCase() : got === want;
  });
}

// Preloaded into a CLI child; at exit it writes the basenames of the command
// modules the child loaded.
const MODULE_PROBE = [
  "'use strict';",
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  'process.on("exit", () => {',
  '  const commands = Object.keys(require.cache)',
  '    .map((file) => file.split(path.sep).join("/"))',
  '    .filter((file) => file.includes("/lib/commands/"))',
  '    .map((file) => path.basename(file));',
  '  fs.writeFileSync(process.env.PROBE_OUT, JSON.stringify({ commands }));',
  '});',
  '',
].join('\n');

const initialized = (label) => {
  const root = makeTempRoot(label);
  const res = runCli(['init'], { root });
  assert.strictEqual(res.status, 0, `maestro init in the fixture root exits 0 (stderr: ${res.stderr})`);
  return root;
};

/* ==========================================================================
   DEVIATION 1 — init and the project-root rule
   ========================================================================== */

test('deviation 1 — maestro init inside an initialized project creates no second nested .maestro/ and reports the existing project', () => {
  const root = initialized('init');
  const stateFile = path.join(root, '.maestro', 'project', 'state.json');
  const before = fs.readFileSync(stateFile, 'utf8');
  const sub = path.join(root, 'sub');
  fs.mkdirSync(sub);

  const res = runCli(['init'], { root: sub });
  const out = `${res.stdout}${res.stderr}`;

  assert.ok(
    !fs.existsSync(path.join(sub, '.maestro')),
    `no second .maestro/ is created inside the subdirectory (maestro init printed: ${out})`,
  );
  assert.strictEqual(
    fs.readFileSync(stateFile, 'utf8'),
    before,
    'the state of the existing project is untouched',
  );
  assert.ok(
    out.includes(root),
    `the existing project is reported, naming its root ${root} (maestro init printed: ${out})`,
  );
});

/* ==========================================================================
   DEVIATION 2 — the router's unreachable fallback
   ========================================================================== */

test('deviation 2 — a bare maestro without a project is answered by the registered default command: a not-initialized status line and exit 0, and an unknown command name is a usage refusal', () => {
  const home = completedWizardHome();
  const root = makeTempRoot('bare');

  const bare = runCli([], { root, env: { MAESTRO_HOME: home } });

  assert.strictEqual(bare.status, 0, `a bare maestro without a project exits 0 (stderr: ${bare.stderr})`);
  assert.match(bare.stdout, /not initialized/, `the status names the missing project (got ${JSON.stringify(bare.stdout)})`);
  assert.match(bare.stdout, /maestro init/, 'the status tells the caller to run maestro init');
  assert.ok(!fs.existsSync(path.join(root, '.maestro')), 'a bare maestro initializes nothing');

  const typo = runCli(['no-such-command'], { root, env: { MAESTRO_HOME: home } });

  assert.strictEqual(typo.status, 2, `an unknown command name exits 2 (stderr: ${typo.stderr})`);
  assert.match(typo.stderr, /no-such-command/, 'the refusal names the unknown command');
});

/* ==========================================================================
   DEVIATION 3 — one exit-code mapping, for async commands too
   ========================================================================== */

test('deviation 3 — an asynchronous command applies the same exit-code mapping as a synchronous one and its result is the process exit code', () => {
  const root = makeTempRoot('wizard');

  const sync = runCli(['config', 'wizard', '--answer', 'default-cli=bogus'], {
    root,
    env: { MAESTRO_HOME: makeTempRoot('home') },
  });
  assert.strictEqual(sync.status, 2, `a usage refusal from the synchronous path exits 2 (stderr: ${sync.stderr})`);

  const refused = runNode(['-e', forcedTty(BIN, ['config', 'wizard'])], {
    cwd: root,
    env: { MAESTRO_HOME: makeTempRoot('home') },
    input: 'bogus\n',
  });
  assert.strictEqual(
    refused.status,
    sync.status,
    `the same refusal from the asynchronous prompt path exits ${sync.status} (stderr: ${refused.stderr})`,
  );

  const doneHome = makeTempRoot('home');
  const done = runNode(['-e', forcedTty(BIN, ['config', 'wizard'])], {
    cwd: root,
    env: { MAESTRO_HOME: doneHome },
    input: 'none\n',
  });
  assert.strictEqual(done.status, 0, `a completed asynchronous command exits 0 (stderr: ${done.stderr})`);
  assert.ok(
    fs.existsSync(path.join(doneHome, 'config.json')),
    'the asynchronous command finished its work before the process exited',
  );
});

/* ==========================================================================
   DEVIATION 4 — the registry is not built for --version and for a typo
   ========================================================================== */

test('deviation 4 — maestro --version and an unknown command do not load every command module', () => {
  const probe = path.join(makeTempRoot('probe'), 'probe.js');
  fs.writeFileSync(probe, MODULE_PROBE);
  const all = fs.readdirSync(path.join(repoRoot, 'lib', 'commands')).filter((name) => name.endsWith('.js'));
  assert.ok(all.length > 1, 'the fixture found the command modules');

  for (const [args, expected] of [
    [['--version'], 0],
    [['no-such-command'], 2],
  ]) {
    const out = path.join(makeTempRoot('probe-out'), 'loaded.json');
    const res = runNode(['-r', probe, BIN, ...args], {
      cwd: makeTempRoot('cwd'),
      env: { MAESTRO_HOME: makeTempRoot('home'), PROBE_OUT: out },
    });

    assert.strictEqual(res.status, expected, `maestro ${args.join(' ')} exits ${expected} (stderr: ${res.stderr})`);
    const loaded = JSON.parse(fs.readFileSync(out, 'utf8')).commands;
    assert.ok(
      loaded.length < all.length,
      `maestro ${args.join(' ')} loads ${loaded.length} of ${all.length} command modules (${loaded.join(', ')})`,
    );
  }

  const version = runCli(['--version'], { root: makeTempRoot('version') });
  assert.match(version.stdout, /^maestro \d+\.\d+\.\d+/, `maestro --version still prints the banner (got ${JSON.stringify(version.stdout)})`);
});

/* ==========================================================================
   DEVIATION 5 — --version goes through the command contract
   ========================================================================== */

test('deviation 5 — maestro --version is answered through the version command contract: the same banner, and the same refusal when the version cannot be read', () => {
  const install = copyInstall(makeTempRoot('install'));
  const bin = path.join(install, 'bin', 'maestro.js');
  const root = makeTempRoot('version');
  const home = makeTempRoot('home');
  const run = (args) => runNode([bin, ...args], { cwd: root, env: { MAESTRO_HOME: home } });

  const command = run(['version']);
  const flag = run(['--version']);
  assert.strictEqual(command.status, 0, `maestro version exits 0 (stderr: ${command.stderr})`);
  assert.strictEqual(flag.status, 0, `maestro --version exits 0 (stderr: ${flag.stderr})`);
  assert.strictEqual(flag.stdout, command.stdout, 'the flag and the command print the same banner');

  fs.rmSync(path.join(install, 'VERSION'), { force: true });
  const brokenCommand = run(['version']);
  const brokenFlag = run(['--version']);

  assert.notStrictEqual(brokenCommand.status, 0, `maestro version fails when the version cannot be read (stderr: ${brokenCommand.stderr})`);
  assert.strictEqual(
    brokenFlag.status,
    brokenCommand.status,
    `maestro --version fails with the same exit code (flag: ${brokenFlag.status}, command: ${brokenCommand.status})`,
  );
  assert.strictEqual(
    brokenFlag.stderr.split('\n')[0],
    brokenCommand.stderr.split('\n')[0],
    `maestro --version reports the failure the way the command does (flag: ${JSON.stringify(brokenFlag.stderr.slice(0, 200))}, command: ${JSON.stringify(brokenCommand.stderr.slice(0, 200))})`,
  );
  assert.ok(
    !/\n\s+at /.test(brokenFlag.stderr),
    `maestro --version reports the failure through the command contract, not as an uncaught exception (got ${JSON.stringify(brokenFlag.stderr.slice(0, 400))})`,
  );
});

/* ==========================================================================
   DEVIATION 6 — one usage error
   ========================================================================== */

// The shape of a refusal: the text that introduces the command it refuses.
// Two refusals have one shape when this text is the same for every command —
// the shared usage error introduces every command the same way. The content
// after the command name (the offending argument, the option list, the
// detail) is not part of the shape, and neither is the argument named.
function refusalShape(text, command) {
  const at = text.indexOf(command);
  return (at === -1 ? text : text.slice(0, at)).trim();
}

test('deviation 6 — one usage-error shape: an unexpected argument is refused with exit 2, on stderr, naming the command, in the one shape every command shares', () => {
  const root = initialized('usage');
  const shapes = new Map();

  for (const args of [['init'], ['doctor'], ['review'], ['archive'], ['restore'], ['setup', 'verify'], ['uninstall'], ['monitor'], ['session']]) {
    const label = `maestro ${[...args, 'zzz-unexpected'].join(' ')}`;
    const res = runCli([...args, 'zzz-unexpected'], { root });

    assert.strictEqual(res.status, 2, `${label} exits 2 (stderr: ${res.stderr})`);
    assert.strictEqual(res.stdout, '', `${label} writes the refusal on stderr, never on stdout (stdout: ${res.stdout})`);
    assert.ok(res.stderr.includes(args[0]), `${label} names the command it refused (stderr: ${res.stderr})`);
    shapes.set(args[0], refusalShape(res.stderr, args[0]));
  }

  assert.strictEqual(
    new Set(shapes.values()).size,
    1,
    `every command refuses in the one shared usage-error shape (${[...shapes].map(([command, shape]) => `${command}: ${JSON.stringify(shape)}`).join('; ')})`,
  );
});

/* ==========================================================================
   DEVIATION 7 — one option parser
   ========================================================================== */

test('deviation 7 — one option parser: an option given twice is handled the same way by every command that takes one', () => {
  const root = initialized('options');
  const cases = [
    ['restore', '--from', 'a', '--from', 'b'],
    ['mission', 'shelve', 'p15-shelf', '--by', 'owner', '--note', 'n', '--by', 'owner'],
    ['setup', 'verify', '--scope', 'a', '--scope', 'b'],
    ['monitor', '--port', '1', '--port', '2', '--json'],
  ];

  const outcomes = cases.map((args) => {
    const res = runCli(args, { root });
    return { label: `maestro ${args.join(' ')}`, status: res.status, refused: res.status === 2 };
  });

  assert.strictEqual(
    new Set(outcomes.map((o) => o.refused)).size,
    1,
    `an option given twice is either refused by every command or accepted by every command (${outcomes.map((o) => `${o.label} -> exit ${o.status}`).join('; ')})`,
  );
});

/* ==========================================================================
   DEVIATION 8 — every command honours --help
   ========================================================================== */

test('deviation 8 — every command honours --help: it prints its usage on stdout, writes nothing on stderr and exits 0', () => {
  // A copy of the installation, so a command that ignored --help could act
  // on the copy and not on the real skill, and an environment whose global
  // state (home, npm prefix) is temporary.
  const install = copyInstall(makeTempRoot('install'));
  const bin = path.join(install, 'bin', 'maestro.js');
  const env = isolatedEnv();
  const root = makeTempRoot('help');
  const init = runNode([bin, 'init'], { cwd: root, env });
  assert.strictEqual(init.status, 0, `maestro init in the fixture root exits 0 (stderr: ${init.stderr})`);

  // Every user command of the CLI: the bare fallback is not one of them.
  const commands = [
    'init', 'doctor', 'review', 'archive', 'restore', 'setup', 'uninstall', 'monitor', 'session',
    'state', 'status', 'config', 'version', 'task', 'phase', 'memory',
    'questions', 'mission', 'audit', 'evidence', 'goal', 'plan', 'contract',
    'findings', 'testplan', 'delegation', 'delegate', 'effort', 'hooks',
    'link', 'unlink', 'update',
  ];

  for (const command of commands) {
    const res = runNode([bin, command, '--help'], { cwd: root, env });

    assert.strictEqual(res.status, 0, `maestro ${command} --help exits 0 (stderr: ${res.stderr})`);
    assert.match(
      res.stdout,
      /usage/i,
      `maestro ${command} --help prints its usage on stdout (got ${JSON.stringify(res.stdout.slice(0, 160))})`,
    );
    assert.strictEqual(
      res.stderr,
      '',
      `maestro ${command} --help writes nothing on stderr (got ${JSON.stringify(res.stderr.slice(0, 160))})`,
    );
  }
});

/* ==========================================================================
   DEVIATION 9 — one JSON printer
   ========================================================================== */

test('deviation 9 — one JSON printer: --json documents are formatted the same way by every command, and restore --json keeps its ok field', () => {
  const root = initialized('json');
  const archived = runCli(['archive'], { root });
  assert.strictEqual(archived.status, 0, `maestro archive exits 0 (stderr: ${archived.stderr})`);

  const shapes = [
    ['restore', '--json'],
    ['doctor', '--json'],
    ['setup', 'policy', '--json'],
    ['monitor', '--json'],
  ].map((args) => {
    const label = `maestro ${args.join(' ')}`;
    const res = runCli(args, { root });
    assert.strictEqual(res.status, 0, `${label} exits 0 (stderr: ${res.stderr})`);
    const text = res.stdout.trim();
    let doc;
    try {
      doc = JSON.parse(text);
    } catch (err) {
      assert.fail(`${label} prints one JSON document (${err.message}; got ${JSON.stringify(text.slice(0, 160))})`);
    }
    return { label, multiline: /\n\s+"/.test(text), doc };
  });

  assert.strictEqual(
    new Set(shapes.map((s) => s.multiline)).size,
    1,
    `every --json document uses the same formatting (${shapes.map((s) => `${s.label}: ${s.multiline ? 'indented' : 'compact'}`).join('; ')})`,
  );

  const restore = shapes.find((s) => s.label === 'maestro restore --json');
  assert.strictEqual(restore.doc.ok, true, `restore --json reports ok (got ${JSON.stringify(Object.keys(restore.doc))})`);
});

/* ==========================================================================
   DEVIATION 10 — a refusal prints JSON
   ========================================================================== */

test('deviation 10 — a refusal prints JSON: setup verify --json and restore --json print a document carrying the code word on stdout and exit 3', () => {
  const root = initialized('refusal-json');
  const policy = runCli(['setup', 'policy', 'strict'], { root });
  assert.strictEqual(policy.status, 0, `maestro setup policy strict exits 0 (stderr: ${policy.stderr})`);

  for (const args of [['setup', 'verify', '--json'], ['restore', '--json']]) {
    const label = `maestro ${args.join(' ')}`;
    const res = runCli(args, { root });

    assert.strictEqual(res.status, 3, `${label} refuses with exit 3 (stderr: ${res.stderr})`);
    const text = res.stdout.trim();
    assert.notStrictEqual(text, '', `${label} prints a JSON document on stdout, not an empty stream (stderr: ${res.stderr})`);
    let doc;
    try {
      doc = JSON.parse(text);
    } catch (err) {
      assert.fail(`${label} prints one JSON document on stdout (${err.message}; got ${JSON.stringify(text.slice(0, 160))})`);
    }
    assert.match(
      JSON.stringify(doc),
      /[A-Z][A-Z0-9_]{3,}/,
      `${label} carries the refusal code word in its JSON document (got ${JSON.stringify(text.slice(0, 200))})`,
    );
  }
});

/* ==========================================================================
   DEVIATION 11 — one code for "validation refused"
   ========================================================================== */

test('deviation 11 — a failing archive exits 3, the same code as a document validator refusal', () => {
  const root = initialized('archive');

  const failed = runCli(['archive'], { root, env: { MAESTRO_FAULT: 'archive-write' } });

  assert.strictEqual(failed.status, 3, `a failing archive exits 3 (stdout: ${failed.stdout} stderr: ${failed.stderr})`);
  assert.match(failed.stderr, /[A-Z][A-Z0-9_]{3,}/, `the failure is reported with a code word (stderr: ${failed.stderr})`);

  const badDir = path.join(root, 'not-a-findings-folder');
  fs.mkdirSync(badDir);
  const validator = runCli(['findings', 'check', badDir], { root });

  assert.strictEqual(validator.status, 3, `a document validator refusal exits 3 (stderr: ${validator.stderr})`);
  assert.strictEqual(
    failed.status,
    validator.status,
    'a caller can treat "validation refused" uniformly: an archive failure and a validator refusal share one exit code',
  );
});

/* ==========================================================================
   DEVIATION 12 — a cancelled uninstall is not a failure
   ========================================================================== */

test('deviation 12 — a cancelled uninstall changes nothing and exits 0', () => {
  const install = copyInstall(makeTempRoot('install'));
  const bin = path.join(install, 'bin', 'maestro.js');
  const root = makeTempRoot('uninstall');
  const home = makeTempRoot('home');

  const init = runNode([bin, 'init'], { cwd: root, env: { MAESTRO_HOME: home } });
  assert.strictEqual(init.status, 0, `maestro init exits 0 (stderr: ${init.stderr})`);

  const res = runNode(['-e', forcedTty(bin, ['uninstall'])], {
    cwd: root,
    env: { MAESTRO_HOME: home },
    input: 'no\n',
  });

  assert.strictEqual(
    res.status,
    0,
    `answering no to the uninstall confirmation exits 0 (stdout: ${res.stdout} stderr: ${res.stderr})`,
  );
  assert.match(`${res.stdout}${res.stderr}`, /cancel/i, 'the cancellation is reported');
  assert.ok(fs.existsSync(path.join(install, 'SKILL.md')), 'the skill folder is untouched');
  assert.ok(fs.existsSync(home), 'MAESTRO_HOME is untouched');
  assert.ok(
    fs.existsSync(path.join(root, '.maestro', 'project', 'state.json')),
    'the project data is untouched',
  );
});

/* ==========================================================================
   DEVIATION 13 — no hard process exit inside a command
   ========================================================================== */

test('deviation 13 — no command ends the process itself: no module under lib/commands/ calls process.exit', () => {
  const dir = path.join(repoRoot, 'lib', 'commands');
  const offenders = [];

  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.js')) continue;
    const lines = fs.readFileSync(path.join(dir, name), 'utf8').split('\n');
    lines.forEach((line, index) => {
      const code = line.trim();
      if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return;
      if (/\bprocess\.exit\s*\(/.test(code)) offenders.push(`lib/commands/${name}:${index + 1}: ${code}`);
    });
  }

  assert.deepStrictEqual(
    offenders,
    [],
    `a command never kills the process: its failure is mapped to an exit code by the CLI (${offenders.join(' | ')})`,
  );
});

/* ==========================================================================
   DEVIATION 14 — one lock for the project registry
   ========================================================================== */

test('deviation 14 — the project registry is written under the one core lock: nothing is recorded while the project lock is held', () => {
  const free = initialized('hooks-free');
  const freeHome = makeTempRoot('home');
  const freeRes = runCli(['hooks', 'install', '--host', 'claude-code'], { root: free, env: { MAESTRO_HOME: freeHome } });
  assert.strictEqual(freeRes.status, 0, `maestro hooks install exits 0 (stderr: ${freeRes.stderr})`);
  assert.ok(
    registryRecords(freeHome, free),
    'the fixture is sound: with no lock held, the command records the project in the registry',
  );

  const root = initialized('hooks-locked');
  const home = makeTempRoot('home');
  holdProjectLock(root);

  const res = runCli(['hooks', 'install', '--host', 'claude-code'], { root, env: { MAESTRO_HOME: home } });

  assert.ok(
    !registryRecords(home, root),
    `the registry is not updated while the core project lock is held (exit ${res.status}; stdout: ${res.stdout} stderr: ${res.stderr})`,
  );
});

/* ==========================================================================
   DEVIATION 15 — session state is owned by the core
   ========================================================================== */

test('deviation 15 — a command that cannot record its chained event leaves no state file behind: a refused maestro -d writes no delegation setting', () => {
  const root = initialized('delegation');
  const home = completedWizardHome();
  holdProjectLock(root);

  const res = runCli(['-d'], { root, env: { MAESTRO_HOME: home } });

  assert.notStrictEqual(res.status, 0, `maestro -d is refused while the project lock is held (stdout: ${res.stdout} stderr: ${res.stderr})`);
  assert.ok(
    !fs.existsSync(path.join(root, '.maestro', 'project', 'delegation.json')),
    `the refused command left no delegation setting behind (stderr: ${res.stderr})`,
  );

  fs.rmSync(path.join(root, '.maestro', 'project', '.lock'), { force: true });
  const session = runCli(['session'], { root, env: { MAESTRO_HOME: home } });
  assert.strictEqual(session.status, 0, `maestro session exits 0 (stderr: ${session.stderr})`);
  const record = JSON.parse(session.stdout);
  assert.strictEqual(record.delegation, 'native', `the project is still on native delegation (got ${session.stdout})`);
  assert.strictEqual(
    record.ignored,
    undefined,
    `no state file claims a delegation the history chain does not authorize (got ${session.stdout})`,
  );
});

/* ==========================================================================
   DEVIATION 20 — one error taxonomy
   ========================================================================== */

test('deviation 20 — "no project initialized" is one refusal class: every command that needs a project exits 2', () => {
  const root = makeTempRoot('uninitialized');
  const cases = [
    ['state'],
    ['status'],
    ['archive'],
    ['restore'],
    ['review', 'diff', 't1'],
    ['audit', 'verify'],
    ['questions', 'list'],
    ['delegation', 'native'],
    ['monitor', '--json'],
    ['monitor', '--once'],
  ];

  for (const args of cases) {
    const label = `maestro ${args.join(' ')}`;
    const res = runCli(args, { root });

    assert.strictEqual(res.status, 2, `${label} without a project exits 2 (stderr: ${res.stderr})`);
    assert.match(res.stderr, /maestro init/, `${label} tells the caller to run maestro init (stderr: ${res.stderr})`);
  }
});

/* ==========================================================================
   DEVIATION 21 — no cycle between delegation and the CLI
   ========================================================================== */

test('deviation 21 — the delegation layer loads without the CLI layer: no module under lib/delegation/ loads a module under lib/cli/ or lib/commands/', () => {
  const dir = path.join(repoRoot, 'lib', 'delegation');
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.js'));
  assert.ok(files.length > 0, 'the fixture found the delegation modules');

  const source = [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    `const dir = ${JSON.stringify(dir)};`,
    'for (const name of fs.readdirSync(dir)) {',
    "  if (name.endsWith('.js')) require(path.join(dir, name));",
    '}',
    'const loaded = Object.keys(require.cache).map((file) => file.split(path.sep).join("/"));',
    'const cli = loaded.filter((file) => file.includes("/lib/cli/") || file.includes("/lib/commands/"));',
    'process.stdout.write(JSON.stringify({ modules: loaded.length, cli }));',
  ].join('\n');

  const res = runNode(['-e', source], { cwd: makeTempRoot('delegation') });

  assert.strictEqual(res.status, 0, `the delegation layer loads on its own (stderr: ${res.stderr})`);
  const out = JSON.parse(res.stdout);
  assert.ok(out.modules > files.length, 'every delegation module was loaded');
  assert.deepStrictEqual(
    out.cli.map((file) => file.split('/').slice(-2).join('/')),
    [],
    `the delegation layer loaded no module of the CLI or command layer (${out.cli.join(', ')})`,
  );
});
